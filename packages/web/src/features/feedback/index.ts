/**
 * features/feedback/index.ts —— 反馈工作台对外出口（plan 099 / §22 W-C · plan 113 去开发者化）
 *
 * ⚠️ plan 113：**接口对照表（`ContractTable` / `AGENT_CONTRACT`）与状态机流程条
 *   （`ISSUE_FLOW_STEPS`）已从界面与本出口移除** —— 它们是开发者文档，
 *   契约归 plan / README（plan 113 §0）。
 *   配对码入口（`pairDevice`）也一并移除：客户端**登录即自动连接**（`autoPairDevice`）。
 *
 * @module features/feedback
 */
export { FeedbackSegment } from './components/FeedbackSegment';
export { IdeasSegment } from './components/IdeasSegment';
export { DeviceStatusCard } from './components/DeviceStatusCard';
export { IssueDrawer } from './components/IssueDrawer';
export { IssueTable } from './components/IssueTable';
export { SelectionPanel } from './components/SelectionPanel';
export { TriagePanel } from './components/TriagePanel';
export {
  IDEA_STATUS_META,
  ISSUE_STATUS_META,
  ISSUE_TYPE_META,
  PRIORITY_CLASS,
  STATUS_CHIP_ORDER,
  TONE_CLASS,
  TRIAGE_TYPE_OPTIONS,
} from './constants';
export {
  bindIssue,
  clearBoundIssue,
  getBoundIssue,
  parseIssueRefs,
  subscribeBoundIssue,
} from './sessionBinding';
export { formatDateTime, formatDuration, formatRelativeTime, remainingSeconds } from './format';
export {
  autoPairDevice,
  claimIssueByNo,
  claimNextIssue,
  fetchDeviceStatus,
  fetchIssueDetail,
  heartbeat,
  listIssues,
  postComment,
  releaseLease,
  reportProgress,
  requestClose,
  triageIssue,
  unpairDevice,
} from './agentApi';
export { useAutoPair } from './useAutoPair';
export type { DeviceConnectionState, UseAutoPairResult } from './useAutoPair';
export type {
  DiscoverSelection,
  FeedbackClaimResult,
  FeedbackDeviceStatus,
  FeedbackIdea,
  FeedbackIssue,
  FeedbackIssueContext,
  FeedbackIssueDetail,
  FeedbackLeaseView,
  FeedbackListQuery,
} from './types';
