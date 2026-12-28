/**
 * features/feedback/constants.ts —— 界面元数据（plan 099 / §22 W-C · plan 113 去开发者化）
 *
 * ⚠️ **plan 113：这里曾经有一张 `AGENT_CONTRACT`（客户端动作 ↔ 服务端接口）契约表**，
 *   连同状态机流程条一起被用户判为「给用户造成困扰」⇒ **已删除**。
 *   契约文档归 **plan / README**（plan 113 §0 + ddn-hub plan 019 §6），
 *   界面只保留**状态 / 类型 / 优先级**这些用户看得懂、且必须一致的元数据。
 *
 * @module features/feedback/constants
 */

/** 状态标签（设计稿 `STATUS_META`）。 */
export const ISSUE_STATUS_META: Record<string, { label: string; tone: string }> = {
  new: { label: '待分诊', tone: 'gray' },
  triaging: { label: '分诊中', tone: 'blue' },
  need_info: { label: '待补充', tone: 'gold' },
  ready: { label: '已就绪', tone: 'purple' },
  in_progress: { label: '修复中', tone: 'cyan' },
  blocked: { label: '已阻塞', tone: 'red' },
  verifying: { label: '待验证', tone: 'cyan' },
  resolved: { label: '已修复', tone: 'green' },
  closed: { label: '已结案', tone: 'gray' },
  duplicate: { label: '重复', tone: 'gray' },
  wontfix: { label: '不修复', tone: 'gray' },
  stale: { label: '已过期', tone: 'gray' },
};

/** 类型标签（设计稿 `TYPE_META`）—— 口径与 ddn-hub `/issues` 一致（`feature` = 需求）。 */
export const ISSUE_TYPE_META: Record<string, { label: string; tone: string }> = {
  crash: { label: '崩溃', tone: 'red' },
  bug: { label: 'Bug', tone: 'gold' },
  feature: { label: '需求', tone: 'blue' },
  question: { label: '讨论', tone: 'gray' },
  feedback: { label: '反馈', tone: 'cyan' },
  security: { label: '安全', tone: 'purple' },
  docs: { label: '文档', tone: 'gray' },
};

/** 状态筛选 chips 的顺序（设计稿 `renderStatusChips`）。 */
export const STATUS_CHIP_ORDER = [
  'new', 'triaging', 'need_info', 'ready', 'in_progress', 'verifying', 'resolved', 'closed',
] as const;

/**
 * ⭐ 分诊时**服务端允许**的 type 白名单。
 *
 * 服务端 `issueAgent.triage()` 只接受 `CLAIMABLE_TYPES`（crash/bug/feature/docs），
 * 传别的会 400 ⇒ 客户端下拉**只给这四个**，不多给（给了就是让用户撞 400）。
 */
export const TRIAGE_TYPE_OPTIONS = [
  { value: 'feature', label: '需求' },
  { value: 'crash', label: '崩溃' },
  { value: 'bug', label: 'Bug' },
  { value: 'docs', label: '文档' },
] as const;

/**
 * ⭐ 状态机流程条（设计稿 `.flow`）—— **plan 113 已删除**。
 *
 * 原因：它列的 6 个状态与**下方状态筛选 chips 完全重复**，而两段「客户端负责 / 卡在平台」
 * 的说明属于开发者文档（用户批注：「流程草图…客户端需要知道吗？」）。
 * 状态语义仍在 `ISSUE_STATUS_META`（唯一一份），界面用状态 chips 表达。
 */

/** 创意推进状态（设计稿 `IDEA_STATUS`）。 */
export const IDEA_STATUS_META: Record<string, { label: string; tone: string }> = {
  voting: { label: '投票中', tone: 'blue' },
  hit: { label: '已达标', tone: 'gold' },
  shipped: { label: '已上线', tone: 'green' },
  archived: { label: '已归档', tone: 'gray' },
};

/** 徽章色 → Tailwind 类（单一映射，避免各组件各写一套）。 */
export const TONE_CLASS: Record<string, string> = {
  gray: 'bg-claude-surfaceInset text-claude-textSecondary border-claude-border',
  blue: 'bg-claude-blue/10 text-claude-blue border-claude-blue/30',
  green: 'bg-claude-accent/10 text-claude-accent border-claude-accent/30',
  gold: 'bg-claude-warning/10 text-claude-warning border-claude-warning/30',
  red: 'bg-claude-error/10 text-claude-error border-claude-error/30',
  purple: 'bg-claude-purple/10 text-claude-purple border-claude-purple/30',
  cyan: 'bg-claude-cyan/10 text-claude-cyan border-claude-cyan/30',
};

/** P0~P3 的文字色（设计稿 `.p0`~`.p3`）。 */
export const PRIORITY_CLASS: Record<number, string> = {
  0: 'text-claude-error font-semibold',
  1: 'text-claude-warning font-semibold',
  2: 'text-claude-textSecondary',
  3: 'text-claude-textTertiary',
};
