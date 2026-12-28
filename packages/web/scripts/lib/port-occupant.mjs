/**
 * dev 端口占用者的**归属判定**（跨平台，Windows / macOS / Linux 一份实现）。
 *
 * WHY
 *   2026-10-23 起，dev 启动前的清场逻辑改成「**只杀自家 vite**」——
 *   端口 6001 落在 X11 的历史段（6000-6063，XQuartz 的 display :1 = 6001）⇒
 *   「杀端口上的任何占用者」= **dev 杀别人**（把用户的 X11 服务杀掉）。
 *
 *   ⭐⭐ 但这个改动当时**只做在了 POSIX 分支**上，Windows 分支还留在
 *   「无条件杀」—— 而且桌面端的 `dev-server.mjs` 虽然**看起来**做了归属判断，
 *   它在 Windows 上用的是 `tasklist`，那玩意只给出**映像名**（`node.exe`），
 *   **拿不到命令行** ⇒ 拿 `'vite'` 去比 `node.exe` 永远不匹配 ⇒
 *   **自己的旧 dev 会话也永远清不掉**（症状是「Port 6001 is already in use」）。
 *
 *   ⇒ 本模块把「谁占着端口 / 它是不是我们的 / 能不能杀」三件事收敛到**一个**实现，
 *   三个调用方（`kill-port.mjs` / `kill-port-and-dev.mjs` / `dev-server.mjs`）
 *   全部走它 ⇒ **不再有第二份会分叉的拷贝**。
 *
 * 跨平台要点
 *   - 列出端口占用者
 *     · POSIX：`lsof -ti :<port>`
 *     · Windows：`netstat -ano -p tcp` ⇒ **精确**比对本地端口
 *       （旧的 `netstat | findstr :6001` 会连 `16001` / `60010` 一起匹上）
 *   - 读**完整命令行**（归属判定的唯一依据）
 *     · POSIX：`ps -p <pid> -o command=`
 *     · Windows：`Get-CimInstance Win32_Process` 的 `CommandLine`
 *       （⚠ `tasklist` 只有映像名，`wmic` 在 Win11 24H2+ 已被移除 ⇒ 只能用 CIM）
 *   - 读不到命令行 ⇒ **当作「不是我们的」⇒ 不杀**（失败模式安全：宁可 dev 起不来，
 *     也不杀别人的进程）。
 */
import { execFileSync } from 'node:child_process';
import { platform } from 'node:os';

/** 自家 dev server 的归属标记（vite）。 */
export const OWNER_MARKER = 'vite';

const IS_WINDOWS = platform() === 'win32';

/**
 * 列出**正在监听**该端口的进程 PID。
 * @returns {number[]}
 */
export function listPortHolderPids(port) {
  try {
    if (IS_WINDOWS) {
      const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20000,
      });
      const pids = new Set();
      for (const line of out.split(/\r?\n/)) {
        // 形如：TCP  0.0.0.0:6001  0.0.0.0:0  LISTENING  12345
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        if (parts[0].toUpperCase() !== 'TCP') continue;
        if (parts[3].toUpperCase() !== 'LISTENING') continue;
        const local = parts[1];
        // 本地端口：IPv4 `1.2.3.4:6001` / IPv6 `[::1]:6001` 都要取对
        const localPort = local.slice(local.lastIndexOf(':') + 1);
        if (localPort !== String(port)) continue;
        const pid = parts[4];
        if (/^\d+$/.test(pid)) pids.add(Number(pid));
      }
      return [...pids];
    }
    const out = execFileSync('lsof', ['-ti', `:${port}`], {
      encoding: 'utf8',
      timeout: 20000,
    }).trim();
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number);
  } catch {
    // 端口没人占 / 工具不可用 ⇒ 没有占用者
    return [];
  }
}

/**
 * 读一批进程的**完整命令行**。
 * @param {number[]} pids
 * @returns {Map<number, string>} 读不到的 PID **不在** map 里（= 未知 ⇒ 不杀）
 */
