/**
 * features/feedback/sessionBinding.ts —— 「当前会话正在处理哪条 issue」（plan 099 / §22 W-C）
 *
 * ⭐ 这是**客户端本地状态**（设计稿原话：「任务卡是客户端本地状态：
 *   写入会话不调用任何服务端接口，也不会改变 issue 的服务端状态」）。
 *
 * 为什么单独一个模块：列表、抽屉、会话面板三处都要读它 ⇒ 不能各存一份。
 *
 * @module features/feedback/sessionBinding
 */
import type { FeedbackCrashSummary, FeedbackIssue, FeedbackIssueContext } from './types';

export interface BoundIssue {
  publicNo: string;
  title: string;
  type: string;
  priority: number;
  status: string;
  /**
   * ⭐ v1.0.35 / plan 123 —— issue 正文（带去老板页时要用）。
   *
   * ⚠️ 之前**没存** ⇒ 「在会话中打开」只能给一句提示，没法把内容带过去。
   */
  bodyMd?: string;
  /**
   * ⭐⭐ v1.0.35 / plan 126 W3 —— **诊断字段**（服务端 W0.1 的 A 档）。
   *
   * ⚠️ **只搬运服务端给的原文**：客户端不加工、不裁剪语义。
   */
  env?: Record<string, unknown>;
  answers?: Record<string, unknown>;
  labels?: string[];
  /**
   * ⭐⭐ v1.0.35 / plan 126 W3 —— **私有崩溃栈**（服务端 W0.1 的 B 档）。
   *
   * ⚠️⚠️ **判权在服务端，不在 web**：
   *   服务端只在**持有效租约**时才下发 `context.crash`（无租约 ⇒ `null`）
   *   ⇒ 这里**原样搬运**，web **绝不**自己判断「我有没有租约」。
   */
  crash?: FeedbackCrashSummary | null;
}

let boundIssue: BoundIssue | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach(listener => {
    try {
      listener();
    } catch {
      // 订阅者出错不能影响其它订阅者
    }
  });
}

/**
 * 绑定一条 issue 到当前会话（「处理」按钮）。
 *
 * ⭐ v1.0.35 / plan 126 W3 —— `context` 来自**服务端响应**
 *   （`issue_agent_detail` 的 `context`）⇒ 私有栈的有无**由服务端判定**，
 *   web 只搬运、**不推断**（C3）。
 *
 * @param context 服务端给的上下文；缺省 ⇒ **不带**私有栈（宁可不带，也不猜）。
 */
export function bindIssue(issue: FeedbackIssue, context?: FeedbackIssueContext | null): BoundIssue {
  const crash = context?.crash ?? null;
  boundIssue = {
    publicNo: issue.publicNo,
    title: issue.title,
    type: issue.type,
    priority: issue.priority ?? 2,
    status: issue.status,
    // ⭐ plan 123：正文一并留着（带去老板页要用）
    ...(issue.bodyMd ? { bodyMd: issue.bodyMd } : {}),
    // ⭐ plan 126 W3：A 档诊断字段（服务端给的原文）。
    ...(issue.env && Object.keys(issue.env).length > 0 ? { env: issue.env } : {}),
    ...(issue.answers && Object.keys(issue.answers).length > 0 ? { answers: issue.answers } : {}),
    ...(issue.labels && issue.labels.length > 0 ? { labels: issue.labels } : {}),
    // ⭐ plan 126 W3：B 档私有栈 —— **只在服务端给了非 null 时**才带。
    ...(crash ? { crash } : {}),
  };
  notify();
  return boundIssue;
}

export function getBoundIssue(): BoundIssue | null {
  return boundIssue;
}

export function clearBoundIssue(): void {
  if (!boundIssue) return;
  boundIssue = null;
  notify();
}

/** 订阅绑定变化（返回取消订阅函数）。 */
export function subscribeBoundIssue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * ⭐ 解析用户输入里的 issue 引用（`#CL-1234`）—— **纯本地解析，不调用服务端**。
 *
 * 编号格式来自 `feedback_issues.public_no`（设计稿口径）。
 */
export function parseIssueRefs(text: string): string[] {
  const matched = String(text || '').match(/#CL-\d+/gi) || [];
  return Array.from(new Set(matched.map(item => item.toUpperCase())));
}
