/**
 * `project_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 5 条命令：
 * `project_start` · `project_stop` · `project_status` ·
 * `project_list_running` · `project_open_terminal`
 *
 * ## 契约逐字对齐 Rust `project_runtime.rs`
 *
 * ⭐ `ProjectStateDto` 带 `#[serde(rename_all = "camelCase")]` ⇒
 *   字段是 **camelCase**（`entryUrl` / `startedAt`）。
 * ⭐ 命令参数也是 camelCase（Tauri v2 的规则）：
 *   `projectPath` / `declaredPort` / `declaredPorts`。
 *
 * ## 与 Rust 版的差异（**已登记 plan 076 §3.6**）
 *
 * ⚠️ Rust 版把子进程包进 `PerProjectSandbox`（setsid + rlimit，ADR-042）。
 *   sidecar 这一层用 **`detached: true`（独立进程组）** 达到同等的关键效果：
 *   停止时能**整组回收**（`kill(-pid)`），不会留孤儿占着端口。
 *   rlimit 级别的资源上限**没有**在这里复刻 —— sidecar 的容器沙箱
 *   （W2）覆盖的是 **agent 命令**，不是用户项目进程。
 *
 * ⭐ **端口预检**（2026-12-07 修正）：
 *   ① 启动前先按**台账**回收上次 sidecar 留下的自家孤儿（`project-runtime-registry.ts`）
 *      —— 只杀自己写进台账的 pid，天然不会误杀；
 *   ② 端口仍被占：占用者是 ClawDao 自带运行时（`isOwnProcess`）⇒ 回收后重试；
 *      否则**一律报错、绝不杀**（用户的 node / 数据库 / 手动起的服务都不碰），
 *      并按占用者 cwd 是否在本项目内给出**不同的**文案（`buildPortConflictMessage`）。
 *
 *   ⚠️ 旧实现只有 ②，且把「自家」判成**可执行文件路径白名单**
 *     ⇒ 用户项目跑的是用户自己的 node ⇒ 「自家僵尸回收」对用户项目**永远不命中**
 *     ⇒ 上次留下的孤儿被判成「其它程序占用」⇒ 硬报错（真机实测，见台账模块注释）。
 */

/* ------------------------------------------------------------------ 类型 */

import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { resolve as resolvePath } from 'path';

import { openTerminal } from '../projectRunner';
import { getProcessCwd, getProcessExePath, isPortListening, probePort } from '../port-probe';
import { buildPortConflictMessage, isPathInside } from '../project-port-conflict';
import { killProcessGroup } from '../process-group';
import {
  reapProjectRecords,
  reapProjectRecordsAndWait,
  removeProjectRecord,
  writeProjectRecord,
} from '../project-runtime-registry';
import { nowRfc3339 } from '../time';

/** Rust `ProjectStateDto`（camelCase）。 */
export interface ProjectStateDto {
  path: string;
  /** starting | running | stopped | error */
  state: string;
  pid: number | null;
  port: number | null;
  entryUrl: string | null;
  startedAt: string | null;
  error: string | null;
}

/** 无端口时也宣告 running 的宽限期（照搬 Rust `NO_PORT_GRACE_SECS` = 20s）。 */
const NO_PORT_GRACE_SECS = 20;

/** 端口探测轮询间隔（照搬 Rust `MONITOR_TICK_MS` = 1000ms）。 */
const MONITOR_TICK_MS = 1000;

/* ------------------------------------------------------- shell 注入校验 */

/**
 * ⭐ 拒绝 shell 注入原语（逐字照搬 Rust `core/security/shell_escape.rs`
 *   的 `validate_no_injection`）。
 *
 * ⚠️ 命令会整串进 `sh -c` ⇒ `;` / 换行 / 反引号 / `$(` 都必须拒。
 *   （`&&` / 管道等**存量单行组合**保留 —— 与 Rust 侧一致。）
 *
 * @returns 错误描述（位置 + 禁止的字符）；合法时返回 `null`。
 */
