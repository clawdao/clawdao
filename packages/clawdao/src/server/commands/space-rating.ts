/**
 * `space_file_rate` / `space_ratings` —— **用户对空间文件的评价** + **成稿判定**
 * （plan 166 W2-3 / W2-4）。
 *
 * ## 为什么评价必须由用户给
 *
 * plan §2.2 的原话：「成稿是**用户给的评价**，不是模型猜的 ⇒ 模型不主动重写用户内容」。
 * 所以这里**只有两个信号**，都来自用户本人：
 *
 * 1. `rating` —— 用户在 UI 上点的「有用 / 无用 / 成稿」（本模块的 `spaceFileRate` 是**唯一写点**）；
 * 2. `frontmatter_status` —— 用户**自己写在文件里**的 `status: final`（索引扫描时抓，migration 176）。
 *
 * plan §2.2 里另外几条「规则推断」**没有实现**（理由逐条写在 migration 176 的表头里：
 * 「被导出/发布过」无数据源；「≥30 天未变」是陈旧不是成稿；「被 ≥N 个文件链接」是热度不是成稿）。
 *
 * ## ⭐ `maturity` 是派生值，**不落库**
 *
 * `kb_file_index.maturity` 这一列是 plan 草案留下的，但 `kb_file_index` 是**增量**更新的
 * （`(size, mtime_ms)` 没变 ⇒ 连读都不读）—— 把派生值存进增量表，存量行永远补不上。
 * ⇒ `deriveSpaceMaturity()` 是**唯一**的判定实现，所有读点都现算；
 *   守卫 `__tests__/space-rating.test.ts` 钉住「没有任何代码写 `maturity` 列」。
 *
 * ## 契约
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_rate_file` | `{ filePath, rating }`（`rating` 传 `null` = 清除评价） | `SpaceFileRating` |
 * | `space_file_rating` | `{ filePath }` | `SpaceFileRating`（没进索引 ⇒ `indexed: false`） |
 *
 * ⚠️ 为什么评价**不并进** `space_file_meta`：`space-links.ts` 是评价读取的天然位置，
 * 但它已经提供了 `toRelativeSpacePath`（入参归一的唯一实现），而本模块要复用它
 * ⇒ 反过来让 `space-links` 依赖本模块就成环。**宁可多一条命令，不制造循环依赖**。
 *
 * `filePath` 走 `space-links.ts#toRelativeSpacePath`（**同一份**入参归一与越界防护，
 * 不写第二份）。`space_rate_file` 对还没进索引的文件**抛错**（如实说「先跑一次索引扫描」，
 * 不凭空造一行没有内容的索引记录）。
 *
 * @module server/commands/space-rating
 */

import { realpathSync } from 'fs';

import { getMainDb } from '../db';
import { resolveSpaceRoot } from './space';
import { toRelativeSpacePath } from './space-links';
import { setContentBoostProvider } from './fs-content-search';

/** 用户能给的三个评价（plan §2.2「文件级三态评价」）。 */
export const SPACE_RATINGS = ['useful', 'useless', 'final'] as const;
export type SpaceRating = (typeof SPACE_RATINGS)[number];

/** 派生状态。`final` = 成稿（自动整理永不触碰）；`reviewed` = 用户说过有用；其余草稿。 */
export type SpaceMaturity = 'draft' | 'reviewed' | 'final';

export interface SpaceFileRating {
  /** 相对空间根、`/` 分隔。 */
  filePath: string;
  /** 用户评价；没评过 ⇒ `null`。 */
  rating: SpaceRating | null;
  /** **派生**的成熟度（不落库）。 */
  maturity: SpaceMaturity;
  /** frontmatter 的 `status`（小写归一）；没有 ⇒ `null`。 */
  frontmatterStatus: string | null;
  /** 该文件是否在索引里（`space_rate_file` 成功时恒为 `true`）。 */
  indexed: boolean;
}

interface RatingRow {
  file_path: string;
  rating: string | null;
  frontmatter_status: string | null;
}

/**
 * **成稿判定的唯一实现**（纯函数）。
 *
 * - `rating === 'final'` ⇒ 成稿（用户手动标的）
 * - `frontmatter_status === 'final'` ⇒ 成稿（用户自己写在文件里的）
 * - `rating === 'useful'` ⇒ `reviewed`（用户看过并认可，但没定稿）
 * - 其余（含 `useless` / 没评过）⇒ `draft`
 *
 * ⚠️ `useless` **不是**成稿也不是 reviewed —— 它是「用户说这玩意儿没用」，
 * 用途是 L1 垃圾箱建议的强信号（plan §2.2 用途②），不是冻结。
 */
export function deriveSpaceMaturity(
  rating: string | null | undefined,
  frontmatterStatus: string | null | undefined,
): SpaceMaturity {
  if (rating === 'final') return 'final';
  if ((frontmatterStatus ?? '').trim().toLowerCase() === 'final') return 'final';
  if (rating === 'useful') return 'reviewed';
  return 'draft';
}

function toRating(raw: string | null): SpaceRating | null {
  return raw !== null && (SPACE_RATINGS as readonly string[]).includes(raw)
    ? (raw as SpaceRating)
    : null;
}

