/**
 * `clawdao daemon` —— **npm / CLI 形态**的「开机自启」。
 *
 * ── 为什么需要它（plan 076 W5）────────────────────────────────────────
 *   目标形态是「`npm i -g @clawdao/clawdao` → `clawdao gateway start` → 浏览器即用」
 *   ⇒ **浏览器形态没有 Tauri 壳** ⇒ 桌面端那套 `tauri-plugin-autostart`
 *   （`apps/desktop/src-tauri/src/lib.rs:231`）**覆盖不到它** ⇒ npm 用户
 *   想要「开机就有 gateway」，只能自己写 unit 文件。
 *
 * ── 与桌面端 autostart 的关系（**不重复**）────────────────────────────
 *   | | 桌面端 | 本模块 |
 *   |---|---|---|
 *   | 载体 | `tauri-plugin-autostart`（LaunchAgent `net.clawdao`） | launchd / systemd / 计划任务（`net.clawdao.gateway`） |
 *   | 形态 | 拉起 Tauri 壳（webview + 托盘） | 拉起 **gateway**（无壳） |
 *   | 端口 | 5291 | 5291（**同一个** ⇒ 见下面的冲突提示） |
 *
 *   ⇒ 二者**标签不同**（不会互相覆盖），但**端口相同** ⇒ 若两个都注册了开机自启，
 *     开机时两边抢 5291 ⇒ 谁先起来另一个就报「端口被占」。
 *   ⇒ 因此 `install` 会**显式检查**桌面端那个 plist 是否存在，存在就**明确警告**
 *     （不静默、不代替用户决定）。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────────────
 *   ① **不静默降级**：平台不支持 / 激活失败 ⇒ 明确报错并给出**用户可自己执行的那条命令**。
 *   ② **可卸载**：`uninstall` 能把注册的东西**原样撤掉**。
 *   ③ **单元内容是纯函数产出**（`renderLaunchdPlist` / `renderSystemdUnit`）⇒
 *      内容可被单测断言，不必真的往系统里写东西。
 *
 * ── 命令行长什么样 ──────────────────────────────────────────────────────
 *   `clawdao daemon install` ⇒ 注册「登录时启动 gateway」
 *   `clawdao daemon status`  ⇒ 报告注册状态 + 怎么验证
 *   `clawdao daemon uninstall` ⇒ 撤销
 *   `clawdao onboard --install-daemon` ⇒ 首次引导时顺手装上
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  daemonRuntimeConfigEnv,
  resolveDaemonRuntimeConfig,
  type DaemonRuntimeConfig,
} from '../shared/daemon-runtime-config';
import { legacyLaunchAgentPlistPaths } from '../server/paths';
import { configFile, gatewayLogFile, packageRoot } from './paths';

/** 单元标签（**故意与桌面端 `net.clawdao` 不同** ⇒ 两条线互不覆盖）。 */
export const DAEMON_LABEL = 'net.clawdao.gateway';

/** 桌面端 autostart 的 LaunchAgent 名（Tauri 插件生成的那个）⇒ 用来做冲突提示。 */
export const DESKTOP_LAUNCH_AGENT_LABEL = 'net.clawdao';

/**
 * 旧标签（2026-12-28 之前的 bundle id `net.ddn.clawdao`）—— **只用于清理遗留单元**。
 *
 * ⚠️ 为什么必须清理：这些 plist 还在 `~/Library/LaunchAgents` 里 / 还被 launchd 加载着 ⇒
 *   开机时旧单元也会拉起 gateway（还是 5291）⇒ **与新 label 抢端口**，报「端口被占」。
 */
export const LEGACY_DAEMON_LABEL = 'net.ddn.clawdao.gateway';

export const LEGACY_DESKTOP_LAUNCH_AGENT_LABEL = 'net.ddn.clawdao';

/** 计划任务（Windows）的任务名。 */
export const WINDOWS_TASK_NAME = 'ClawDao Gateway';

/* ------------------------------------------------------------------ 计划 */

export type DaemonPlatform = 'darwin' | 'linux' | 'win32';