export function validateNoInjection(s: string): string | null {
  const bad = [';', '\n', '\r', '`'];
  const chars = Array.from(s);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (bad.includes(ch)) {
      return `position ${i}: forbidden shell character \`${ch}\``;
    }
    if (ch === '$' && chars[i + 1] === '(') {
      return `position ${i}: forbidden shell substitution \`$(\``;
    }
  }
  return null;
}

/* ------------------------------------------------------------- 内部状态 */

interface ProjectProc {
  pid: number;
  child: ChildProcess;
  startedAt: string;
  state: string;
  port: number | null;
  entryUrl: string | null;
  error: string | null;
  /** 进程最近输出（用于失败时给出人话，而不是干巴巴一句 error）。 */
  outputTail: string;
}

/** ⭐ 按**项目路径**登记的进程表（Rust 侧是 `HashMap<String, ProjectProc>`）。 */
const processes = new Map<string, ProjectProc>();

/** 归一化项目路径（Rust 侧用传入的 path 作 key，这里统一成绝对路径）。 */
function normalizeProjectPath(p: string): string {
  return resolvePath(p);
}

function toDto(path: string, proc: ProjectProc | undefined): ProjectStateDto {
  if (!proc) {
    return {
      path,
      state: 'stopped',
      pid: null,
      port: null,
      entryUrl: null,
      startedAt: null,
      error: null,
    };
  }
  return {
    path,
    state: proc.state,
    pid: proc.pid,
    port: proc.port,
    entryUrl: proc.entryUrl,
    startedAt: proc.startedAt,
    error: proc.error,
  };
}

/** 收集进程的输出尾巴（最多 2KB）。 */
function appendOutput(proc: ProjectProc, chunk: string): void {
  proc.outputTail = (proc.outputTail + chunk).slice(-2048);
}

/** ⭐ 杀整个**进程组** —— 唯一实现在 `../process-group`（§10），这里不再自留一份。 */

/** 端口是否被占用（且是谁）。 */
async function checkPortsBusy(
  ports: number[],
): Promise<Array<{ port: number; owner: string | null }>> {
  const busy: Array<{ port: number; owner: string | null }> = [];
  for (const port of ports) {
    if (await isPortListening(port)) {
      const pr = await probePort(port);
      busy.push({ port, owner: pr.ownerName });
    }
  }
  return busy;
}

/* ------------------------------------------------------------ 命令实现 */

