/**
 * `src/port-probe.ts` —— **端口探测**（谁在听这个端口？是我们的人吗？）——
 * plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `endpoints/probe.rs`
 *
 * | Rust | 这里 |
 * |---|---|
 * | `is_listening(port)` | `isPortListening(port)` |
 * | `port_owner(port)` | `getPortOwner(port)` |
 * | `is_own_process(pid)` | `isOwnProcess(pid)` |
 *
 * ⭐ **归属白名单**逐字对齐 `endpoints/ownership.rs`（**2026-12-07 补齐漂移**）：
 *   4 个全小写 marker + 匹配前 `\`→`/` 归一 + 统一小写。
 *
 *   ⚠️ 漂移的代价（Rust 侧 2026-10-23 实测，注释见 `ownership.rs`）：
 *   旧实现直接 `path.contains(marker)`，而 **Windows 路径是反斜杠**
 *   ⇒ 三个正斜杠 marker 在 Windows 上**一个都命中不了**
 *   ⇒ Windows 上「自家进程」判定全线失效：① 该接管的拒绝接管 ② 该杀的没杀。
 *   ⇒ sidecar 这份当时没跟上修复，本轮补齐（`isOwnPath` 是纯函数，有单测钉住）。
 *
 * ⭐ 探测用 **回环 + 250ms 超时**（照搬 Rust `PROBE_TIMEOUT`）：
 *   localhost 上要么立刻 refuse、要么立刻 accept ⇒ 250ms 只兜防火墙 DROP。
 */

import { spawnSync } from 'child_process';
import { existsSync, readlinkSync } from 'fs';
import { createConnection } from 'net';

/** 回环探测超时（照搬 Rust `PROBE_TIMEOUT` = 250ms）。 */
const PROBE_TIMEOUT_MS = 250;

/**
 * ⭐ ClawDao 自家进程的可执行路径特征（逐字对齐 Rust `OWN_MARKERS`）。
 *
 * ⚠️ 这是**杀进程的唯一闸门** ⇒ 一旦放宽就会误杀用户的 node / postgres / 系统服务。
 * ⚠️ 匹配前必须 `normalizeForMatch()`（`\`→`/` + 小写）—— 否则 Windows 上恒 false。
 */
export const OWN_MARKERS: readonly string[] = [
  '/clawdao.app/',
  '/.clawdao/',
  '/clawdao/',
  '/@clawdao/clawdao/',
];

/** 把路径归一成「正斜杠 + 小写」，让 marker 跨平台可用（照搬 Rust `normalize_for_match`）。 */
export function normalizeForMatch(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

/** 这条**路径**是不是 ClawDao 自家的（纯函数，可直接测）。 */
export function isOwnPath(path: string): boolean {
  const normalized = normalizeForMatch(path);
  return OWN_MARKERS.some((m) => normalized.includes(m));
}

/** Rust `PortProbe`（camelCase）。 */
export interface PortProbe {
  port: number;
  listening: boolean;
  ownerName: string | null;
  ownerPid: number | null;
  /** 占用者是不是 ClawDao 自家进程（能否一键清理）。 */
  owned: boolean;
}

/** 端口上有人在听吗？（回环连接，250ms 超时）。 */
export function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const sock = createConnection({ host: '127.0.0.1', port });
    sock.setTimeout(PROBE_TIMEOUT_MS, () => {
      sock.destroy();
      done(false);
    });
    sock.on('connect', () => {
      sock.destroy();
      done(true);
    });
    sock.on('error', () => {
      sock.destroy();
      done(false);
    });
  });
}

/**
 * 找监听某端口的进程 `(pid, name)`。
 *
 * ⭐ Unix 用 `lsof -F pc`（机器可读输出：`p<pid>` 起一个进程块、`c<command>` 是命令名）
 *   —— 命令名里可能带空格，表格输出不好解析。
 * ⭐ Windows 用 `netstat -ano`（Windows 没有 lsof）。
 */