export interface DaemonPlan {
  platform: DaemonPlatform;
  label: string;
  /** 单元文件路径（darwin / linux）；Windows 用计划任务 ⇒ 没有单元文件。 */
  unitPath: string | null;
  /** 执行的绝对路径（bun 二进制）。 */
  execPath: string;
  /** gateway 入口（`src/server/launcher.ts`）的绝对路径。 */
  entry: string;
  /** 工作目录（包根）。 */
  workDir: string;
  /** 传给子进程的环境变量。 */
  env: Record<string, string>;
  /** 日志落盘位置（launchd / systemd 的 StandardOutPath）。 */
  logPath: string;
}

export interface DaemonPlanOptions {
  platform?: DaemonPlatform;
  port?: number;
  host?: string;
  /** 覆盖 bun 可执行文件路径（测试用）。 */
  execPath?: string;
  /** 覆盖包根（测试用）。 */
  packageRoot?: string;
  /** 覆盖 home（测试用）。 */
  home?: string;
  /**
   * ⭐ v1.0.35 / plan 122 W7 · D1 —— 常驻运行时配置（issue runner / 托管编排器）。
   *
   * 过去单元文件的 env **只有** `{PORT, HOST}` ⇒ `CLAWDAO_ISSUE_AGENT_ENABLED` /
   * `CLAWDAO_ISSUE_REPO_PATH` 带不进常驻进程 ⇒「本机在线」是假在线。
   * 现在由 `installDaemon` 从 `~/.clawdao/config.json` 读出来，翻译成 env 写进单元。
   */
  runtimeConfig?: DaemonRuntimeConfig;
  /** 配置文件原文（测试注入；`installDaemon` / `daemonStatus` 会读真实文件）。 */
  configFileRaw?: string | null;
}

/** 读 CLI 配置文件原文（坏文件当没有）。 */
function readConfigFileRaw(): string | null {
  try {
    const file = configFile();
    return existsSync(file) ? readFileSync(file, 'utf-8') : null;
  } catch {
    return null;
  }
}

/** 当前进程是不是 bun —— gateway 入口用的是 `Bun.serve` ⇒ 必须跑在 bun 上。 */
function isBunRuntime(): boolean {
  return Boolean((process.versions as Record<string, string | undefined>).bun);
}

/**
 * 算出「要注册什么」—— **纯函数**（不写盘、不执行外部命令）⇒ 可直接单测。
 *
 * @throws 平台不支持 / 当前进程不是 bun ⇒ 明确报错（不静默降级）
 */
export function planDaemon(opts: DaemonPlanOptions = {}): DaemonPlan {
  const platform = opts.platform ?? (process.platform as DaemonPlatform);
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    throw new Error(
      `不支持的平台：${platform} —— 开机自启只实现了 macOS(launchd) / Linux(systemd) / Windows(计划任务)`,
    );
  }

  if (!opts.execPath && !isBunRuntime()) {
    // ⭐ 不静默降级：gateway 入口用 `Bun.serve`，用 node 起会直接跑不起来。
    throw new Error(
      '当前进程不是 bun —— gateway 入口（src/server/launcher.ts）依赖 Bun.serve。' +
        '请通过 `clawdao`（npm 包入口会自动 spawn 捆绑的 bun）执行本命令。',
    );
  }

  const pkgRoot = opts.packageRoot ?? packageRoot();
  const home = opts.home ?? homedir();
  const execPath = opts.execPath ?? process.execPath;
  const entry = join(pkgRoot, 'src', 'server', 'launcher.ts');
  const logPath = gatewayLogFile();
  const port = opts.port ?? 5291;
  const host = opts.host ?? '127.0.0.1';

  // ⭐ D1 的落点：把常驻能力（issue runner / 托管编排器）的开关与参数带进 env。
  //   env 优先于配置文件（`resolveDaemonRuntimeConfig` 已实现）；两者都没有 ⇒
  //   只输出 PORT/HOST（与历史行为一致，不凭空造配置）。
  const runtimeConfig = opts.runtimeConfig ?? resolveDaemonRuntimeConfig({
    fileRaw: opts.configFileRaw ?? null,
    env: process.env,
  });
  const env: Record<string, string> = {
    PORT: String(port),
    HOST: host,
    ...daemonRuntimeConfigEnv(runtimeConfig),
  };
  const base: Omit<DaemonPlan, 'unitPath'> = {
    platform,
    label: DAEMON_LABEL,
    execPath,
    entry,
    workDir: pkgRoot,
    env,
    logPath,
  };

  if (platform === 'darwin') {
    return {
      ...base,
      unitPath: join(home, 'Library', 'LaunchAgents', `${DAEMON_LABEL}.plist`),
    };
  }
  if (platform === 'linux') {
    return {
      ...base,
      unitPath: join(home, '.config', 'systemd', 'user', 'clawdao-gateway.service'),
    };
  }
  return { ...base, unitPath: null };
}

