/**
 * `features/feedback/openInBoss.ts` —— 「把一条 issue 带到老板页」（v1.0.35 / plan 123）
 *
 * ## 为什么要这个模块
 *
 * 用户 2026-11-16 批注：「点这个按钮，仅仅是一条提示 —— 难道不能将内容复制并跳转到
 * 「老板」页？」⇒ 旧实现只有一句 toast（`FeedbackSegment.tsx` 的 `onOpenSession`）。
 *
 * ## 怎么落地（**不新造协议**）
 *
 * 老板页输入框**已经有草稿机制**（`hooks/useChatDraft.ts`）⇒ 交接只需要：
 *
 * 1. 把 issue 正文写成一段**交接稿**（`localStorage` 的 handoff 键）；
 * 2. 跳到老板页（`window` 事件 ⇒ `App.tsx` 切 `activeView='stage'`）；
 * 3. 老板页的 `ceo-chat.tsx` 挂载时**消费**这份交接稿 ⇒ 填进输入框。
 *
 * ⚠️ **为什么用 handoff 键，而不是直接写会话草稿键**：
 *   `useChatDraft` 的键是**按会话 id** 分的（`clawdao:ceo-chat:draft:v1:<sessionId>`），
 *   而「发现」页这一刻**未必已经知道**老板页会用哪个会话 id（`activeSessionId`
 *   可能在挂载后才从磁盘恢复）⇒ 直接写会话键会写到一个用不上的桶里。
 *   ⇒ 改用**独立交接键**，由消费方（老板页）自己决定落到哪个会话。
 *
 * @module features/feedback/openInBoss
 */

import {
  CEO_DRAFT_HANDOFF_KEY,
  consumeChatDraftHandoff,
  writeChatDraftHandoff,
  writeSkillHandoff,
  consumeSkillHandoff,
} from '../../hooks/useChatDraft';
import type { FeedbackCrashSummary } from './types';

/**
 * ⭐ 交接稿的 localStorage 键（**由 `hooks/useChatDraft.ts` 唯一持有**）。
 *
 * ⚠️ 这里**只 re-export**，不自己拼键 —— plan 070 的「身份/命名空间拼接点」守卫
 *   （`services/pi/__tests__/session-identity-baseline.test.ts`）要求
 *   `clawdao:ceo*` 只出现在唯一来源里 ⇒ 草稿存储契约必须是**一份**。
 */
export {
  CEO_DRAFT_HANDOFF_KEY,
  consumeChatDraftHandoff as consumeCeoDraftHandoff,
  writeChatDraftHandoff,
  writeSkillHandoff,
  consumeSkillHandoff,
};

/** ⭐ 跨页跳转事件（`App.tsx` 监听 ⇒ 切到老板页 `activeView='stage'`）。 */
export const NAVIGATE_TO_STAGE_EVENT = 'clawdao-navigate-stage';

/** 可以带去老板页的 issue 形状（**只搬运服务端给的原文**）。 */
export interface DraftableIssue {
  publicNo: string;
  title: string;
  bodyMd?: string;
  type?: string;
  priority?: number;
  /** ⭐ v1.0.35 / plan 126 W3 —— 环境信息（服务端 W0.1 的 A 档）。 */
  env?: Record<string, unknown>;
  /** ⭐ plan 126 W3 —— 作者已回答（服务端 W0.1 的 A 档）。 */
  answers?: Record<string, unknown>;
  /** ⭐ plan 126 W3 —— 标签（服务端 W0.1 的 A 档）。 */
  labels?: string[];
  /**
   * ⭐⭐ plan 126 W3 —— **私有崩溃栈**（服务端 W0.1 的 B 档）。
   *
   * ⚠️ **只由服务端决定有没有**：服务端在持有效租约时才下发 `context.crash`
   *   （无租约 ⇒ `null`）⇒ 这里**原样搬运**，web **绝不**自己判断租约。
   */
  crash?: FeedbackCrashSummary | null;
}

/** 段标题（人话；客户端**不解释**字段，只把服务端给的原文摆出来）。 */
const SECTION_ENV = '环境信息（服务端给的脱敏原文）';
const SECTION_LABELS = '标签';
const SECTION_ANSWERS = '作者已回答';
const SECTION_CRASH = '崩溃摘要（私有，勿原样贴到公开评论）';

/** 把一段 JSON 原文排成可读文本（**不改语义**：键值原样、顺序原样）。 */
function jsonSection(title: string, value: unknown): string[] {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    return [];
  }
  if (!text || text === '{}' || text === 'null' || text === '[]') return [];
  return [`### ${title}`, '', '```json', text, '```'];
}

/**
 * ⭐ 纯函数：issue ⇒ 老板页输入框正文（**结构化交接稿**）。
 *
 * ⚠️ 开头带 `#CL-xxxx` ⇒ 老板页里 `parseIssueRefs` 能认出这条 issue（会话里
 *   `#CL-123` 是约定的引用格式）⇒ sidecar 据此把这次回合**显式**标成 issue 回合。
 *
 * ⭐ v1.0.35 / plan 126 W3 —— 带上 `env` / `answers` / `labels` / `crash`
 *   （**只搬运服务端给的原文**，客户端不加工、不裁剪语义）。
 */
export function buildIssueDraftText(issue: DraftableIssue): string {
  const head = [`请处理这条反馈：#${issue.publicNo} ${issue.title}`];
  const meta: string[] = [];
  if (issue.type) meta.push(`类型：${issue.type}`);
  if (typeof issue.priority === 'number') meta.push(`优先级：P${issue.priority}`);
  const body = (issue.bodyMd || '').trim();
  const sections: string[] = [...head, ...(meta.length ? [meta.join(' · ')] : [])];
  if (body) sections.push('', body);
  if (issue.labels && issue.labels.length > 0) {
    sections.push('', `### ${SECTION_LABELS}`, '', issue.labels.join('、'));
  }
  const env = jsonSection(SECTION_ENV, issue.env);
  if (env.length) sections.push('', ...env);
  const answers = jsonSection(SECTION_ANSWERS, issue.answers);
  if (answers.length) sections.push('', ...answers);
  // ⭐ B 档私有栈：**只有服务端给了**才带（无租约 ⇒ 服务端给 null ⇒ 这里不带）。
  const crash = jsonSection(SECTION_CRASH, issue.crash);
  if (crash.length) sections.push('', ...crash);
  return sections.join('\n');
}

/** 写入交接稿（**失败不抛** —— 返回 false 由调用方提示）。 */
function writeHandoff(text: string): boolean {
  return writeChatDraftHandoff(text);
}
/** 跳到老板页（`App.tsx` 监听这个事件）。 */
export function navigateToBoss(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(NAVIGATE_TO_STAGE_EVENT));
}

/**
 * ⭐ 主入口：把 issue 带进老板页输入框并跳转。
 *
 * @returns `{ok:false, reason}` 时**没有跳转**（存储不可用 ⇒ 如实告诉用户）。
 */
export function openIssueInBoss(issue: DraftableIssue): { ok: boolean; reason?: string } {
  const text = buildIssueDraftText(issue);
  if (!writeHandoff(text)) {
    return { ok: false, reason: '浏览器存储不可用，没能写进老板页输入框' };
  }
  navigateToBoss();
  return { ok: true };
}
