/**
 * `server/workspace-hygiene.ts` —— **运行结束时的产物卫生**（plan 168 W2 + W3）。
 *
 * ── 为什么需要它（用户 2026-12-07 的原话）──────────────────────────────
 *
 * 「不要产生垃圾：大量应用 Project 在执行之后，会出现 `.work` `raw` 等临时文件夹，
 *  在 outputs 也有很多临时输出内容……**中间的临时文件完全没有必要保留**，所以对于
 *  那些临时中间产物要**在运行结束的时候立即清理**，对于那些可复用的脚本可保留但要
 *  **标注可清理**」
 * 「主动归档产物：输出产物放在它自己的 outputs 文件夹里，**同时要输出到『空间』之下的
 *  `projects/{project_name}/` 里**，避免用户手动处理」
 *
 * ⭐ v1.0.39 / plan 184 D2（用户 2026-12-11 拍板）：**归档锚点搬出空间** ——
 * 空间根改成 `<clawdaoHome>/workspace`（只放知识）之后，归档副本改落
 * `<clawdaoHome>/.archive/projects/<项目名>/outputs/`（`getClawdaoArchiveRoot()`），
 * 否则每回合的产物副本会重新把「只放知识」的空间堆满。
 * ⚠️ 副作用（plan 173 §D 已登记）：项目本体在 `~/ClawDao/projects/<名>/` 时，
 * 源 `<项目>/outputs` 与归档目标**不再是同一个目录** ⇒ 归档会产生第二份副本。
 *
 * 真机实测（2026-12-07）：`outputs/.work`、`运营管理/.work`、`每日科技/<日期>/raw`（15 个）、
 * `outputs/开源日报/<日期>/raw`（10+）、`outputs/_scratch`(4.0M)、`scripts/_scratch/raw`、
 * `outputs/运营管理/outputs/tmp`；`outputs/` 顶层 38 项约 430MB。
 * 仓库里唯一既有约定是 `shell-guidance.ts` 的「临时脚本写 `scripts/_scratch/`」
 * —— **只规定写在哪，完全不管清理**。
 *
 * ## ⭐ 单一机制（coding-standards §10）
 *
 * 清理与归档**只有这一处实现**；两个触发点都调 `runWorkspaceHygiene()`：
 *
 * | 触发点 | since | root |
 * |---|---|---|
 * | 应用 Project 进程退出（`projectRunner.runProject` 的 `proc.exited`） | spawn 时刻 | `projectDir` |
 * | 会话回合结束（`pi-runtime.promptEmployee` 的 `finally`，派工回合天然覆盖） | `turn.startedAt` | `req.cwd` |
 *
 * ## ⭐ 顺序：先归档，后清理
 *
 * 反过来会把要归档的东西删掉。
 *
 * ## 安全边界（plan 168 D4 / D5 / D7）
 *
 * - **条目级**判定，不是「整目录删」：白名单目录里的**历史**文件一律保留
 *   （`每日科技/<date>/raw` 可能既有历史素材、本轮又被追加）。
 * - 「本轮新建」= `max(birthtimeMs, ctimeMs, mtimeMs) >= since`。
 *   ⚠️ 用 `ctime` 兜底是因为 **Linux 的 `birthtimeMs` 可能是 0**（plan 168 §7）。
 * - 只在 `root` **之内**扫，深度 ≤ {@link DEFAULT_MAX_DEPTH}；不扫整个空间。
 * - 软链一律不动；`.git` / `node_modules` / `.trash` / `.clawdao-uploads` / `sessions` 不进。
 * - **全程不抛**：卫生动作搞挂正事是本末倒置（plan 168 D14）。
 *
 * @module server/workspace-hygiene
 */

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative, resolve as resolvePath, sep } from 'node:path';

/**
 * **临时中间产物目录名白名单**（plan 168 D6）。
 *
 * 实测命中的全部名字。清理器与提示词（`shell-guidance.ts`）**共用这一份**，
 * 不许各写一份（否则模型按提示词写了、清理器却不认）。
 */
export const TEMP_DIR_NAMES = ['.work', 'raw', 'tmp', '.tmp', '_scratch'] as const;

/** 可复用脚本的扩展名 —— 这些**保留**，并写 {@link CLEANABLE_MARKER} 标注可清理。 */
export const SCRIPT_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.py',
  '.sh',
  '.bash',
] as const;

/** 「可清理」标记文件名（写在保留了脚本的临时目录里）。 */
export const CLEANABLE_MARKER = '.clawdao-cleanable';