/* ------------------------------------------------------------ 单元内容 */

/**
 * XML 转义（plist 里的路径可能含 `&` / `<` / `>` /  引号）。
 *
 * ⭐ 连**单引号**也转义：`&apos;` 是 XML 1.0 的 5 个预定义实体之一
 *   （`&amp; &lt; &gt; &quot; &apos;`）⇒ 转义它**总是合法**，
 *   而 plist 里若哪天改用单引号包属性值，不转义就会破坏文件。
 *   ⇒ 宁可多转义一次，也不要留一个「只在某种写法下才炸」的坑。
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * systemd unit 里的路径转义。
 *
 * ⚠️ systemd 把 `%` 当**单元替换符**（`%i` / `%n` …）⇒ 路径里的字面 `%`
 *    必须写成 `%%`，否则含 `%` 的路径会让 systemd **拒绝加载整个 unit**。
 */
export function escapeSystemd(value: string): string {
  return value.replace(/%/g, '%%');
}

/** macOS launchd 的 plist 内容（**纯函数** ⇒ 内容可被单测断言）。 */
export function renderLaunchdPlist(plan: DaemonPlan): string {
  const args = [plan.execPath, plan.entry]
    .map((a) => `    <string>${escapeXml(a)}</string>`)
    .join('\n');
  const env = Object.entries(plan.env)
    .map(([k, v]) => `    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(plan.label)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(plan.workDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(plan.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(plan.logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
</dict>
</plist>
`;
}

/** Linux systemd --user 的 unit 内容（**纯函数**）。 */
export function renderSystemdUnit(plan: DaemonPlan): string {
  const env = Object.entries(plan.env)
    .map(([k, v]) => `Environment=${k}=${v}`)
    .join('\n');
  return `[Unit]
Description=ClawDao Gateway（本地优先运行时）
After=network.target

[Service]
Type=simple
ExecStart=${escapeSystemd(plan.execPath)} ${escapeSystemd(plan.entry)}
WorkingDirectory=${escapeSystemd(plan.workDir)}
Restart=always
RestartSec=5
${env}
StandardOutput=append:${escapeSystemd(plan.logPath)}
StandardError=append:${escapeSystemd(plan.logPath)}

[Install]
WantedBy=default.target
`;
}

/**
 * Windows 计划任务的 `schtasks` 参数（**纯函数**）。
 *
 * ⚠️ `/tr` 的值是**一整条命令字符串**（不是 argv 数组）⇒ 路径含空格时必须自己加引号。
 */
export function renderWindowsTaskArgs(plan: DaemonPlan): string[] {
  const tr = `"${plan.execPath}" "${plan.entry}"`;
  return [
    '/create',
    '/tn',
    WINDOWS_TASK_NAME,
    '/tr',
    tr,
    '/sc',
    'ONLOGON',
    '/rl',
    'LIMITED',
    '/f',
  ];
}

/* ------------------------------------------------------------ 激活 / 查询 */

/** 跑一条外部命令，返回 `{ok, status, stdout, stderr}`。 */
function run(cmd: string, args: string[]): { ok: boolean; status: number; out: string; err: string } {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 });
    return {
      ok: r.status === 0,
      status: r.status ?? -1,
      out: (r.stdout ?? '').trim(),
      err: (r.stderr ?? '').trim(),
    };
  } catch (e) {
    return { ok: false, status: -1, out: '', err: e instanceof Error ? e.message : String(e) };
  }
}

