/**
 * `shared/space-root-default.ts` —— v1.0.39 / plan 184：
 *
 * **空间根默认落点 + 产物归档根落点的唯一真值**（跨端共用）。
 *
 * ── 为什么要有这个文件 ────────────────────────────────────────────────
 *
 * 2026-12-11 用户原话：「把 `~/ClawDao` 作为空间文件夹有点仓促了，它大量文件夹是
 * 给程序用的，与清理或重置等诸多功能混在一起了，而真正的空间应该是
 * `~/ClawDao/workspace`」。
 *
 * 实测（2026-12-11）：`~/ClawDao` 14G，其中程序态（`sessions/` `.trash/` `.work/`
 * `.clawdao-uploads/` `outputs/` `projects/` `scripts/`）约 2.3G 与用户知识混在一起。
 *
 * ⛔ **不许**在 sidecar 与渲染侧各写一遍 `'workspace'` 字面量 ——
 * 那正是「单一机制」被打破的形态（改了一处、另一处漂移，且永远不会变红）。
 *
 * ── 落点为什么是 `workspace` 而不是 `knowledge` ─────────────────────────
 *
 * `commands/app-reset.ts` 的 `L2_USER_DATA_SUBDIRS` **含 `knowledge`**
 * ⇒ 「Level 2 重置」会整目录删 `~/ClawDao/knowledge`。
 * 把空间根放在那里 = 重置应用状态会一键清空用户的知识库。
 * `workspace` 不在那个清单里 ⇒ 空间内容不会被重置删掉。
 *
 * @module shared/space-root-default
 */

/**
 * 默认空间根在 `getClawdaoHome()` 下的子目录名。
 *
 * ⇒ 默认空间根 = `<clawdaoHome>/workspace`（不是 `<clawdaoHome>` 本身）。
 */
export const SPACE_ROOT_DIRNAME = 'workspace';

/**
 * 产物归档根在 `getClawdaoHome()` 下的子目录名（plan 184 D2）。
 *
 * ⭐ 归档**不再**写进空间根 —— 否则每回合/每项目结束产生的产物副本会重新把
 * 「只放知识」的空间堆满（这正是用户要避免的）。
 * ⇒ 归档目标 = `<clawdaoHome>/.archive/projects/<项目名>/outputs/`。
 */
export const SPACE_ARCHIVE_DIRNAME = '.archive';
