/**
 * `services/adapters/agent-server-turn-options.ts` —— **每一轮（turn）的入参
 * 与「执行参数」解析**（v1.0.35 / plan 133）。
 *
 * ## 为什么要单独一个文件
 *
 * `agent-server.ts` 本来就贴着 **800 行硬阻断**（coding-standards §1）⇒
 * 本次新增**不许**再往里塞（仓库里早有这条规矩，见 `agent-server-issue.ts`
 * 与 `sessionCancel.ts` 的文件头：「拆出去是为了守住 800 行硬门槛」）。
 * ⇒ 「每轮入参类型」+「执行参数解析」抽到这里，主文件只留一行调用 + 一行 re-export。
 *
 * ## 核心语义：**本轮 ?? 会话级**
 *
 * 会话是**按员工缓存**的（`employeeAdapter.activeSessions`）⇒ 建会话时给的参数
 * 会被**后续所有轮**沿用 ⇒ 定时任务 A 的「始终授权」会漏给任务 B。
 * ⇒ 执行参数必须**按轮**覆盖（与模型 pin 同一套理由，见 `services/llm/modelPin.ts`）。
 *
 * ⚠️ `capabilityIds` 的**空数组**不是「零工具」而是「**不限制**」
 *   （与会话输入框一致：`selectedSkillIds.length > 0 ? selectedSkillIds : undefined`）
 *   ⇒ 本轮给了空数组 ⇒ 必须落回**会话级**的值，而不是「零工具」。
 *
 * ## 为什么要定时任务需要它
 *
 * 定时任务是**无人值守**的：没有 `alwaysApprove` ⇒ 审批门按「交互回合」处理
 * ⇒ `bash` / `write` / `edit` 每次等满 60s 等一个**没人能点的**弹窗
 * ⇒ 连续 3 次超时后熔断 ⇒ 任务停在「授权超时」。
 * （真机取证 2026-11-19：`task_executions.result` 原文「连续两次授权超时（各 60 秒）」。）
 *
 * @module services/adapters/agent-server-turn-options
 */

import type { ContentBlock } from '../llm/contentBlock';
import type { ChatRuntimePrefs, ChatThinkingLevel } from '../chat/types';

/** Per-prompt options (U7: systemPromptOverride for root context injection) */
export interface PromptOptions {
  /** Override the system prompt for this specific prompt turn. */
  systemPromptOverride?: string;
  /**
   * v1.0.30 — onion 收敛。多模态内容只暴露这一种入口。renderer 端不再
   * 单独维护 `images?` / `attachments?` 旁路——所有 image / text / 文件
   * 块都走 `ContentBlock[]`，由本模块内部拆成 sidecar wire format
   * （`prompt: string` + `images: ImageContent[]`）。这是 onion L3→L4
   * 唯一允许的"翻译"点。
   */
  content?: ContentBlock[];
  /**
   * v1.0.27-pi bug 022 — when the previous turn is still in flight
   * (cancel-then-retry race) the SDK rejects plain `prompt()` with
   * `Agent is already processing`. Forwarding `streamingBehavior` from
   * the FE either interrupts the current turn (`'steer'`, deliver
   * after the current tool call batch) or queues the new message
   * (`'followUp'`, deliver after the agent fully settles). Most call
   * sites should use `'followUp'` because the user typically wants
   * their next message to *add* to the conversation, not silently
   * override the cancelled turn.
   */
  streamingBehavior?: 'steer' | 'followUp';
  /**
   * ⭐ v1.0.33 / fix-37 —— **本轮**的模型 pin（覆盖会话创建时的）。
   * 推导与「为什么必须按轮」见 `services/llm/modelPin.ts`。
   */
  modelProvider?: string;
  modelName?: string;
  /**
   * ⭐ v1.0.35 / plan 133 —— **本轮**的执行参数（能力 / 思考 / 浏览器 / 授权）。
   *
   * ## 为什么必须「按轮」而不是只在建会话时给
   *
   * 会话是**按员工缓存**的（`employeeAdapter.activeSessions`）⇒ 建会话时给的参数
   * 会被**后续所有轮**沿用 ⇒ 任务 A 的「始终授权」会漏给任务 B。
   * ⇒ 参数必须跟着**每一轮**走（与模型 pin 同一套理由）。
   *
   * ## 为什么定时任务需要它
   *
   * 定时任务是**无人值守**的：没有 `alwaysApprove` ⇒ 审批门按「交互回合」处理
   * ⇒ `bash` / `write` / `edit` 每次等满 60s 等一个**没人能点的**弹窗
   * ⇒ 3 次超时熔断 ⇒ 任务停在「授权超时」。
   * （真机取证 2026-11-19：`task_executions.result` 原文「连续两次授权超时（各 60 秒）」。）
   */
  runtimePrefs?: ChatRuntimePrefs;
}

/** 会话级（建会话时）的执行参数。 */
export interface SessionRuntimePrefs {
  capabilityIds?: string[];
  thinkingLevel?: ChatThinkingLevel;
  allowBrowser?: boolean;
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
}

/** 本轮生效的执行参数（形状与 {@link SessionRuntimePrefs} 一致）。 */
export type TurnRuntimePrefs = SessionRuntimePrefs;

/**
 * 解析**本轮生效**的执行参数：**本轮 ?? 会话级**。
 *
 * @param sessionPrefs 会话级（建会话时）的执行参数
 * @param turnPrefs 本轮调用方带来的执行参数（可缺省）
 * @returns 本轮真正生效的执行参数
 */
export function resolveTurnRuntimePrefs(
  sessionPrefs: SessionRuntimePrefs,
  turnPrefs?: ChatRuntimePrefs,
): TurnRuntimePrefs {
  const { capabilityIds, thinkingLevel, allowBrowser, allowComputerUse, alwaysApprove } = sessionPrefs;
  return {
    // ⚠️ 空数组 = 「不限制」⇒ 落回会话级（不是「零工具」）。
    capabilityIds:
      turnPrefs?.capabilityIds && turnPrefs.capabilityIds.length > 0
        ? turnPrefs.capabilityIds
        : capabilityIds,
    thinkingLevel: turnPrefs?.thinkingLevel ?? thinkingLevel,
    allowBrowser: turnPrefs?.allowBrowser ?? allowBrowser,
    allowComputerUse: turnPrefs?.allowComputerUse ?? allowComputerUse,
    alwaysApprove: turnPrefs?.alwaysApprove ?? alwaysApprove,
  };
}

/**
 * 把本轮生效的执行参数翻译成 **sidecar 请求体字段**。
 *
 * ⚠️ 「空值不落字段」是刻意的：sidecar 侧靠**字段是否存在**判断
 *   「本轮显式关闭」与「本轮没提」——例如 `allowBrowser: false` 必须落字段，
 *   而 `capabilityIds: []` 表示「不限」⇒ 干脆不落（sidecar 侧的空数组 = 不限制）。
 */
export function runtimePrefsBodyFields(prefs: TurnRuntimePrefs): Record<string, unknown> {
  return {
    ...(prefs.capabilityIds && prefs.capabilityIds.length > 0
      ? { capabilityIds: prefs.capabilityIds }
      : {}),
    ...(prefs.thinkingLevel ? { thinkingLevel: prefs.thinkingLevel } : {}),
    ...(prefs.allowBrowser !== undefined ? { allowBrowser: prefs.allowBrowser } : {}),
    ...(prefs.allowComputerUse !== undefined ? { allowComputerUse: prefs.allowComputerUse } : {}),
    ...(prefs.alwaysApprove !== undefined ? { alwaysApprove: prefs.alwaysApprove } : {}),
  };
}