/** 桌面端那条 autostart 是否也在（⇒ 端口会抢）。 */
export function desktopAutostartPresent(platform: DaemonPlatform, home = homedir()): boolean {
  if (platform !== 'darwin') return false;
  return existsSync(join(home, 'Library', 'LaunchAgents', `${DESKTOP_LAUNCH_AGENT_LABEL}.plist`));
}

/**
 * 旧标签（`net.ddn.clawdao*`）遗留的单元文件（**纯函数**）。
 *
 * 只为清理用：新 label 与旧 label 是两套文件 ⇒ 不清理就会在开机时**同时拉起两个 gateway**
 * （两边都要 5291）。Linux / Windows 的单元名本来就不带 bundle id（`clawdao-gateway.service`
 * / 计划任务名 `ClawDao Gateway`）⇒ 无可清理。
 */
export function legacyUnitPaths(platform: DaemonPlatform, home = homedir()): string[] {
  if (platform !== 'darwin') return [];
  return legacyLaunchAgentPlistPaths(home);
}

/** 旧标签的 LaunchAgent 是否还在（只读检测，不删任何东西）。 */
export function legacyUnitsPresent(platform: DaemonPlatform, home = homedir()): boolean {
  return legacyUnitPaths(platform, home).some((p) => existsSync(p));
}

/**
 * 清掉旧标签的 LaunchAgent：先 `bootout`（不然进程还在跑），再删文件。
 *
 * 返回人读的进展行（调用方拼进命令输出）。**失败不抛**（清不掉只能告警，不该阻止安装）。
 */
export function cleanupLegacyUnits(platform: DaemonPlatform, home = homedir()): string[] {
  const lines: string[] = [];
  const uid = process.getuid?.() ?? 0;
  for (const p of legacyUnitPaths(platform, home)) {
    if (!existsSync(p)) continue;
    const label = p.split('/').pop()!.replace(/\.plist$/, '');
    if (platform === 'darwin') {
      run('launchctl', ['bootout', `gui/${uid}/${label}`]);
    }
    try {
      rmSync(p, { force: true });
      lines.push(`🧹 已清理旧标识的 LaunchAgent：${p}（label ${label}）`);
    } catch (e) {
      lines.push(
        `⚠️  旧标识的 LaunchAgent 清理失败（请手动删除）：${p}（${e instanceof Error ? e.message : String(e)}）`,
      );
    }
  }
  return lines;
}

/* ------------------------------------------------------------------ 命令 */

export interface DaemonCommandResult {
  code: number;
  message: string;
}

/**
 * 注册开机自启。
 *
 * ⚠️ 本函数**会写系统目录**（`~/Library/LaunchAgents` / `~/.config/systemd/user`）
 *    并调用系统的加载命令 ⇒ 只应由用户显式执行 `clawdao daemon install` 触发。
 */
