/**
 * `features/task-center/projectMatch.ts` —— ⭐ 承接单「按**项目名称**找本机仓库」的唯一判据
 * （2026-12-11 · 用户批注：「反馈提交时带项目名，客户端据名称查找本地仓库并绑定」）。
 *
 * ## 边界（为什么只做「建议」不做「自动绑定」）
 *
 * - 承接单**没有**结构化的项目字段（服务端 `auto_manage` 的 11 键冻结契约里没有它，
 *   前端也没有事实来源 —— 见 `features/feedback/manageClient.ts` 的 `workdir` 缺口说明）
 *   ⇒ 只能从标题 / 正文里**找本机项目名**；
 * - 绑错仓库 = 在错误的代码库里真跑一遍 ⇒ **绝不自动绑定**，只把匹配到的路径
 *   **预填**进输入框，由用户点「绑定」确认；
 * - **命中多个** ⇒ 一个都不给（宁可让用户手选，也不猜）。
 *
 * @module features/task-center/projectMatch
 */

/** 本机项目（只取匹配要用的三个字段）。 */
export interface MatchableProject {
  id: string;
  name: string;
  path: string;
}

/** 归一：去首尾空白 + 小写（NFKC 兼容全角，避免「ＡＢＣ」匹配不上「abc」）。 */
const norm = (s: string): string => s.normalize('NFKC').trim().toLowerCase();

/**
 * 在一段文本里找**唯一**命中的本机项目。
 *
 * @param text     承接单的标题 / 正文（`UnifiedTask.name` + `content`）。
 * @param projects 本机项目清单（`selectActiveProjects`）。
 * @returns 恰好命中 1 个时返回它；0 个或多个都返回 `null`。
 */
export function matchProjectByName(
  text: string,
  projects: readonly MatchableProject[],
): MatchableProject | null {
  const haystack = norm(text || '');
  if (!haystack) return null;
  const hits = projects.filter((p) => {
    const name = norm(p.name || '');
    // 名字太短（1 个字符）⇒ 误命中率极高（"a" / "1"）⇒ 不参与匹配。
    return name.length >= 2 && haystack.includes(name);
  });
  return hits.length === 1 ? hits[0] : null;
}