function toFileRating(row: RatingRow): SpaceFileRating {
  return {
    filePath: row.file_path,
    rating: toRating(row.rating),
    maturity: deriveSpaceMaturity(row.rating, row.frontmatter_status),
    frontmatterStatus: row.frontmatter_status ?? null,
    indexed: true,
  };
}

function readOne(root: string, filePath: string): SpaceFileRating | null {
  const row = getMainDb()
    .prepare(
      `SELECT file_path, rating, frontmatter_status
         FROM kb_file_index
        WHERE root_path = ? AND file_path = ?`,
    )
    .get(root, filePath) as RatingRow | undefined;
  return row ? toFileRating(row) : null;
}

/**
 * `space_file_rating` —— 读单个文件的评价与**派生**成熟度。
 *
 * 没进索引 ⇒ 如实返回 `indexed: false`（其余字段为空），**不抛** ——
 * 面板要在「刚新建、监听还没追上」时正常显示，而不是报错。
 */
export function spaceFileRating(args: Record<string, unknown>): SpaceFileRating {
  const root = resolveSpaceRoot();
  const filePath = toRelativeSpacePath(root, args.filePath);
  return (
    readOne(root, filePath) ?? {
      filePath,
      rating: null,
      maturity: 'draft',
      frontmatterStatus: null,
      indexed: false,
    }
  );
}

/**
 * `space_rate_file` —— 写用户评价（**`rating` 列的唯一写点**）。
 *
 * @param args `{ filePath, rating }`；`rating` 传 `null` = 清除评价。
 * @throws 文件越界 / 还没进索引 / `rating` 取值非法。
 */
export function spaceRateFile(args: Record<string, unknown>): SpaceFileRating {
  const root = resolveSpaceRoot();
  const filePath = toRelativeSpacePath(root, args.filePath);

  const raw = args.rating;
  let rating: SpaceRating | null;
  if (raw === null) {
    rating = null;
  } else if (typeof raw === 'string' && (SPACE_RATINGS as readonly string[]).includes(raw)) {
    rating = raw as SpaceRating;
  } else {
    throw new Error(
      `space_rate_file: rating 必须是 ${SPACE_RATINGS.join(' / ')} 之一或 null，收到 ${JSON.stringify(raw)}`,
    );
  }

  // ⭐ 只 UPDATE `rating` 一列 —— 绝不碰 maturity（派生）、也绝不碰索引内容列。
  const result = getMainDb()
    .prepare('UPDATE kb_file_index SET rating = ? WHERE root_path = ? AND file_path = ?')
    .run(rating, root, filePath);

  if (Number((result as { changes?: number }).changes ?? 0) === 0) {
    throw new Error(
      `space_rate_file: 「${filePath}」还没进索引（先跑一次 space_index_scan，或等监听追上）`,
    );
  }

  const row = readOne(root, filePath);
  if (!row) {
    // 刚 UPDATE 成功却读不到 ⇒ 只可能是并发删行；如实抛，不编一个空评价。
    throw new Error(`space_rate_file: 写入后读不到「${filePath}」（可能被并发删除）`);
  }
  return row;
}

/* ───────────── 检索排序加权（plan §2.2「评价用途①」）───────────── */

/**
 * 权重：成稿 2 > 用户说有用 1 > 没评过 0 > **用户说没用 −1**。
 *
 * ⭐ `useless` 是**降权**而不是「不参与」—— 用户明确说这玩意儿没用，
 * 检索时把它往后排是评价信号本来的用途（plan §2.2 用途①）。
 */
function ratingWeight(rating: string | null, frontmatterStatus: string | null): number {
  const maturity = deriveSpaceMaturity(rating, frontmatterStatus);
  if (maturity === 'final') return 2;
  if (maturity === 'reviewed') return 1;
  if (rating === 'useless') return -1;
  return 0;
}

/**
 * 这个 root 是不是空间根？
 *
 * ⚠️ 必须比 —— 否则「当前应用」scope 里一个同名相对路径会被空间里的评价错误加权。
 * 与 `space-index.ts#ftsCandidatePaths` 同一处教训：调用方传的可能是 realpath 之后的根。
 */
function isSpaceRoot(rootPath: string): boolean {
  const spaceRoot = resolveSpaceRoot();
  if (rootPath === spaceRoot) return true;
  try {
    return realpathSync(rootPath) === realpathSync(spaceRoot);
  } catch {
    return false;
  }
}

// ⭐ 注册为 `search_content` 的评价加权来源（fs-content-search 不 import 本模块 ⇒ 无循环依赖）。
//   权重表按**相对路径**给 —— 与 `search_content` 命中里的 `path` 同一口径。
setContentBoostProvider((rootPath) => {
  const weights = new Map<string, number>();
  if (!isSpaceRoot(rootPath)) return weights;
  const rows = getMainDb()
    .prepare(
      `SELECT file_path, rating, frontmatter_status
         FROM kb_file_index
        WHERE root_path = ?`,
    )
    .all(resolveSpaceRoot()) as RatingRow[];
  for (const row of rows) {
    const w = ratingWeight(row.rating, row.frontmatter_status);
    if (w !== 0) weights.set(row.file_path, w);
  }
  return weights;
});
