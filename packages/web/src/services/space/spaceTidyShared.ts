/**
 * spaceTidyShared —— 整理面板的**纯模型层**（plan 166 §4.26）。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（文件长度硬阈值）：类型 / 文案映射 / 小工具函数。
 * 不含 JSX、不碰服务 —— 想测语义就测这里。
 *
 * @module services/space/spaceTidyShared
 */

import type { SpaceOrganizeCandidate } from './spaceOrganize';
import type { SpaceAiProposal } from './spaceAiOrganize';

/** 待处理一页多少条（分页是用户批注的硬需求，不是装点）。 */
export const PAGE_SIZE = 12;

/** 提案种类（白名单与 sidecar `SPACE_AI_PROPOSAL_KINDS` 同；未知值原样显示）。 */
export const KIND_LABELS: Record<string, string> = {
  'add-tags': '补标签',
  'create-topic-page': '建主题页',
  'trash-files': '建议移入垃圾箱',
  'fix-broken-link': '断链',
  'merge-files': '合并建议',
  'flag-duplicate': '疑似重复',
  'flag-orphan-topic': '孤立主题',
};

export const TRIGGER_LABELS: Record<string, string> = {
  manual: '手动',
  weekly: '每周',
  monthly: '每月',
  deep: '深度整理',
};

export const RUN_STATUS_LABELS: Record<string, string> = {
  running: '进行中',
  done: '完成',
  failed: '失败',
  skipped: '已跳过',
};

/** 「没发起整理」的原因码 → 人话（服务端 `space_ai_due` + 渲染侧的三个）。 */
export const REASON_LABELS: Record<string, string> = {
  off: '自动整理已关闭',
  'never-run': '还没跑过',
  'within-window': '还没到下一个周期',
  'already-running': '已有一次整理正在进行',
  'no-llm-credentials': '没有可用的 LLM（请先在模型设置里启用一个）',
  'begin-failed': '无法开始整理',
};

export const label = (map: Record<string, string>, raw: string): string => map[raw] ?? raw;

export function formatTime(iso: string | number | null): string {
  if (iso === null) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

/* ─────────────────────────── 统一行模型（两个引擎 → 一张表） ─────────────────────────── */

export interface TidyRow {
  /** `rule:<path>` / `ai:<proposalId>`。 */
  key: string;
  src: 'rule' | 'ai';
  /** 类型键（规则 reason 或 AI kind），用于 type chips。 */
  type: string;
  /** 类型中文名。 */
  typeLabel: string;
  /** 这一行涉及的文件（点开 / 移入垃圾箱的对象）。 */
  paths: string[];
  /** 副标题（重复指向 / AI reason / 上次失败原因）。 */
  sub?: string;
  size?: number;
  /** AI 专有：服务端真值，能不能一键写入（渲染侧不许按 kind 自己判）。 */
  actionable?: boolean;
  proposal?: SpaceAiProposal;
  candidate?: SpaceOrganizeCandidate;
}

/**
 * 整理面板的页签。
 *
 * ⭐ v1.0.38 §4.36 —— 加 `temp`（「临时目录」），位置在「已保留」之后、「已删除」之前
 * （用户 2026-12-08 批注：放底部既不能全选也不能直接删 ⇒ 改成页签）。
 */
export type TidyTab = 'pending' | 'kept' | 'temp' | 'trashed';
export type TidySourceFilter = 'all' | 'rule' | 'ai';
export type TidyConfirmKind = 'trash-selected' | 'trash-all' | 'dedup' | 'keep-all';