export function getPortOwner(port: number): { pid: number; name: string } | null {
  if (process.platform === 'win32') {
    try {
      const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 5000 });
      const text = out.stdout ?? '';
      const needle = `:${port}`;
      for (const line of text.split('\n')) {
        if (!line.includes('LISTENING')) continue;
        const cols = line.trim().split(/\s+/);
        const local = cols[1] ?? '';
        const pidRaw = cols[cols.length - 1] ?? '';
        if (!local.endsWith(needle)) continue;
        const pid = Number.parseInt(pidRaw, 10);
        if (!Number.isFinite(pid)) continue;
        return { pid, name: getProcessExeName(pid) };
      }
      return null;
    } catch {
      return null;
    }
  }

  try {
    const out = spawnSync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pc'],
      { encoding: 'utf8', timeout: 5000 },
    );
    const text = out.stdout ?? '';
    let pid: number | null = null;
    let name: string | null = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('p')) {
        if (pid === null) {
          const parsed = Number.parseInt(line.slice(1).trim(), 10);
          if (Number.isFinite(parsed)) pid = parsed;
        }
      } else if (line.startsWith('c')) {
        if (name === null) name = line.slice(1).trim();
      }
      if (pid !== null && name !== null) break;
    }
    if (pid === null) return null;
    return { pid, name: name ?? 'unknown' };
  } catch {
    return null;
  }
}

/**
 * macOS：`proc_pidpath(pid, buf, len)` 的**懒加载单例**（成功 ⇒ 缓存符号；
 * 失败 ⇒ 缓存 null，之后直接走 `ps` 兜底，不再反复尝试）。
 *
 * ⭐ 用 `require` 而非顶层 `import 'bun:ffi'`：本模块必须能在 Node 里加载
 *   （`bun:ffi` 只在 Bun 里存在）；require 失败被 catch ⇒ 非 Bun 运行时静默降级。
 */
function procPidPathDarwin(pid: number): string | null {
  try {
    if (procPidPathSymbol === undefined) procPidPathSymbol = loadProcPidPath();
    if (!procPidPathSymbol) return null;
    const buf = Buffer.alloc(4096);
    const n = procPidPathSymbol(pid, buf, buf.length);
    return n > 0 ? buf.toString('utf8', 0, n) : null;
  } catch {
    procPidPathSymbol = null;
    return null;
  }
}

type ProcPidPathFn = (pid: number, buf: Buffer, size: number) => number;
let procPidPathSymbol: ProcPidPathFn | null | undefined;

function loadProcPidPath(): ProcPidPathFn | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, suffix, ptr } = require('bun:ffi') as typeof import('bun:ffi');
    const lib = dlopen(`libSystem.${suffix}`, {
      proc_pidpath: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
    });
    const raw = lib.symbols.proc_pidpath as unknown as
      (pid: number, buf: number, size: number) => number;
    // ⭐ 指针转换收在这层（调用方只见 Buffer，看不到 bun:ffi 的 ptr）。
    return (pid, buf, size) => raw(pid, ptr(buf) as unknown as number, size);
  } catch {
    return null;
  }
}

/**
 * 进程的**可执行文件路径**。查不到返回 `null`
 * —— 调用方一律按「不是我们的」处理（照搬 Rust `exe_path` 的语义）。
 *
 * ⭐ v1.0.39 / plan 189 —— macOS 分支改用 `proc_pidpath`（libSystem 的
 *   系统级 API，`ps` 本身就是调它），**不再 spawn `ps`**：
 *   实测（2026-12-13）部分受限执行环境里 `posix_spawn 'ps'` 直接 EPERM
 *   ⇒ 曾以为「exe 查不到」—— 换成 FFI 调用后任何环境都查得到；
 *   且少一次进程 spawn（更快、无超时风险）。FFI 加载失败 ⇒ 退回 `ps` 老路。
 */
