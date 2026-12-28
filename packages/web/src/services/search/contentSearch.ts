/**
 * services/search/contentSearch —— **`search_content` 在渲染进程的唯一出口**
 * （plan 166 W0-5）。
 *
 * ## 为什么需要它
 *
 * W0-5 之前，「按内容找文件」这件事在渲染进程有**两份**实现，而且都不可用：
 *
 * - `skills/grep.ts` 自己遍历 `list_directory` + `read_text_file` 逐行匹配
 *   —— 能用，但**不带 `root`**（无越界防护）；
 * - `skills/code_search.ts` 的默认 transport 是**空桩**（`listFiles: async () => []`）
 *   —— 这个 skill 今天**恒返回「未找到可搜索的文件」**，是死的。
 *
 * ⇒ 现在匹配实现**只有 sidecar `commands/fs.ts#searchContent` 一份**；
 *   两个 skill 的默认 transport 都委托本模块（`code_search` 因此复活）。
 *   守卫：`services/skills/__tests__/single-content-matcher.test.ts`
 *   （剥注释后断言两个 skill 文件里**没有**本地逐行匹配循环）。
 *
 * ## 契约（sidecar `commands/fs.ts`）
 *
 * | 参数 | 说明 |
 * |---|---|
 * | `root` | **必填**（越界防护靠它；无 root 的旧形状不接） |
 * | `query` | 非空；默认按字面匹配 |
 * | `regex` | `true` ⇒ 当正则（过长 / 编译失败 ⇒ sidecar 抛 `INVALID_PATTERN` / `INVALID_REGEX`） |
 * | `caseSensitive` | 默认 `true` |
 * | `exclude` | 追加跳过的目录名（`.trash` 等内置跳过集永远跳） |
 * | `maxFiles` / `maxFileBytes` / `limit` / `timeoutMs` | 闸门 |
 * | `boostRated` | ⭐ W2-4：按用户评价加权排序（**默认关**，只改顺序不改命中集合） |
 *
 * 返回的 `path` 是**相对 root、`/` 分隔**。
 *
 * ⚠️ **返回值必须校验**（React #31 的教训，见 `services/space/spaceRoot.ts`）：
 * 拿到形状不对的东西就抛错，让调用方显示错误，而不是把 `undefined` 塞进 state。
 */

import { invoke } from '../tauri';

export interface ContentMatch {
  /** 相对 root 的路径（`/` 分隔）。 */
  path: string;
  /** 1-based 行号。 */
  line: number;
  /** 命中的那一行（sidecar 会把超长行截断到 500 字符 + `…`）。 */
  text: string;
}

export interface ContentSearchStats {
  scannedFiles: number;
  matchedFiles: number;
  truncated: boolean;
  truncatedBy: 'timeout' | 'limit' | 'files' | null;
  caseSensitive: boolean;
  regex: boolean;
}

export interface ContentSearchResult {
  matches: ContentMatch[];
  stats: ContentSearchStats;
}

export interface ContentSearchParams {
  root: string;
  query: string;
  regex?: boolean;
  caseSensitive?: boolean;
  exclude?: string[];
  maxFiles?: number;
  maxFileBytes?: number;
  limit?: number;
  timeoutMs?: number;
  /**
   * ⭐ plan 166 W2-4 —— 按用户评价给结果加权（成稿 / 有用 排前，无用 排后）。
   *
   * **默认关**：不传 ⇒ sidecar 的顺序与 W0-5 契约逐字一致（`grep` / `code_search`
   * 两个 skill 因此完全不受影响）。**只改顺序，不改命中集合。**
   */
  boostRated?: boolean;
}

function assertResult(raw: unknown): ContentSearchResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`search_content returned a non-object value (${typeof raw})`);
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.matches)) {
    throw new Error('search_content returned an invalid matches field');
  }
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  const truncatedBy = stats.truncatedBy;
  return {
    matches: r.matches as ContentMatch[],
    stats: {
      scannedFiles: Number(stats.scannedFiles ?? 0),
      matchedFiles: Number(stats.matchedFiles ?? 0),
      truncated: stats.truncated === true,
      truncatedBy:
        truncatedBy === 'timeout' || truncatedBy === 'limit' || truncatedBy === 'files'
          ? truncatedBy
          : null,
      caseSensitive: stats.caseSensitive !== false,
      regex: stats.regex === true,
    },
  };
}

/**
 * 按内容检索。
 *
 * ⚠️ 参数键**逐个显式写出**（不用 `{ ...params }`）：命令参数契约守卫
 * （`packages/clawdao/src/server/__tests__/command-arg-contract.test.ts`）
 * 靠**静态调用点**对账「前端传的键 == sidecar 读的键」；写成展开语法
 * 它就一个键都看不见 ⇒ 误报「sidecar 读了但前端没传」。
 */
export async function searchContent(params: ContentSearchParams): Promise<ContentSearchResult> {
  const raw = await invoke<unknown>('search_content', {
    root: params.root,
    query: params.query,
    regex: params.regex,
    caseSensitive: params.caseSensitive,
    exclude: params.exclude,
    maxFiles: params.maxFiles,
    maxFileBytes: params.maxFileBytes,
    limit: params.limit,
    timeoutMs: params.timeoutMs,
    boostRated: params.boostRated,
  });
  return assertResult(raw);
}
