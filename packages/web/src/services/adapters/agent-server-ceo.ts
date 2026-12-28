/**
 * agent-server-ceo.ts — v1.0.33 / fix-41：**CEO 会话创建**（从 `agent-server.ts` 拆出）
 *
 * ## 为什么拆出来
 *
 * ⚠️ `agent-server.ts` 撞了仓内的 **800 行硬门槛**（811 行）——
 *   仓内先例是**拆分**而不是加豁免（`ChatBubble.tsx` 809 行那次也是这么处理的）。
 *
 * ⇒ CEO 会话这一块（自己的选项形状 + 自己的键策略）与「员工会话的通用传输」
 *   是**两件事** ⇒ 各自成文件。
 *
 * ⭐ **唯一生产调用方**是 `stage/services/ceo-chat-service.ts`（动态 import）。
 *
 * ## 为什么不 re-export 回 `agent-server.ts`
 *
 * 那样会形成**循环 import**（本文件要 `createAgentServerSession`，
 * 那边又要 re-export 本文件）⇒ 宁可让调用方多写一段路径。
 *
 * @module services/adapters/agent-server-ceo
 */
import type { ToolDefinition } from '@clawdao/shared-types';
import type { ChatThinkingLevel } from '../chat/types';
import {
  createAgentServerSession,
  type AgentServerSession,
} from './agent-server';

/** CEO-specific session options — v1.0.30+: `sessionId` is required so each
 *  CEO chat session gets its own .jsonl under `sessions/ceo/<id>.jsonl`
 *  (previously all CEO turns shared one file). The server keys the
 *  session as `clawdao:ceo:<sessionId>`. */
export interface CreateCeoSessionOptions {
  /** FE session id (e.g. `ceo-<ts>-<n>`). Required. */
  sessionId: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  /** Project workspace path — Pi native file tools (read/write/edit/bash) operate here. */
  cwd?: string;
  // Bug 004-006: pin the model so the sidecar bypasses the empty-
  // auth.json fallback chain. The CEO's model is chosen by the user
  // in ModelTab and arrives here via `context.provider.id` / `context.model`.
  modelProvider?: string;
  modelName?: string;
  /** Plan 037-B — resolvePinnedModel fallback fields (see CreateAgentServerSessionOptions). */
  modelApi?: string;
  modelBaseUrl?: string;
  /** v1.0.27-pi follow-up — per-turn runtime prefs, forwarded to the sidecar. */
  capabilityIds?: string[];
  thinkingLevel?: ChatThinkingLevel;
  allowBrowser?: boolean;
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
  /**
   * ⭐ v1.0.35 / plan 126 W4 —— **issue 回合**（老板页处理 issue 时）。
   *
   * ⚠️ 只带**开关 + 编号**：租约令牌由 sidecar 自己的租约登记表注入，
   *   **绝不**从渲染进程传过去（守卫 S2）。
   */
  issueMode?: boolean;
  /** issue 公开编号（如 `CL-1234`）—— **只有编号**。 */
  issuePublicNo?: string;
}

/**
 * Browser-compatible CEO session.
 *
 * ponytail: plan 18 stage 2 — CEO reuses the employee channel. The
 * renderer sends the CEO prompt through `/api/employee/ceo/prompt`,
 * which the server keys as `clawdao:employee:ceo` and treats just
 * like any other employee session. One channel, one cancel key, one
 * JSONL (`employee-ceo.jsonl`) — eliminates the drift where the
 * former `/api/ceo/prompt` route documented `clawdao:ceo` but never
 * matched what the renderer actually called.
 */
export async function createCeoSessionViaAgentServer(
  options: CreateCeoSessionOptions,
): Promise<AgentServerSession> {
  if (!options.sessionId) {
    throw new Error('[createCeoSessionViaAgentServer] sessionId is required (v1.0.30+ per-session CEO storage)');
  }
  return createAgentServerSession({
    // v1.0.30+: per-session CEO — server keys as `clawdao:ceo:<sessionId>`
    // → file `sessions/ceo/<sessionId>.jsonl`. See
    // pi-runtime.ts:employeeIdToSessionKey + getSessionFile.
    employeeId: `ceo:${options.sessionId}`,
    systemPrompt: options.systemPrompt,
    tools: options.tools,
    cwd: options.cwd,
    modelProvider: options.modelProvider,  // Bug 004-006: forward the CEO model pin
    modelName: options.modelName,
    modelApi: options.modelApi,            // Plan 037-B: resolvePinnedModel fallback
    modelBaseUrl: options.modelBaseUrl,
    // v1.0.27-pi follow-up — per-turn runtime prefs (能力/思考/浏览器/授权).
    capabilityIds: options.capabilityIds,
    thinkingLevel: options.thinkingLevel,
    allowBrowser: options.allowBrowser,
    allowComputerUse: options.allowComputerUse,
    alwaysApprove: options.alwaysApprove,
    // ⭐ v1.0.35 / plan 126 W4 —— issue 回合（**只有编号**；令牌在 sidecar 手里）。
    ...(options.issueMode ? { issueMode: true } : {}),
    ...(options.issuePublicNo ? { issuePublicNo: options.issuePublicNo } : {}),
  });
}