export function getProcessExePath(pid: number): string | null {
  if (process.platform === 'linux') {
    const link = `/proc/${pid}/exe`;
    if (!existsSync(link)) return null;
    try {
      return readlinkSync(link);
    } catch {
      return null;
    }
  }
  if (process.platform === 'darwin') {
    // ⭐ 首选：proc_pidpath（系统级 API，免 spawn；见函数头注释）。
    const viaFfi = procPidPathDarwin(pid);
    if (viaFfi !== null) return viaFfi;
    // 兜底：FFI 不可用 ⇒ 老路（spawn ps）。
    try {
      const out = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
        encoding: 'utf8',
        timeout: 5000,
      });
      const v = (out.stdout ?? '').trim();
      return v.length > 0 ? v : null;
    } catch {
      return null;
    }
  }
  // Windows：wmic 在新版本 Windows 上已弃用 ⇒ 用 tasklist 兜底（只拿名字，够判归属）
  try {
    const out = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const line = (out.stdout ?? '').split('\n').find((l) => l.includes(`"${pid}"`));
    if (!line) return null;
    const m = /"([^"]+)"/.exec(line);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** 只要进程名（用于错误文案）。 */
export function getProcessExeName(pid: number): string {
  const path = getProcessExePath(pid);
  if (!path) return 'unknown';
  const segs = path.split(/[\\/]/).filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1] : 'unknown';
}

/** 这个 pid 是不是 ClawDao 自己起的进程（照搬 Rust `is_own_process`）。 */
export function isOwnProcess(pid: number): boolean {
  const path = getProcessExePath(pid);
  if (!path) return false;
  return isOwnPath(path);
}

/**
 * 进程的**当前工作目录**。查不到返回 `null`。
 *
 * ⭐ 用途：`project_start` 的端口预检要区分「占用者是不是**这个项目自己**的进程」
 *   —— `isOwnProcess()` 判的是**可执行文件路径**（ClawDao 自带运行时），
 *   而用户项目跑的是**用户自己的 node / python** ⇒ 永远不匹配。
 *   cwd 是「这个进程属于哪个项目」唯一可靠的现场证据。
 *
 * ⚠️ 只用于**分类与提示**，不作为 kill 的闸门（宁可留着也不误杀用户手动起的服务）。
 * ⚠️ Windows 暂不支持（`wmic` 已弃用）⇒ 返回 `null` ⇒ 调用方按「未知」处理。
 */
export function getProcessCwd(pid: number): string | null {
  if (!Number.isFinite(pid) || pid <= 0) return null;

  if (process.platform === 'linux') {
    const link = `/proc/${pid}/cwd`;
    if (!existsSync(link)) return null;
    try {
      return readlinkSync(link);
    } catch {
      return null;
    }
  }

  if (process.platform === 'darwin') {
    try {
      const out = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
        encoding: 'utf8',
        timeout: 5000,
      });
      for (const line of (out.stdout ?? '').split('\n')) {
        if (line.startsWith('n')) {
          const v = line.slice(1).trim();
          if (v.length > 0) return v;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // Windows：拿 cwd 没有免管理员的可靠办法 ⇒ 如实返回 null。
  return null;
}

/**
 * 探一个端口：谁在听、是不是我们的人（照搬 Rust `probe`）。
 *
 * ⚠️ 「在听但查不到占用者」是**正常情况**（权限不足 / lsof 不在）
 *   ⇒ 此时 `owned=false` ⇒ **不允许**一键清理（宁可留着也不误杀）。
 */
export async function probePort(port: number): Promise<PortProbe> {
  if (!(await isPortListening(port))) {
    return { port, listening: false, ownerName: null, ownerPid: null, owned: false };
  }
  const owner = getPortOwner(port);
  if (!owner) {
    return { port, listening: true, ownerName: null, ownerPid: null, owned: false };
  }
  return {
    port,
    listening: true,
    ownerName: owner.name,
    ownerPid: owner.pid,
    owned: isOwnProcess(owner.pid),
  };
}