export function installDaemon(opts: DaemonPlanOptions = {}): DaemonCommandResult {
  let plan: DaemonPlan;
  try {
    plan = planDaemon({
      ...opts,
      configFileRaw: opts.configFileRaw === undefined ? readConfigFileRaw() : opts.configFileRaw,
    });
  } catch (e) {
    return { code: 1, message: `❌ ${e instanceof Error ? e.message : String(e)}` };
  }

  const lines: string[] = [];

  // ⭐ 先清旧标识的 LaunchAgent（`net.ddn.clawdao*`）：不然它与新单元并存 ⇒ 开机抢 5291。
  lines.push(...cleanupLegacyUnits(plan.platform, opts.home));

  if (plan.platform === 'win32') {
    const args = renderWindowsTaskArgs(plan);
    const r = run('schtasks', args);
    if (!r.ok) {
      return {
        code: 1,
        message:
          `❌ 注册 Windows 计划任务失败（退出码 ${r.status}）\n` +
          `   ${r.err || r.out}\n` +
          `   你可以自己执行：schtasks ${args.join(' ')}`,
      };
    }
    lines.push(`✅ 已注册计划任务：${WINDOWS_TASK_NAME}（登录时启动）`);
    lines.push(`   命令：${plan.execPath} ${plan.entry}`);
  } else if (plan.platform === 'darwin') {
    const plistPath = plan.unitPath as string;
    try {
      mkdirSync(join(plistPath, '..'), { recursive: true });
      writeFileSync(plistPath, renderLaunchdPlist(plan), 'utf-8');
    } catch (e) {
      return {
        code: 1,
        message:
          `❌ 写 plist 失败：${plistPath}\n` +
          `   ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    lines.push(`✅ 已写入 launchd 配置：${plistPath}`);
    // 已加载过 ⇒ 先卸再装（幂等安装）。
    run('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}/${plan.label}`]);
    const r = run('launchctl', ['bootstrap', `gui/${process.getuid?.() ?? 0}`, plistPath]);
    if (!r.ok) {
      // 老系统没有 bootstrap ⇒ 退回 load（不静默：两条都失败才报错）
      const fallback = run('launchctl', ['load', '-w', plistPath]);
      if (!fallback.ok) {
        return {
          code: 1,
          message:
            `❌ 写入成功但**加载失败**（launchctl bootstrap / load 都不成功）\n` +
            `   ${r.err || r.out}\n` +
            `   你可以自己执行：launchctl bootstrap gui/${process.getuid?.() ?? 0} ${plistPath}`,
        };
      }
      lines.push('   （用 launchctl load 加载）');
    } else {
      lines.push('   （已 launchctl bootstrap 加载）');
    }
  } else {
    const unitPath = plan.unitPath as string;
    try {
      mkdirSync(join(unitPath, '..'), { recursive: true });
      writeFileSync(unitPath, renderSystemdUnit(plan), 'utf-8');
    } catch (e) {
      return {
        code: 1,
        message:
          `❌ 写 systemd unit 失败：${unitPath}\n` +
          `   ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    lines.push(`✅ 已写入 systemd user unit：${unitPath}`);
    run('systemctl', ['--user', 'daemon-reload']);
    const r = run('systemctl', ['--user', 'enable', '--now', 'clawdao-gateway.service']);
    if (!r.ok) {
      return {
        code: 1,
        message:
          `❌ 写入成功但**启用失败**（systemctl --user enable --now 返回非 0）\n` +
          `   ${r.err || r.out}\n` +
          `   你可以自己执行：systemctl --user daemon-reload && ` +
          `systemctl --user enable --now clawdao-gateway.service`,
      };
    }
    lines.push('   （已 systemctl --user enable --now）');
  }

  // ⭐ 冲突提示：桌面端 autostart 也在 ⇒ 两个都要 5291 ⇒ 开机抢端口。
  if (desktopAutostartPresent(plan.platform, opts.home)) {
    lines.push(
      '⚠️  检测到桌面端也注册了开机自启（net.clawdao）' +
        ' ⇒ 两者都要 5291 端口 ⇒ 开机时会抢。' +
        '建议只留一个（在桌面端设置里关掉自动启动，或在这里执行 uninstall）。',
    );
  }

  lines.push(`   日志：${plan.logPath}`);
  lines.push(`   验证：clawdao daemon status`);
  return { code: 0, message: lines.join('\n') };
}

/** 撤销开机自启。 */
export function uninstallDaemon(opts: DaemonPlanOptions = {}): DaemonCommandResult {
  let plan: DaemonPlan;
  try {
    plan = planDaemon({
      ...opts,
      configFileRaw: opts.configFileRaw === undefined ? readConfigFileRaw() : opts.configFileRaw,
    });
  } catch (e) {
    return { code: 1, message: `❌ ${e instanceof Error ? e.message : String(e)}` };
  }

  const lines: string[] = [];

  // ⭐ 卸载时一并清掉旧标识遗留的 LaunchAgent（旧版本装的）—— 不然它还会开机拉起旧的 gateway。
  lines.push(...cleanupLegacyUnits(plan.platform, opts.home));

  if (plan.platform === 'win32') {
    const r = run('schtasks', ['/delete', '/tn', WINDOWS_TASK_NAME, '/f']);
    if (!r.ok) {
      return {
        code: 1,
        message:
          `❌ 删除计划任务失败（退出码 ${r.status}）\n` +
          `   ${r.err || r.out}\n` +
          `   你可以自己执行：schtasks /delete /tn "${WINDOWS_TASK_NAME}" /f`,
      };
    }
    lines.push(`✅ 已删除计划任务：${WINDOWS_TASK_NAME}`);
  } else if (plan.platform === 'darwin') {
    const plistPath = plan.unitPath as string;
    run('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}/${plan.label}`]);
    if (existsSync(plistPath)) {
      try {
        rmSync(plistPath, { force: true });
        lines.push(`✅ 已删除：${plistPath}`);
      } catch (e) {
        return {
          code: 1,
          message:
            `❌ 删除失败：${plistPath}\n` +
            `   ${e instanceof Error ? e.message : String(e)}`,
        };
      }
    } else {
      lines.push(`（本来就没有：${plistPath}）`);
    }
  } else {
    const unitPath = plan.unitPath as string;
    run('systemctl', ['--user', 'disable', '--now', 'clawdao-gateway.service']);
    if (existsSync(unitPath)) {
      try {
        rmSync(unitPath, { force: true });
        lines.push(`✅ 已删除：${unitPath}`);
      } catch (e) {
        return {
          code: 1,
          message:
            `❌ 删除失败：${unitPath}\n` +
            `   ${e instanceof Error ? e.message : String(e)}`,
        };
      }
    } else {
      lines.push(`（本来就没有：${unitPath}）`);
    }
    run('systemctl', ['--user', 'daemon-reload']);
  }

  lines.push('   验证：clawdao daemon status');
  return { code: 0, message: lines.join('\n') };
}

