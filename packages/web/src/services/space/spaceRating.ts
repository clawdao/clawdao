/**
 * services/space/spaceRating —— **空间文件评价 / 成稿在渲染进程的唯一出口**
 * （plan 166 W2-3 / W2-4）。
 *
 * ## 契约（sidecar `commands/space-rating.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_file_rating` | `{ filePath }` | `{ filePath, rating, maturity, frontmatterStatus, indexed }` |
 * | `space_rate_file` | `{ filePath, rating }`（`null` = 清除） | 同上（`indexed` 恒 `true`） |
 *
 * ## ⚠️ 两条纪律
 *
 * 1. **返回值必须校验**（React #31 的教训，见 `services/space/spaceRoot.ts`）：
 *    形状不对就抛错，让调用方显示错误，而不是把 `undefined` 塞进 state。
 * 2. **成稿是用户给的评价，不是模型猜的**（plan §2.2）—— 这里的写入只由用户点击触发，
 *    没有任何自动路径会调 `rateFile`。
 *
 * ## `maturity` 是派生值
 *
 * sidecar 的 `deriveSpaceMaturity(rating, frontmatterStatus)` 是**唯一**判定实现
 * （`kb_file_index.maturity` 那一列永远不写，见 migration 176 表头）。
 * 前端**不许**自己再判一次「是不是成稿」—— 只把 sidecar 给的 `maturity` 显示出来。
 */

import { invoke } from '../tauri';

/** 用户能给的三个评价。 */
export type SpaceRating = 'useful' | 'useless' | 'final';

/** 派生成熟度（由 sidecar 算，前端不重算）。 */
export type SpaceMaturity = 'draft' | 'reviewed' | 'final';

export interface SpaceFileRating {
  /** 相对空间根、`/` 分隔。 */
  filePath: string;
  rating: SpaceRating | null;
  maturity: SpaceMaturity;
  frontmatterStatus: string | null;
  /** 该文件是否在索引里（没进索引 ⇒ 评价无处可存）。 */
  indexed: boolean;
}

const RATINGS: readonly string[] = ['useful', 'useless', 'final'];
const MATURITIES: readonly string[] = ['draft', 'reviewed', 'final'];

function parse(raw: unknown, what: string): SpaceFileRating {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${what} returned a non-object value (${typeof raw})`);
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.filePath !== 'string') {
    throw new Error(`${what} returned an invalid filePath field`);
  }
  if (typeof r.maturity !== 'string' || !MATURITIES.includes(r.maturity)) {
    throw new Error(`${what} returned an invalid maturity field (${String(r.maturity)})`);
  }
  const rating = typeof r.rating === 'string' && RATINGS.includes(r.rating) ? r.rating : null;
  return {
    filePath: r.filePath,
    rating: rating as SpaceRating | null,
    maturity: r.maturity as SpaceMaturity,
    frontmatterStatus: typeof r.frontmatterStatus === 'string' ? r.frontmatterStatus : null,
    indexed: r.indexed === true,
  };
}

/** 读单个文件的评价与派生成熟度。没进索引 ⇒ `indexed: false`（**不抛**）。 */
export async function fetchFileRating(filePath: string): Promise<SpaceFileRating> {
  return parse(await invoke<unknown>('space_file_rating', { filePath }), 'space_file_rating');
}

/**
 * 写用户评价（`null` = 清除）。
 *
 * ⚠️ 对还没进索引的文件，sidecar 会**抛错**（不凭空造索引行）——
 * 调用方必须把错误显示出来，不能静默吞掉。
 */
export async function rateFile(
  filePath: string,
  rating: SpaceRating | null,
): Promise<SpaceFileRating> {
  return parse(
    await invoke<unknown>('space_rate_file', { filePath, rating }),
    'space_rate_file',
  );
}
