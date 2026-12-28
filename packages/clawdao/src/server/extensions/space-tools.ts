/**
 * space-tools —— **空间工具面**（plan 166 W1-9 / D15）。
 *
 * ## 为什么必须与「空间段注入」成对落地
 *
 * plan §1.8 ③：模型今天**物理上能**碰到空间（沙箱默认 `mode: 'off'`，headless 下
 * `bash` / `write` / `edit` 直接放行），但那些手段**不合规也无保障**：
 * 提示词层面 `buildCwdRule` 明令「cwd 之外的所有写入必须拒绝」，而默认 cwd 可能是
 * `<空间根>/workspace`；删除是 `rmSync` 永久删除（绕过垃圾箱）；没有 root 越界防护。
 *
 * ⇒ **只注入位置 = 模型知道在哪，却只能「违规或拒绝」= 假能力**。
 * 这里给的是**合规 + 有边界 + 有语义**的手段（不是唯一手段）。
 *
 * ## 五个工具
 *
 * | 工具 | 干什么 | 底层 |
 * |---|---|---|
 * | `space_list` | 列目录 | `commands/fs.ts#listDirectory`（顶层 `.trash` 已隐藏） |
 * | `space_read` | 读文件（默认限量 64 KiB，如实回报截断） | `readTextFile` + `getMetadata` |
 * | `space_search` | 按**内容**检索 | `searchContent`（W0-5，扫描式） |
 * | `space_write` | 写文件（自动建父目录） | `writeTextFile` |
 * | `space_trash` | `delete`（进垃圾箱）/ `list` / `restore` | `deleteEntry` + `commands/trash.ts` |
 *
 * ## 四条硬约束
 *
 * 1. **root 恒为 `resolveSpaceRoot()`** —— 空间根真值只在 `commands/space.ts`
 *    （W0-8）。工具**不接受** root 参数，模型无法把工具指到别处。
 * 2. **一切过 `resolvePath` 边界** —— `../` / 绝对路径 / 指向空间外的软链都被拒
 *    （不是靠提示词自觉）。
 * 3. **删除永远是「进垃圾箱」** —— 且**拒绝删 `.trash` 里的东西**
 *    （那等于绕过垃圾箱做永久删除；用户要清垃圾箱请在 UI 里做）。
 * 4. ⭐ **成稿只读（W2-3）** —— `space_write` 拒绝覆盖成稿文件。成稿 = 用户在文件上
 *    标了「成稿」，或 frontmatter 写了 `status: final`（判定只有
 *    `commands/space-rating.ts#deriveSpaceMaturity` 一处）。
 *    ⚠️ 能力边界：判定读的是**索引**（`rating` / `frontmatter_status` 两列），
 *    索引没建过 ⇒ 判不出成稿（与「按内容检索」「标签」同一条边界）。
 *
 * ## 注册口径
 *
 * **无条件注册**（与 `plan` / `approval-gate` 同形态，不受 `CLAWDAO_PI_NATIVE_MCP` 影响）。
 * ⚠️ 还必须进 `tool-gating.ts` 的 always-on 集 —— 否则用户选了 tool-bearing 能力时
 * 这 5 个工具会被静默摘掉，而空间段仍在承诺它们 = 又回到「假能力」。
 *
 * @module server/extensions/space-tools
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import { deleteEntry, getMetadata, listDirectory, readTextFile, writeTextFile } from '../commands/fs';
import { searchContent } from '../commands/fs-content-search';
import { resolveSpaceRoot } from '../commands/space';
import { spaceFileRating } from '../commands/space-rating';
import { trashList, trashRestore, TRASH_DIR_NAME, TRASH_RETENTION_DAYS } from '../commands/trash';
import { SPACE_TOOL_NAMES } from '../prompt/space-section';

/** `space_read` 默认只读前 64 KiB —— 免得一个大文件把上下文灌爆（advisor 2026-12-05）。 */
const DEFAULT_READ_MAX_BYTES = 64 * 1024;
/** `space_read` 允许的上限（与 sidecar 文本上限一致：50 MB）。 */
const MAX_READ_MAX_BYTES = 50 * 1024 * 1024;
/** `space_list` 一次最多回多少条（超出如实回报截断）。 */
const MAX_LIST_ENTRIES = 200;
/** `space_search` 默认命中上限。 */
const DEFAULT_SEARCH_LIMIT = 50;

function toolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    details: { error: isError },
    isError,
  };
}

/** 空间根拿不到 ⇒ 统一的可读错误（不抛，让模型看得懂）。 */
function rootError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return toolResult(`无法确定空间根目录：${message}`, true);
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

/** 相对路径归一：空 ⇒ `.`；**绝对路径直接拒**（见 `absPathError`）。 */
function relPathOf(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '.';
  return s;
}

/**
 * ⭐ 绝对路径**显式拒绝**（不是静默剥掉前导 `/`）。
 *
 * 静默剥掉会把 `/etc/passwd` 变成空间内的 `etc/passwd` —— 不越界，但**指错文件且零提示**。
 * Windows 盘符（`C:\…`）同样拒。
 */
function absPathError(raw: unknown): unknown | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return null;
  if (s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)) {
    return toolResult(
      `空间内只用**相对路径**（相对空间根）。收到的是绝对路径 \`${s}\` —— 请改成相对空间根的路径。`,
      true,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ 工具 */

async function execSpaceList(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    return rootError(err);
  }
  const abs = absPathError(p.path);
  if (abs) return abs;
  const rel = relPathOf(p.path);
  try {
    const entries = listDirectory({ root, path: rel });
    if (entries.length === 0) return toolResult(`空间目录 \`${rel}\` 是空的。`);
    const shown = entries.slice(0, MAX_LIST_ENTRIES);
    const lines = shown.map(
      (e) => `${e.is_dir ? '📁' : '📄'} ${e.path}${e.is_dir ? '/' : `  (${e.size} 字节)`}`,
    );
    const tail =
      entries.length > shown.length
        ? `\n… 共 ${entries.length} 项，只列了前 ${shown.length} 项（用更具体的 path 缩小范围）。`
        : '';
    return toolResult(`空间目录 \`${rel}\`（${entries.length} 项）：\n${lines.join('\n')}${tail}`);
  } catch (err) {
    return toolResult(
      `列空间目录失败：${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}

async function execSpaceRead(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  const abs = absPathError(p.path);
  if (abs) return abs;
  const rel = relPathOf(p.path);
  if (rel === '.') return toolResult('space_read 需要参数 path（空间内的文件路径）。', true);
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    return rootError(err);
  }
  const maxBytes = clampInt(p.maxBytes, 1, MAX_READ_MAX_BYTES, DEFAULT_READ_MAX_BYTES);
  try {
    const text = readTextFile({ root, path: rel, maxBytes });
    const meta = getMetadata({ root, path: rel });
    const truncated = meta.size > maxBytes;
    const note = truncated
      ? `\n\n⚠️ 已截断：文件共 ${meta.size} 字节，只读了前 ${maxBytes} 字节（需要全文请调大 maxBytes 或分段读）。`
      : '';
    return toolResult(`\`${rel}\`（${meta.size} 字节）：\n\n${text}${note}`);
  } catch (err) {
    return toolResult(`读空间文件失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function execSpaceSearch(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  const query = typeof p.query === 'string' ? p.query.trim() : '';
  if (!query) return toolResult('space_search 需要参数 query（要搜的内容）。', true);
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    return rootError(err);
  }
  const limit = clampInt(p.limit, 1, 500, DEFAULT_SEARCH_LIMIT);
  try {
    const r = searchContent({
      root,
      query,
      regex: p.regex === true,
      caseSensitive: p.caseSensitive !== false,
      limit,
      // ⭐ plan 166 W2-4 —— 空间检索按用户评价加权：成稿 / 用户说有用的排前面，
      //   用户说没用的排后面。**只影响顺序，不影响命中集合**。
      boostRated: true,
    });
    if (r.matches.length === 0) {
      return toolResult(
        `在空间里没搜到「${query}」（扫描了 ${r.stats.scannedFiles} 个文件）。` +
          '注意这是扫描式检索：默认最多 1000 个文件 / 单文件 1 MiB / 5 秒，**不能据此断言空间里没有**。',
      );
    }
    const lines = r.matches.map((m) => `${m.path}:${m.line}: ${m.text}`);
    const tail = r.stats.truncated
      ? `\n… 结果被截断（${r.stats.truncatedBy}）。`
      : '';
    return toolResult(
      `在空间里搜「${query}」命中 ${r.matches.length} 处（扫描 ${r.stats.scannedFiles} 个文件）：\n${lines.join('\n')}${tail}`,
    );
  } catch (err) {
    return toolResult(`空间检索失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function execSpaceWrite(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  const abs = absPathError(p.path);
  if (abs) return abs;
  const rel = relPathOf(p.path);
  if (rel === '.') return toolResult('space_write 需要参数 path（空间内的文件路径）。', true);
  const content = typeof p.content === 'string' ? p.content : '';
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    return rootError(err);
  }
  try {
    // ⭐ v1.0.38 / plan 166 W2-3 —— **成稿冻结在工具层强制**（W2-7 明写「不靠提示词自觉」）。
    //   覆盖一个已存在的成稿文件 ⇒ 拒绝；写**新**文件不受影响。
    //   ⚠️ 能力边界：成稿判定读的是索引（`rating` / `frontmatter_status` 两列），
    //   索引没建过 ⇒ 这里判不出成稿（与「按内容检索」「标签」同一条边界）。
    const rating = spaceFileRating({ filePath: rel });
    if (rating.indexed && rating.maturity === 'final') {
      return toolResult(
        `\`${rel}\` 是**成稿**，space_write 拒绝覆盖它。\n` +
          '成稿是用户自己标的（文件上的「成稿」评价，或 frontmatter 写了 `status: final`）—— ' +
          '自动整理与模型都不许改它。\n' +
          '要改请用户在文件上取消「成稿」标记，或由用户自己编辑。',
        true,
      );
    }
    writeTextFile({ root, path: rel, content });
    return toolResult(`已写入空间文件 \`${rel}\`（${Buffer.byteLength(content, 'utf-8')} 字节）。`);
  } catch (err) {
    return toolResult(`写空间文件失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function execSpaceTrash(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  const action = typeof p.action === 'string' ? p.action : 'list';
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    return rootError(err);
  }

  if (action === 'list') {
    try {
      const list = trashList({ root });
      if (list.entries.length === 0) {
        return toolResult(`垃圾箱是空的（保留期 ${list.retention_days} 天）。`);
      }
      const lines = list.entries.map(
        (e) =>
          `${e.id}  ${e.is_dir ? '📁' : '📄'} ${e.original_path}  (${e.size} 字节${e.exists ? '' : '，实体已丢失'})`,
      );
      const purged = list.purged > 0 ? `\n（本次已清除 ${list.purged} 条超期条目）` : '';
      return toolResult(
        `垃圾箱（${list.count} 项，共 ${list.total_bytes} 字节，保留期 ${list.retention_days} 天）：\n${lines.join('\n')}${purged}`,
      );
    } catch (err) {
      return toolResult(`读垃圾箱失败：${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  if (action === 'delete') {
    const abs = absPathError(p.path);
    if (abs) return abs;
    const rel = relPathOf(p.path);
    if (rel === '.') return toolResult('space_trash(action=delete) 需要参数 path。', true);
    // ⭐ 拒绝删垃圾箱里的东西 —— 那等于绕过垃圾箱做永久删除。
    if (rel === TRASH_DIR_NAME || rel.startsWith(`${TRASH_DIR_NAME}/`)) {
      return toolResult(
        `拒绝：\`${rel}\` 在垃圾箱里，删除它等于永久删除。请用 action=restore 还原，或让用户在垃圾箱面板里手动清理。`,
        true,
      );
    }
    try {
      deleteEntry({ root, path: rel });
      return toolResult(
        `已把 \`${rel}\` 移入垃圾箱，${TRASH_RETENTION_DAYS} 天内可用 space_trash(action=restore, id=…) 还原；到期自动清除。`,
      );
    } catch (err) {
      return toolResult(`删除失败：${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  if (action === 'restore') {
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!id) return toolResult('space_trash(action=restore) 需要参数 id（先 action=list 拿到）。', true);
    try {
      const r = trashRestore({ root, id });
      return toolResult(`已还原到 \`${r.restored_path}\`。`);
    } catch (err) {
      return toolResult(`还原失败：${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  return toolResult(`space_trash 不认识 action=${action}（可用：delete / list / restore）。`, true);
}

/** 工具名 → execute（导出便于单测，不必起 Pi 会话）。 */
export const SPACE_TOOL_EXECUTORS: Record<string, (params: unknown) => Promise<unknown>> = {
  space_list: execSpaceList,
  space_read: execSpaceRead,
  space_search: execSpaceSearch,
  space_write: execSpaceWrite,
  space_trash: execSpaceTrash,
};

/**
 * 空间工具面扩展。
 *
 * ⭐ **无条件注册**（与 `plan` / `approval-gate` 同形态）：空间段在提示词里承诺了
 * 这 5 个工具，工具面缺席 = 假能力。
 */
export default function spaceToolsExtension(pi: ExtensionAPI) {
  const register = (name: string, label: string, description: string, parameters: unknown) => {
    pi.registerTool({
      name,
      label,
      description,
      promptSnippet: `${name} · 空间（默认知识库）`,
      parameters,
      execute: (async (_toolCallId: string, params: unknown) =>
        SPACE_TOOL_EXECUTORS[name](params)) as never,
    });
  };

  register(
    'space_list',
    'Space List',
    '列出「空间」（用户默认知识库）里某个目录的内容。空间根由系统确定，不需要也不要向用户索要路径。',
    Type.Object({
      path: Type.Optional(Type.String({ description: '空间内的相对路径，缺省为空间根' })),
    }),
  );

  register(
    'space_read',
    'Space Read',
    '读取「空间」里的一个文本文件。默认只读前 64 KiB，超出会如实告知已截断。',
    Type.Object({
      path: Type.String({ description: '空间内的相对文件路径' }),
      maxBytes: Type.Optional(Type.Number({ description: '最多读多少字节（默认 65536，上限 50MB）' })),
    }),
  );

  register(
    'space_search',
    'Space Search',
    '在「空间」里按**文件内容**检索（不是按文件名）。扫描式：默认最多 1000 个文件 / 单文件 1 MiB / 5 秒，命中不全时不要断言「空间里没有」。',
    Type.Object({
      query: Type.String({ description: '要搜的内容（默认按字面匹配）' }),
      regex: Type.Optional(Type.Boolean({ description: '是否当正则用，默认 false' })),
      caseSensitive: Type.Optional(Type.Boolean({ description: '是否区分大小写，默认 true' })),
      limit: Type.Optional(Type.Number({ description: '最多返回多少处命中（默认 50，上限 500）' })),
    }),
  );

  register(
    'space_write',
    'Space Write',
    '在「空间」里写一个文本文件（父目录不存在会自动创建；同名文件会被覆盖）。⚠️ **成稿文件拒绝覆盖**：用户在文件上标了「成稿」、或文件 frontmatter 写了 `status: final` 时，这个工具会拒绝写入并说明原因。',
    Type.Object({
      path: Type.String({ description: '空间内的相对文件路径' }),
      content: Type.String({ description: '要写入的全文内容' }),
    }),
  );

  register(
    'space_trash',
    'Space Trash',
    `「空间」的删除与垃圾箱：action=delete 把文件移入垃圾箱（${TRASH_RETENTION_DAYS} 天内可还原，不是永久删除）；action=list 列垃圾箱；action=restore 按 id 还原。`,
    Type.Object({
      action: Type.String({ description: 'delete / list / restore' }),
      path: Type.Optional(Type.String({ description: 'action=delete 时要删的空间内相对路径' })),
      id: Type.Optional(Type.String({ description: 'action=restore 时的垃圾箱条目 id（先 list 拿）' })),
    }),
  );

  // ⭐ 名单一致性自检：提示词段里承诺的工具必须**全都**注册了。
  for (const name of SPACE_TOOL_NAMES) {
    if (!(name in SPACE_TOOL_EXECUTORS)) {
      throw new Error(`space-tools: 空间段承诺了 ${name}，但没有实现（假能力）`);
    }
  }
}