/** 报告开机自启的注册状态。 */
export function daemonStatus(opts: DaemonPlanOptions = {}): DaemonCommandResult {
  let plan: DaemonPlan;
  try {
    plan = planDaemon({
      ...opts,
      configFileRaw: opts.configFileRaw === undefined ? readConfigFileRaw() : opts.configFileRaw,
    });
  } catch (e) {
    return { code: 1, message: `❌ ${e instanceof Error ? e.message : String(e)}` };
  }

  const lines: string[] = [`平台：${plan.platform}`];

  if (plan.platform === 'win32') {
    const r = run('schtasks', ['/query', '/tn', WINDOWS_TASK_NAME]);
    lines.push(`计划任务「${WINDOWS_TASK_NAME}」：${r.ok ? '✅ 已注册' : '❌ 未注册'}`);
    if (!r.ok) lines.push(`   （${r.err || r.out}）`);
  } else {
    const unitPath = plan.unitPath as string;
    const exists = existsSync(unitPath);
    lines.push(`单元文件：${unitPath}`);
    lines.push(`  ${exists ? '✅ 存在' : '❌ 不存在'}`);
    if (exists) {
      // 把单元内容读出来给用户看（他要看的是「到底注册了什么」）。
      try {
        const content = readFileSync(unitPath, 'utf-8');
        lines.push('  ── 内容 ──');
        lines.push(
          content
            .split('\n')
            .map((l) => `  │ ${l}`)
            .join('\n'),
        );
      } catch {
        /* 读不到就跳过 */
      }
    }
  }

  if (desktopAutostartPresent(plan.platform, opts.home)) {
    lines.push('⚠️  桌面端 autostart（net.clawdao）也在注册中 ⇒ 端口 5291 会抢');
  }
  if (legacyUnitsPresent(plan.platform, opts.home)) {
    lines.push(
      '⚠️  检测到旧标识的 LaunchAgent（`net.ddn.clawdao` / `net.ddn.clawdao.gateway`）仍在' +
        ' ⇒ 会与新 label 并存、开机抢 5291。执行 `clawdao daemon install` 会自动清理。',
    );
  }
  lines.push('');
  lines.push('装 / 卸：clawdao daemon install / clawdao daemon uninstall');
  return { code: 0, message: lines.join('\n') };
}