/** `project_start` —— 启动一个用户项目。 */
export async function projectStart(
  args: Record<string, unknown>,
): Promise<ProjectStateDto> {
  const projectPath = normalizeProjectPath(String(args.projectPath ?? ''));
  const command = String(args.command ?? '');
  const declaredPort =
    typeof args.declaredPort === 'number' ? (args.declaredPort as number) : null;
  const declaredPorts = Array.isArray(args.declaredPorts)
    ? (args.declaredPorts as number[]).filter((p) => typeof p === 'number')
    : [];

  // 已在跑 ⇒ 直接回现状（照搬 Rust 的幂等语义）
  const existing = processes.get(projectPath);
  if (existing) return toDto(projectPath, existing);

  if (projectPath.length === 0) {
    throw new Error('projectPath 不能为空');
  }
  if (!existsSync(projectPath)) {
    throw new Error(`项目目录不存在：${projectPath}`);
  }

  // ① shell 注入校验（照搬 Rust：先于一切）
  const injection = validateNoInjection(command);
  if (injection) {
    throw new Error(`启动命令包含禁止的 shell 语法（${injection}）：${command}`);
  }

  // ② 台账回收：**上次 sidecar 留下的自家孤儿**（2026-12-07 实测的真 bug）
  //    `detached` 子进程不随 sidecar 死 + 进程表是纯内存 ⇒ 重启后完全不认识它
  //    ⇒ 只杀**自己写进台账的 pid**（天然不会误杀用户手动起的服务），并等它真的死。
  await reapProjectRecordsAndWait(projectPath);

  // ③ 端口预检（两段式：**证不出来是我们的** ⇒ 报错；自家进程 ⇒ 回收僵尸）
  const allPorts =
    declaredPort !== null ? [...new Set([declaredPort, ...declaredPorts])] : declaredPorts;
  const busy = await checkPortsBusy(allPorts);
  if (busy.length > 0) {
    const foreign: string[] = [];
    const inProject: string[] = [];
    for (const b of busy) {
      const pr = await probePort(b.port);
      if (pr.owned) continue; // ClawDao 自带运行时 ⇒ 走下面的回收分支
      const name = pr.ownerName ?? b.owner ?? '未知进程';
      const cwd = pr.ownerPid ? getProcessCwd(pr.ownerPid) : null;
      if (cwd && isPathInside(cwd, projectPath)) {
        inProject.push(
          `${b.port}（${name}${pr.ownerPid ? `，pid ${pr.ownerPid}` : ''}，工作目录在本项目内）`,
        );
      } else {
        foreign.push(`${b.port}（被 ${name} 占用）`);
      }
    }
    if (foreign.length > 0 || inProject.length > 0) {
      throw new Error(buildPortConflictMessage(foreign, inProject));
    }
    // 自家僵尸 ⇒ 回收后重试
    for (const b of busy) {
      const pr = await probePort(b.port);
      if (pr.ownerPid) killProcessGroup(pr.ownerPid);
    }
    await new Promise((r) => setTimeout(r, 500));
    const stillBusy = await checkPortsBusy(allPorts);
    if (stillBusy.length > 0) {
      const detail = stillBusy
        .map((b) => `${b.port}（被 ${b.owner ?? '未知进程'} 占用）`)
        .join('、');
      throw new Error(
        `端口 ${detail} 已被占用。请先在「设置」中修改端口，或停止占用进程后重试。`,
      );
    }
  }

  // ④ 起进程
  const shell = process.platform === 'win32' ? 'cmd' : 'sh';
  const shellArgs = process.platform === 'win32' ? ['/c', command] : ['-c', command];
  const targetPort = declaredPort ?? allPorts[0] ?? null;

  let child: ChildProcess;
  try {
    child = spawn(shell, shellArgs, {
      cwd: projectPath,
      detached: true, // ⭐ 独立进程组 ⇒ 停止时能整组回收
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
  } catch (err) {
    throw new Error(`启动失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const proc: ProjectProc = {
    pid: child.pid ?? -1,
    child,
    startedAt: nowRfc3339(),
    state: 'starting',
    port: null,
    entryUrl: null,
    error: null,
    outputTail: '',
  };
  processes.set(projectPath, proc);
  // ⭐ 落台账：sidecar 重启 / 异常退出后，靠它认出「这个 pid 是我们自己起的」
  writeProjectRecord({
    projectPath,
    pid: proc.pid,
    port: targetPort,
    startedAt: proc.startedAt,
    // 第二道证据：回收前用它（或 cwd）确认 pid 没被系统复用
    exePath: getProcessExePath(proc.pid),
  });

  child.stdout?.on('data', (c: Buffer) => appendOutput(proc, c.toString()));
  child.stderr?.on('data', (c: Buffer) => appendOutput(proc, c.toString()));

  child.on('error', (err: Error) => {
    proc.state = 'error';
    proc.error = err.message;
    processes.delete(projectPath);
    removeProjectRecord(projectPath);
  });

  child.on('exit', (code: number | null) => {
    removeProjectRecord(projectPath);
    if (proc.state === 'running') {
      // 正常跑完 ⇒ 从登记表移除
      processes.delete(projectPath);
      return;
    }
    proc.state = 'error';
    proc.error = proc.outputTail.trim().slice(-500) || `进程退出（code ${code ?? 'null'}）`;
    processes.delete(projectPath);
  });

  // ⑤ 监控端口：探测到监听 ⇒ running + entryUrl
  void monitorPort(projectPath, proc, targetPort);

  return toDto(projectPath, proc);
}

/** 轮询端口，把状态从 starting 推进到 running。 */
async function monitorPort(
  projectPath: string,
  proc: ProjectProc,
  targetPort: number | null,
): Promise<void> {
  const deadline = Date.now() + NO_PORT_GRACE_SECS * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, MONITOR_TICK_MS));
    if (!processes.has(projectPath)) return; // 已经被 stop / exit 清掉
    if (targetPort !== null && (await isPortListening(targetPort))) {
      proc.port = targetPort;
      // ⭐ 照搬 Rust `project_runtime.rs:603`：`http://localhost:<port>/`（带尾斜杠）
      proc.entryUrl = `http://localhost:${targetPort}/`;
      proc.state = 'running';
      return;
    }
  }
  // 宽限期到：没有端口的纯 CLI 项目也算 running（照搬 Rust 语义）
  if (processes.has(projectPath) && proc.state === 'starting') {
    proc.state = 'running';
  }
}

/** `project_stop` —— 停止一个项目（整组 kill）。 */
export function projectStop(args: Record<string, unknown>): ProjectStateDto {
  const projectPath = normalizeProjectPath(String(args.projectPath ?? ''));
  const proc = processes.get(projectPath);
  if (!proc) {
    // 幂等：没在跑也算成功（前端 `stopProject` 依赖这一点）
    return toDto(projectPath, undefined);
  }
  killProcessGroup(proc.pid);
  processes.delete(projectPath);
  removeProjectRecord(projectPath);
  return {
    path: projectPath,
    state: 'stopped',
    pid: proc.pid,
    port: null,
    entryUrl: null,
    startedAt: proc.startedAt,
    error: null,
  };
}

/** `project_status` —— 查一个项目的运行状态（未运行返回 null）。 */
export function projectStatus(args: Record<string, unknown>): ProjectStateDto | null {
  const projectPath = normalizeProjectPath(String(args.projectPath ?? ''));
  const proc = processes.get(projectPath);
  if (!proc) return null;
  return toDto(projectPath, proc);
}

/** `project_list_running` —— 列出所有运行中的项目。 */
export function projectListRunning(): ProjectStateDto[] {
  const out: ProjectStateDto[] = [];
  for (const [path, proc] of processes) {
    if (proc.state === 'running' || proc.state === 'starting') {
      out.push(toDto(path, proc));
    }
  }
  return out;
}

/** `project_open_terminal` —— 在项目目录打开系统终端。 */
export function projectOpenTerminal(args: Record<string, unknown>): void {
  const projectPath = normalizeProjectPath(String(args.projectPath ?? ''));
  const r = openTerminal(projectPath);
  if (!r.success) {
    throw new Error(r.error ?? '打开终端失败');
  }
}

/**
 * ⭐ sidecar 退出时把项目进程**全部收干净**（照 `commands/aigc.ts` 的同款做法）。
 *
 * 为什么必须做：`projectStart` 用 `detached: true` ⇒ 子进程**不随 sidecar 退出而死**
 * ⇒ 关掉应用后项目还在后台跑、还占着端口 ⇒ 下次启动被判成「端口被占用」。
 *
 * ⚠️ `process.on('exit')` 里**只能同步操作** ⇒ `killProcessGroup` 是同步的 ✓。
 * ⚠️ SIGINT / SIGTERM 要**自己转交**：注册监听器后默认行为不再生效。
 */
function installExitCleanup(): void {
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    for (const proc of processes.values()) {
      killProcessGroup(proc.pid);
    }
    processes.clear();
    // 顺带回收**上一次** sidecar 留下的孤儿（台账里 pid 还活着的）。
    reapProjectRecords();
  };

  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      cleanup();
      process.exit(128 + (sig === 'SIGINT' ? 2 : sig === 'SIGTERM' ? 15 : 1));
    });
  }
}

installExitCleanup();

/** 测试用：清空进程登记表（同时清掉这些项目的台账条目）。 */
export function __resetProjectRuntimeForTests(): void {
  for (const [path, proc] of processes) {
    try {
      killProcessGroup(proc.pid);
    } catch {
      /* ignore */
    }
    removeProjectRecord(path);
  }
  processes.clear();
}