/** 永不进入的目录名（程序态 / 依赖 / 垃圾箱 / 附件缓存 / 会话）。 */
export const SKIP_DIR_NAMES = [
  '.git',
  'node_modules',
  '.trash',
  '.clawdao-uploads',
  'sessions',
] as const;

/** 扫描深度上限（相对 `root`）。实测最深 `outputs/开源日报/<日期>/raw` = 4。 */
export const DEFAULT_MAX_DEPTH = 4;

/** 归档时项目名长度上限。 */
export const MAX_PROJECT_NAME_LEN = 64;

/** 产物目录名（与 `buildCwdRule` 的提示词约定一致）。 */
export const OUTPUTS_DIR_NAME = 'outputs';

/** 归档落在归档根下的哪个子目录。 */
export const ARCHIVE_PROJECTS_DIR = 'projects';

export interface HygieneOptions {
  /** 本轮 cwd / projectDir（绝对路径）。 */
  root: string;
  /** 本轮开始时刻（ms）。早于它的条目**一律不删**。 */
  since: number;
  /**
   * **归档根**（`getClawdaoArchiveRoot()` = `<clawdaoHome>/.archive`）。为空 ⇒ 只清理、不归档。
   *
   * ⭐ v1.0.39 / plan 184 D2：这里**不再**是空间根 —— 空间根改成
   * `<clawdaoHome>/workspace`（只放知识）之后，产物副本若继续写进空间，
   * 每回合都会把「只放知识」的空间重新堆满。
   */
  archiveRoot?: string;
  /** 归档用的项目名（缺省 `basename(root)`）。 */
  projectName?: string;
  /** 扫描深度上限（缺省 {@link DEFAULT_MAX_DEPTH}）。 */
  maxDepth?: number;
}

export interface HygieneResult {
  /** 实际删除的文件（相对 `root`）。 */
  cleanedFiles: string[];
  /** 回收的空目录（相对 `root`）。 */
  cleanedDirs: string[];
  /** 保留并标注的脚本（相对 `root`）。 */
  keptScripts: string[];
  /** 本次**实际复制**到归档目录的文件数。 */
  archivedFiles: number;
  /** 本次实际复制的字节数。 */
  archivedBytes: number;
  /** 归档被跳过的原因；成功归档时为 `null`。 */
  archiveSkipped:
    | null
    | 'no-archive-root'
    | 'no-outputs'
    | 'root-is-archive-root'
    | 'same-dir';
  /** 过程中吞掉的错误（**不外抛**）。 */
  errors: string[];
}

function emptyResult(): HygieneResult {
  return {
    cleanedFiles: [],
    cleanedDirs: [],
    keptScripts: [],
    archivedFiles: 0,
    archivedBytes: 0,
    archiveSkipped: null,
    errors: [],
  };
}

/** 目录名是否在临时白名单里。 */
export function isTempDirName(name: string): boolean {
  return (TEMP_DIR_NAMES as readonly string[]).includes(name);
}

/** 文件名是否按「可复用脚本」保留。 */
export function isScriptFile(name: string): boolean {
  return (SCRIPT_EXTENSIONS as readonly string[]).includes(extname(name).toLowerCase());
}

/**
 * 项目名净化（plan 168 D9）：去分隔符、去 `..`、去前导点、截断。
 * 中文名允许（现有 `短视频混剪智能体`）。
 */