export function readCommandLines(pids) {
  const result = new Map();
  if (!pids.length) return result;
  try {
    if (IS_WINDOWS) {
      // ⚠ 一次调用读全部（每次 ~1s 的 PowerShell 启动开销，N 个 PID 就 N 倍）
      const filter = pids.map((p) => `ProcessId=${p}`).join(' OR ');
      // ⭐ 脚本里只用**单引号**：这个参数要穿过 Windows 的命令行转义层，
      //   内层再出现双引号极易被吃掉。
      const ps =
        `Get-CimInstance Win32_Process -Filter '${filter}' ` +
        `| ForEach-Object { $_.ProcessId.ToString() + '|' + $_.CommandLine }`;
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { encoding: 'utf8', windowsHide: true, timeout: 30000 },
      );
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const sep = trimmed.indexOf('|');
        if (sep <= 0) continue;
        const pid = Number(trimmed.slice(0, sep));
        if (!Number.isInteger(pid)) continue;
        const cmd = trimmed.slice(sep + 1).trim();
        if (cmd) result.set(pid, cmd);
      }
      return result;
    }
    const out = execFileSync('ps', ['-p', pids.join(','), '-o', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 20000,
    });
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const sp = trimmed.indexOf(' ');
      if (sp <= 0) continue;
      const pid = Number(trimmed.slice(0, sp));
      if (!Number.isInteger(pid)) continue;
      const cmd = trimmed.slice(sp + 1).trim();
      if (cmd) result.set(pid, cmd);
    }
    return result;
  } catch {
    return result;
  }
}

/** 单词字符（用来判断标记是不是「一个独立的词」）。 */
function isWordChar(ch) {
  return /[a-z0-9_]/i.test(ch);
}

/**
 * 命令行里有没有出现这个标记（**按词**匹配，不是裸子串）。
 *
 * ⭐ 为什么不能裸 `includes`：裸子串会把 `C:\tools\invite-editor.exe`
 * 这种**别人的**程序判成「我们的」⇒ 又变成 dev 杀别人。
 * 而真正的 vite 长这样：`node …\node_modules\vite\bin\vite.js`
 * ⇒ 标记两边都是分隔符（`/ \ . 空格`）⇒ 词匹配能命中。
 */
export function commandLineHasMarker(commandLine, marker) {
  if (!commandLine) return false;
  const text = commandLine.toLowerCase();
  const needle = String(marker).toLowerCase();
  if (!needle) return false;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    const before = idx > 0 ? text[idx - 1] : '';
    const after = idx + needle.length < text.length ? text[idx + needle.length] : '';
    if (!isWordChar(before) && !isWordChar(after)) return true;
    idx = text.indexOf(needle, idx + 1);
  }
  return false;
}

/** 强杀一个 PID（尽力而为，失败不抛）。 */
export function killPid(pid) {
  try {
    if (IS_WINDOWS) {
      execFileSync('taskkill', ['/F', '/PID', String(pid)], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 20000,
      });
    } else {
      execFileSync('kill', ['-9', String(pid)], { stdio: 'ignore', timeout: 20000 });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 清场：**只杀自家**（命令行里带 `marker` 的）端口占用者。
 *
 * @param {{ port: number, marker?: string, log?: (msg: string) => void }} opts
 * @returns {{ killed: number[], spared: number[] }}
 */
export function killPortIfOwned({ port, marker = OWNER_MARKER, log = () => {} }) {
  const pids = listPortHolderPids(port);
  const killed = [];
  const spared = [];
  if (!pids.length) return { killed, spared };

  const commandLines = readCommandLines(pids);
  for (const pid of pids) {
    const cmd = commandLines.get(pid);
    if (!cmd) {
      // 读不到命令行 ⇒ **当作不是我们的** ⇒ 不杀（失败模式安全）
      log(`[kill-port] Port ${port} held by PID ${pid} (command line unreadable); leaving alone`);
      spared.push(pid);
      continue;
    }
    if (!commandLineHasMarker(cmd, marker)) {
      log(`[kill-port] Port ${port} held by PID ${pid} (not our ${marker}); leaving alone`);
      spared.push(pid);
      continue;
    }
    if (killPid(pid)) {
      log(`[kill-port] Killed process ${pid} on port ${port}`);
      killed.push(pid);
    } else {
      spared.push(pid);
    }
  }
  return { killed, spared };
}
