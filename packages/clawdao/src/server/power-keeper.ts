/**
 * src/server/power-keeper.ts —— 「有任务在跑时，别让系统睡着」（v1.0.39 / plan 189）。
 *
 * ## 为什么需要它
 *
 * 真机取证（2026-12-13）：一个实际只需约 6 分钟的定时任务，墙上时钟走了
 * **5 小时 45 分**。其中 350 分钟是空等 —— 系统日志（`pmset -g log`）显示那段时间
 * 机器一直在睡，每 16~17 分钟短暂唤醒一次，任务每次只能往前走一两步。
 * 期间「回合卡死」告警连报 3 次，全是休眠造成的误报。
 *
 * ## 行为
 *
 * - **默认关闭**，由用户在「设置 → 任务执行」里打开（无人值守形态可用
 *   `CLAWDAO_KEEP_AWAKE=1` 打开）。
 * - 打开后：只要有**任意一个回合在跑**（老板对话 / 派工 / 定时任务都算），就持有
 *   一个「防止系统空闲休眠」的断言；全部回合结束 ⇒ 立即释放。
 * - 只阻止**空闲**休眠。合盖、手动点「睡眠」、电量耗尽仍然会睡 —— 那些是用户的
 *   明确意图，不应该被应用拦住。
 *
 * ## 平台实现（都不引入新依赖）
 *
 * | 平台 | 做法 | 备注 |
 * |---|---|---|
 * | macOS | 子进程 `caffeinate -i -s` | 系统自带；`-s` 仅在接电源时生效 |
 * | Linux | 子进程 `systemd-inhibit --what=idle:sleep --mode=block sleep …` | 没有 systemd 时静默跳过 |
 * | Windows | 子进程 PowerShell 循环调用 `SetThreadExecutionState` | ⚠ 未在 Windows 实机验证（本机为 macOS），仅静态分析 |
 *
 * 启动失败一律**降级为不阻止**（记一条日志），绝不让回合因此失败。
 *
 * @module server/power-keeper
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logger } from './logger';

export type KeepAwakePlatform = 'darwin' | 'linux' | 'win32' | 'other';

/** 默认关闭：是否阻止休眠是用户的选择，不替用户决定。 */
export const DEFAULT_KEEP_AWAKE = false;

/** 从环境变量读初始值（无人值守 / daemon 形态没有设置页可点）。 */
export function resolveKeepAwakeFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.CLAWDAO_KEEP_AWAKE?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/**
 * 平台对应的「阻止休眠」命令。返回 `null` = 该平台没有可用手段。
 * 纯函数（便于单测）；`scriptPath` 仅 Windows 使用。
 */
export function resolveKeepAwakeCommand(
  platform: string,
  scriptPath = '',
): { command: string; args: string[] } | null {
  if (platform === 'darwin') return { command: 'caffeinate', args: ['-i', '-s'] };
  if (platform === 'linux') {
    return {
      command: 'systemd-inhibit',
      args: ['--what=idle:sleep', '--mode=block', 'sleep', '2147483647'],
    };
  }
  if (platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    };
  }
  return null;
}

/** Windows 用的脚本正文：持续声明「系统需要保持运行」。 */
export const WINDOWS_KEEP_AWAKE_SCRIPT = [
  "$t = Add-Type -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);' -Name Power -Namespace Native -PassThru",
  'while ($true) { [void]$t::SetThreadExecutionState([uint32]2147483651); Start-Sleep -Seconds 30 }',
].join('\n');

export interface KeepAwakeDeps {
  /** 启动子进程（测试注入）。 */
  launch: (command: string, args: string[]) => { kill: () => void; onExit: (cb: () => void) => void };
  /** 当前平台（测试注入）。 */
  platform?: string;
  /** 写日志（测试注入）。 */
  log?: (level: 'info' | 'warn', message: string) => void;
}

function defaultLaunch(command: string, args: string[]): { kill: () => void; onExit: (cb: () => void) => void } {
  const child: ChildProcess = spawn(command, args, { stdio: 'ignore' });
  return {
    kill: () => child.kill(),
    onExit: (cb) => {
      child.once('exit', cb);
    },
  };
}