export function sanitizeProjectName(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'unnamed';
  const cleaned = trimmed
    .replace(/[\\/:]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return 'unnamed';
  return cleaned.slice(0, MAX_PROJECT_NAME_LEN);
}

/**
 * ⭐ 跨平台口径（coding-standards §13）：`node:path.relative()` **按运行平台**产出分隔符
 * —— Windows 上是 `\`，macOS / Linux 上是 `/`。而 `.clawdao-cleanable` 标记会随空间 /
 * 仓库在三平台之间流转（含托管执行写回），若原样落盘，同一个字段就会出现
 * `scripts\_scratch\x.ts` 与 `scripts/_scratch/x.ts` 两种口径（2026-12-12 实测事故）。
 *
 * ⇒ 统一把相对路径归一成 **POSIX `/`** 再落盘 / 进 `HygieneResult`：
 * - Windows：`relative()` 产出 `\` ⇒ 换成 `/`（Windows 上两者指向同一路径，零风险）。
 * - POSIX：`relative()` 本来就产出 `/` ⇒ 原样返回，**不误伤文件名里合法的 `\`**。
 *
 * 相对路径里不含盘符（`C:` 只在绝对路径里），所以替换不会有 `C:\` 被拆坏的问题。
 */
export function toPortableRelative(rel: string, platformSep: string = sep): string {
  return platformSep === '\\' ? forcePosixSeparators(rel) : rel;
}

/**
 * 无条件把相对路径里的 `\` 归一成 `/` —— **读存量 / 上游跨平台数据**时用
 * （此时不能依赖本机 `sep`：macOS 读一份 Windows 写下的相对路径也要能对齐）。
 */
export function forcePosixSeparators(rel: string): string {
  return rel.replace(/\\/g, '/');
}

/** `relative()` 的跨平台封装：统一产出 POSIX 分隔符的相对路径。 */
function portableRelative(root: string, full: string): string {
  return toPortableRelative(relative(root, full));
}

/** 条目是否在 `since` 之后被碰过（birthtime 在 Linux 可能为 0 ⇒ 用 ctime 兜底）。 */
function touchedSince(st: { birthtimeMs: number; ctimeMs: number; mtimeMs: number }, since: number): boolean {
  const latest = Math.max(st.birthtimeMs || 0, st.ctimeMs || 0, st.mtimeMs || 0);
  return latest >= since;
}

/** 两个路径是否指向同一个真实目录（任一不存在 / 解析失败 ⇒ false）。 */
function sameRealPath(a: string, b: string): boolean {
  try {
    if (!existsSync(a) || !existsSync(b)) return false;
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 增量复制一棵产物树（跳过临时目录 —— 中间产物不是产物）。
 *
 * 跳过条件：目标存在且 `size` 相同且 `mtime >= 源 mtime`（plan 168 D11）。
 */
function copyOutputsTree(src: string, dest: string, result: HygieneResult): void {
  let entries: string[];
  try {
    entries = readdirSync(src);
  } catch (err) {
    result.errors.push(`readdir 失败 ${src}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  for (const name of entries) {
    // D12：白名单临时目录不归档。
    if (isTempDirName(name)) continue;
    const from = join(src, name);
    const to = join(dest, name);
    let st;
    try {
      st = lstatSync(from);
    } catch {
      continue;
    }
    // 软链不复制（避免把空间外的目标复制进来 / 制造悬空链）。
    if (st.isSymbolicLink()) continue;

    if (st.isDirectory()) {
      try {
        mkdirSync(to, { recursive: true });
      } catch (err) {
        result.errors.push(`mkdir 失败 ${to}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      copyOutputsTree(from, to, result);
      continue;
    }
    if (!st.isFile()) continue;

    try {
      if (existsSync(to)) {
        const dst = statSync(to);
        if (dst.size === st.size && dst.mtimeMs >= st.mtimeMs) continue; // 增量跳过
      }
      mkdirSync(dest, { recursive: true });
      copyFileSync(from, to);
      result.archivedFiles += 1;
      result.archivedBytes += st.size;
    } catch (err) {
      result.errors.push(`复制失败 ${from}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** 归档 `<root>/outputs/` → `<archiveRoot>/projects/<projectName>/outputs/`。 */
function archiveOutputs(
  root: string,
  archiveRoot: string | undefined,
  projectName: string | undefined,
  result: HygieneResult,
): void {
  const space = (archiveRoot ?? '').trim();
  if (!space) {
    result.archiveSkipped = 'no-archive-root';
    return;
  }
  const srcOutputs = join(root, OUTPUTS_DIR_NAME);
  if (!isDirectory(srcOutputs)) {
    result.archiveSkipped = 'no-outputs';
    return;
  }
  // D10②：root 就是归档根 ⇒ 归档会把整棵归档树灌进 projects/<归档根名>/outputs/。
  if (sameRealPath(root, space)) {
    result.archiveSkipped = 'root-is-archive-root';
    return;
  }
  const destOutputs = join(
    space,
    ARCHIVE_PROJECTS_DIR,
    sanitizeProjectName(projectName ?? basename(root)),
    OUTPUTS_DIR_NAME,
  );
  // D10①：默认布局下项目本体就在 `<空间根>/projects/<name>/` ⇒ 源与目标是同一个目录。
  if (sameRealPath(srcOutputs, destOutputs)) {
    result.archiveSkipped = 'same-dir';
    return;
  }
  try {
    mkdirSync(destOutputs, { recursive: true });
  } catch (err) {
    result.errors.push(`归档目录创建失败 ${destOutputs}: ${err instanceof Error ? err.message : String(err)}`);
    result.archiveSkipped = 'no-outputs';
    return;
  }
  copyOutputsTree(srcOutputs, destOutputs, result);
}

/**
 * 处理一个临时目录：**条目级**清理（plan 168 D4 / D5 / D8）。
 *
 * - 脚本扩展名 ⇒ 保留（记入 `keptScripts`）
 * - 本轮新建的非脚本文件 ⇒ 删
 * - 历史文件 ⇒ **一律保留**
 * - 软链 ⇒ 不动
 * - 处理完变空的目录 ⇒ 回收
 */
function processTempDir(dir: string, root: string, since: number, result: HygieneResult): void {
  const keptHere: string[] = [];

  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch (err) {
      result.errors.push(`readdir 失败 ${current}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    for (const name of entries) {
      // 标记文件本身永不删（否则每次运行都要重写一遍）。
      if (name === CLEANABLE_MARKER) continue;
      const full = join(current, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;

      if (st.isDirectory()) {
        walk(full);
        try {
          if (readdirSync(full).length === 0) {
            rmdirSync(full);
            result.cleanedDirs.push(portableRelative(root, full));
          }
        } catch {
          /* 目录非空 / 被并发占用 ⇒ 留着 */
        }
        continue;
      }
      if (!st.isFile()) continue;

      const rel = portableRelative(root, full);
      if (isScriptFile(name)) {
        keptHere.push(rel);
        continue;
      }
      if (!touchedSince(st, since)) continue; // 历史文件：不动
      try {
        unlinkSync(full);
        result.cleanedFiles.push(rel);
      } catch (err) {
        result.errors.push(`删除失败 ${full}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  walk(dir);

  if (keptHere.length > 0) {
    result.keptScripts.push(...keptHere);
    try {
      writeFileSync(
        join(dir, CLEANABLE_MARKER),
        `${JSON.stringify(
          {
            note: '本目录是运行中间产物目录。下列脚本被保留（可复用），其余中间文件在运行结束时已清理；确认无用后可整个删除本目录。',
            keptScripts: keptHere,
            cleanedAt: new Date().toISOString(),
          },
          null,
          2,
        )}\n`,
        'utf-8',
      );
    } catch (err) {
      result.errors.push(`写标记失败 ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 整个临时目录空了 ⇒ 连目录一起回收（不留空壳）。
  try {
    if (readdirSync(dir).length === 0) {
      rmdirSync(dir);
      result.cleanedDirs.push(portableRelative(root, dir));
    }
  } catch {
    /* 非空 / 被占用 ⇒ 留着 */
  }
}

/** 在 `root` 之内找临时目录（深度受限），逐个处理。 */
function cleanTempDirs(root: string, since: number, maxDepth: number, result: HygieneResult): void {
  const walk = (dir: string, depth: number): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (err) {
      result.errors.push(`readdir 失败 ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    for (const name of entries) {
      if ((SKIP_DIR_NAMES as readonly string[]).includes(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;

      if (isTempDirName(name)) {
        processTempDir(full, root, since, result);
        continue;
      }
      // 子目录深度 = depth + 1；还要能扫到它的孩子 ⇒ 需要 depth + 1 < maxDepth。
      if (depth + 1 < maxDepth) walk(full, depth + 1);
    }
  };

  walk(root, 0);
}

/**
 * 运行结束时的产物卫生：**先归档、后清理**。
 *
 * ⚠️ **绝不抛错**（plan 168 D14）：所有失败进 `result.errors`。
 */
export function runWorkspaceHygiene(opts: HygieneOptions): HygieneResult {
  const result = emptyResult();

  const root = resolvePath((opts.root ?? '').trim() || '.');
  const since = Number.isFinite(opts.since) ? opts.since : 0;
  const maxDepth =
    typeof opts.maxDepth === 'number' && opts.maxDepth > 0 ? opts.maxDepth : DEFAULT_MAX_DEPTH;

  if (!existsSync(root)) {
    result.errors.push(`root 不存在：${root}`);
    return result;
  }
  if (!isDirectory(root)) {
    result.errors.push(`root 不是目录：${root}`);
    return result;
  }

  try {
    archiveOutputs(root, opts.archiveRoot, opts.projectName, result);
  } catch (err) {
    result.errors.push(`归档失败：${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    cleanTempDirs(root, since, maxDepth, result);
  } catch (err) {
    result.errors.push(`清理失败：${err instanceof Error ? err.message : String(err)}`);
  }

  return result;
}

/** 一行日志摘要（两个触发点共用，避免各写一份格式）。 */
export function formatHygieneSummary(root: string, r: HygieneResult): string {
  const parts = [
    `root=${root}`,
    `归档=${r.archiveSkipped ?? `${r.archivedFiles} 文件/${r.archivedBytes} 字节`}`,
    `清理=${r.cleanedFiles.length} 文件/${r.cleanedDirs.length} 目录`,
    `保留脚本=${r.keptScripts.length}`,
  ];
  if (r.errors.length > 0) parts.push(`错误=${r.errors.length}`);
  return parts.join(' ');
}
