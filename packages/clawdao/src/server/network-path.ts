/**
 * `network-path.ts` — v1.0.39 / plan 190 ⑤：
 * **网络路径识别 + 当场提示**（让「选错工作目录」当场可见，而不是跑了 80 分钟才发现）。
 *
 * ## ⭐⭐⭐ 真机取证（这次 plan 的起因）
 *
 * 用户派工落在 `Z:/Documents/projects/Hub/clawdao`，而真正要改的代码在
 * `C:/Projects/clawdao` ⇒ **两个独立克隆** ⇒ 派工跑在了一个**没人要的副本**上。
 *
 * 更要命的是 `Z:` 是 Parallels 的**共享文件夹**（`net use` 实测：
 * `Y: → \\Mac\ClawDao`、`Z: → \\Mac\Home`）⇒ 网络盘 ⇒ 慢得离谱：
 *
 * | 操作 | 本地盘 | 网络盘 | 倍数 |
 * |---|---|---|---|
 * | `git status` | < 1s | **60~63s** | ~60× |
 * | 全仓搜索 | `git grep` 1.7s | `grep -rn` **300s**（撞超时被砍） | ~178× |
 *
 * ⇒ 一单本该 30 秒的活，在网络盘上跑了 **15 分钟以上**。
 *
 * ## ⭐ 本模块的职责（两件，不多不少）
 *
 * 1. **识别**：这个 cwd 是不是网络路径（UNC / Windows 映射盘）；
 * 2. **提示**：是的话，当场把「慢在哪 + 该怎么改」告诉模型与用户。
 *
 * ⚠️ **只提示、不阻断** —— 用户选什么是用户的事；我们要做的是**当场说清楚**。
 *
 * ## 判定口径（⚠️ 别把它说成「绝对慢」）
 *
 * - UNC 路径（`\\host\share`）⇒ **一定是**网络路径；
 * - Windows 映射盘（`Z:`）⇒ 用 `net use` 探（**有缓存**，不每次都 spawn）；
 * - POSIX 路径 ⇒ 本模块**判不了**（`/Volumes/...` 可能是 SMB 挂载）⇒ 一律
 *   当作「本地」⇒ **宁可漏报也不误报**（误报会让模型在该跑全量测试时不跑）。
 *
 * @module server/network-path
 */

import { execFileSync } from 'node:child_process';

/** 探测「某个盘符是不是映射的网络盘」（注入 ⇒ 可单测）。 */
export type MappedDriveProbe = (driveLetter: string) => boolean;

/** UNC 前缀（`\\host\share` 或 `//host/share`）。 */
const UNC_PREFIX = /^[/\\]{2}/;

/** Windows 盘符路径（`Z:\...` / `z:/...`）。 */
const WINDOWS_DRIVE = /^([A-Za-z]):[/\\]/;

/** 探测结果的缓存时长（毫秒）—— `net use` 一次约 20ms，不值得每次调用都 spawn。 */
const PROBE_TTL_MS = 60_000;

/** 缓存：盘符 → 探测结果。 */
const driveCache = new Map<string, { at: number; isNetwork: boolean }>();

/**
 * ⭐ 解析 `net use` 的输出 ⇒ **网络映射盘**的盘符集合（纯函数 ⇒ 可单测）。
 *
 * ## ⚠️ 真实输出长这样（Status 列**可能是空的**）
 *
 * ```
 * Status       Local     Remote                    Network
 *
 * -------------------------------------------------------------------------------
 *              Y:        \\Mac\ClawDao             Parallels Shared Folders
 *              Z:        \\Mac\Home                Parallels Shared Folders
 * ```
 *
 * ⚠️⚠️ **第一版栽在这**：只认 `OK` 开头 ⇒ 本机的 Parallels 共享盘（Status **为空**）
 *   一个都没认出来 ⇒ 探测器恒返回 false ⇒ 提示永远不出现（**静默失效**）。
 *
 * ⇒ 现在**不依赖 Status 列**（它可能是空 / `OK` / `Disconnected`），
 *   只认「**盘符 + UNC 远端**」这一对。
 *
 * @param raw `net use` 的原始输出
 */
export function parseWindowsNetUseOutput(raw: string): Set<string> {
  const out = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    // Status 列（可能为空） → 盘符 → UNC 远端。
    const m = /^\s*(?:[A-Za-z]+\s+)?([A-Za-z]:)\s+(\\\\[^\s]+)/.exec(line);
    if (m) out.add(m[1]!.toUpperCase());
  }
  return out;
}

/**
 * ⭐ 盘符**是不是**网络映射盘（拿 `net use` 的原始输出判定 ⇒ 可单测）。
 *
 * ⚠️ 口径（第一版栽在这）：
 *   - 解析结果里的盘符**带冒号**（`Y:`，与 `net use` 输出同形）⇒ 查询也要带冒号；
 *   - **不许依赖 Status 列**（真机上它是**空的**）。
 */
export function isMappedNetworkDrive(driveLetter: string, netUseOutput: string): boolean {
  if (!driveLetter) return false;
  return parseWindowsNetUseOutput(netUseOutput).has(`${driveLetter.toUpperCase()}:`);
}

/**
 * ⭐ Windows 实探：`net use` 列出映射盘。
 *
 * ⚠️ 只认「Remote 以 `\\` 开头」的映射（那才是网络盘；本地固定盘不会出现在这里）。
 */