/** 按回合引用计数的「保持唤醒」持有器。 */
export class KeepAwakeHolder {
  private enabled: boolean;
  private readonly activeTurns = new Set<string>();
  private child: { kill: () => void } | null = null;
  private unavailable = false;
  private readonly deps: KeepAwakeDeps;

  constructor(enabled: boolean, deps: KeepAwakeDeps) {
    this.enabled = enabled;
    this.deps = deps;
  }

  /** 用户改了设置：立即生效（正在跑的回合也会跟着开始 / 停止持有）。 */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.release();
    else this.ensureHeld();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 某个回合开始。 */
  beginTurn(key: string): void {
    this.activeTurns.add(key);
    this.ensureHeld();
  }

  /** 某个回合结束；最后一个结束时释放。 */
  endTurn(key: string): void {
    this.activeTurns.delete(key);
    if (this.activeTurns.size === 0) this.release();
  }

  /** 当前是否正持有「阻止休眠」。 */
  isHolding(): boolean {
    return this.child !== null;
  }

  private ensureHeld(): void {
    if (!this.enabled || this.unavailable || this.child || this.activeTurns.size === 0) return;
    const platform = this.deps.platform ?? process.platform;
    let command = resolveKeepAwakeCommand(platform);
    if (platform === 'win32' && command) {
      try {
        const scriptPath = join(tmpdir(), 'clawdao-keep-awake.ps1');
        if (!existsSync(scriptPath)) writeFileSync(scriptPath, WINDOWS_KEEP_AWAKE_SCRIPT, 'utf-8');
        command = resolveKeepAwakeCommand(platform, scriptPath);
      } catch (err) {
        this.log('warn', `keep-awake: 无法写入 PowerShell 脚本 ⇒ 本进程内不阻止休眠：${String(err)}`);
        this.unavailable = true;
        return;
      }
    }
    if (!command) {
      this.log('warn', `keep-awake: 平台 ${platform} 没有可用的阻止休眠手段 ⇒ 不阻止`);
      this.unavailable = true;
      return;
    }
    try {
      const child = this.deps.launch(command.command, command.args);
      child.onExit(() => {
        // 子进程意外退出（例如被用户手动杀掉）⇒ 清掉引用，下个回合会重新拉起。
        if (this.child === child) this.child = null;
      });
      this.child = child;
      this.log('info', `keep-awake: 有 ${this.activeTurns.size} 个回合在跑 ⇒ 已阻止系统空闲休眠`);
    } catch (err) {
      this.log('warn', `keep-awake: 启动 ${command.command} 失败 ⇒ 不阻止休眠：${String(err)}`);
      this.unavailable = true;
    }
  }

  private release(): void {
    const child = this.child;
    if (!child) return;
    this.child = null;
    try {
      child.kill();
      this.log('info', 'keep-awake: 没有回合在跑 ⇒ 已恢复系统默认休眠行为');
    } catch (err) {
      this.log('warn', `keep-awake: 结束阻止休眠进程失败：${String(err)}`);
    }
  }

  private log(level: 'info' | 'warn', message: string): void {
    (this.deps.log ?? ((lv, msg) => logger[lv](msg)))(level, message);
  }
}

let holder: KeepAwakeHolder | null = null;

/** 进程级单例（sidecar 内只有一个）。 */
export function getKeepAwakeHolder(): KeepAwakeHolder {
  if (!holder) holder = new KeepAwakeHolder(resolveKeepAwakeFromEnv(), { launch: defaultLaunch });
  return holder;
}

/** 设置页 / 环境变量之外的调用方设置开关。 */
export function setKeepAwakeEnabled(enabled: boolean): void {
  getKeepAwakeHolder().setEnabled(enabled);
}

/** 测试注入。 */
export function setKeepAwakeHolderForTests(next: KeepAwakeHolder | null): void {
  holder = next;
}