function probeWindowsMappedDrives(): Set<string> {
  if (process.platform !== 'win32') return new Set<string>();
  let raw = '';
  try {
    raw = execFileSync('net', ['use'], { encoding: 'utf-8', timeout: 5_000, windowsHide: true });
  } catch {
    return new Set<string>(); // 探不到 ⇒ 当作「没有网络盘」（宁可漏报不误报）。
  }
  return parseWindowsNetUseOutput(raw);
}

/** 默认探测器（带缓存；非 Windows 直接返回 false）。 */
const defaultProbe: MappedDriveProbe = (driveLetter: string) => {
  if (process.platform !== 'win32') return false;
  const key = driveLetter.toUpperCase();
  const cached = driveCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < PROBE_TTL_MS) return cached.isNetwork;
  // ⚠️⚠️ **口径必须一致**：解析结果里的盘符带冒号（`Y:`，与 `net use` 输出同形）
  //   ⇒ 这里也要带冒号去查。
  //   （第一版栽在这：查的是 `Y`、存的是 `Y:` ⇒ 永远查不到 ⇒ 探测器恒 false
  //     ⇒ 提示**静默失效**。）
  const isNetwork = probeWindowsMappedDrives().has(`${key}:`);
  driveCache.set(key, { at: now, isNetwork });
  return isNetwork;
};

/** 测试 seam：清空探测缓存。 */
export function __resetNetworkPathCache(): void {
  driveCache.clear();
}

/**
 * ⭐⭐⭐ 这个路径**是不是网络路径**（唯一判据）。
 *
 * @param p 待判路径（可空）
 * @param probe 注入的盘符探测器（测试用；默认走 `net use`）
 */
export function isNetworkPath(p: string | undefined | null, probe: MappedDriveProbe = defaultProbe): boolean {
  if (!p) return false;
  const trimmed = p.trim();
  if (!trimmed) return false;
  // ① UNC ⇒ 一定是网络路径。
  if (UNC_PREFIX.test(trimmed)) return true;
  // ② Windows 映射盘 ⇒ 探一下。
  const drive = WINDOWS_DRIVE.exec(trimmed);
  if (drive) {
    try {
      return probe(drive[1]!.slice(0, 1)) === true;
    } catch {
      return false; // 探失败 ⇒ 不误报。
    }
  }
  // ③ POSIX ⇒ 判不了 ⇒ 不误报。
  return false;
}

/**
 * ⭐⭐⭐ 派工回话里的说明 = **冲突说明 + 网络盘提醒**（唯一拼装点）。
 *
 * ⚠️ 为什么抽成纯函数（而不是在工具里拼字符串）：
 *   这段话是**行为**（CEO 拿它做决策）⇒ 抽出来才能**行为级断言**，
 *   不必靠「源码里有没有这句话」的文本守卫。
 */
export function composeDispatchNote(
  baseNote: string | undefined | null,
  cwd: string | undefined | null,
  probe: MappedDriveProbe = defaultProbe,
): string {
  return [baseNote, networkPathDispatchNote(cwd, probe)]
    .filter((s) => !!s && s.trim().length > 0)
    .join(' ')
    .trim();
}

/**
 * ⭐ 网络路径的**人话提示**（唯一真值 ⇒ 提示词与派工回话共用这一份，不会漂移）。
 *
 * ⚠️ 必须同时说清三件事：**在哪慢 / 慢多少 / 该怎么改** ——
 *   只说「你在网络盘上」模型不知道该做什么。
 *
 * ⚠️ **不是网络路径 ⇒ 返回空串**（判定在函数内部 ⇒ 调用方不会忘判）。
 */
export function networkPathNotice(
  p: string | undefined | null,
  probe: MappedDriveProbe = defaultProbe,
): string {
  if (!p || !isNetworkPath(p, probe)) return '';
  return (
    `【当前目录在网络盘上】工作目录「${p}」是**网络映射盘**（如 Parallels 共享文件夹 / SMB 挂载），` +
    `不是本地盘。实测差距：\`git status\` 本地 <1s、网络盘 60~63s；` +
    `全仓搜索 \`git grep\` 1.7s，而 \`grep -rn\` 会撞 300s 超时被砍。\n` +
    `请改用下面的做法，别在网络盘上跑全量：\n` +
    `- 全仓搜索用 \`git grep -n "<pattern>"\`（**不要**用 \`grep -rn\`）；\n` +
    `- 列文件用 \`git ls-files\`（**不要**递归 \`dir\` / \`ls -R\`）；\n` +
    `- 测试**只跑受影响的那几个文件**（**不要**跑全量测试套件）；\n` +
    `- 提交前用 \`git status --porcelain\` 看**真实改动**（网络盘上 mode 位差异很多，` +
    `别把假差异当成要提交的内容）。`
  );
}

/**
 * ⭐⭐ 派工回话里的**短提示**（网络盘 ⇒ 一句提醒 + 指路）。
 *
 * ⚠️ 与 `networkPathNotice` 的关系：长版进 **system prompt**（教模型怎么做），
 *   短版进**派工回话**（当场告诉 CEO「这一单落在网络盘上」）。
 */
export function networkPathDispatchNote(
  p: string | undefined | null,
  probe: MappedDriveProbe = defaultProbe,
): string {
  if (!p || !isNetworkPath(p, probe)) return '';
  return (
    `⚠️ 这一单的工作目录「${p}」在**网络盘**上 ⇒ 命令会慢几十倍` +
    `（\`git status\` 本地 <1s、网络盘 60~63s）。` +
    `请让员工用 \`git grep\` / \`git ls-files\` 代替 \`grep -rn\`，只跑受影响的测试。`
  );
}
