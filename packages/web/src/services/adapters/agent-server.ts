/**
 * Agent Server HTTP Adapter — Browser-compatible implementation
 * (renamed from pi-gateway.ts — Plan 038 P2.1; `gateway` is the
 * deprecated alias of `agentServer`, entity-naming-dictionary §3.41/§3.45)
 *
 * Instead of importing the Node.js-only pi-coding-agent SDK directly,
 * this adapter communicates with the agent-server (Bun sidecar) via HTTP.
 *
 * Architecture:
 *   React App ──fetch──> Bun sidecar (:5291)
 *                            ├── POST /api/employee/:id/prompt
 *                            └── SSE  /api/sse/:topic (real-time events)
 */
import type { ToolDefinition } from '@clawdao/shared-types';
import type { ChatThinkingLevel } from '../chat/types';
import type { AgentEvent } from '@clawdao/shared-types';
import { fetchWithAuth } from '../http/gatewayService';
import { postSidecarJson } from '../http/sidecarPost';
// v1.0.33 / fix-32 W4 —— 「停止」请求 + 结果读法（拆出去是为了守住 800 行硬门槛）。
import { requestSessionCancel, createCancelOutcomeMemo, type AbortOutcome } from './sessionCancel';
import { issueTurnFields, type IssueTurnOptions } from './agent-server-issue';
// ⭐ v1.0.35 / plan 133 —— 「每轮入参 + 执行参数解析」（同样为守住 800 行硬门槛）。
import {
  resolveTurnRuntimePrefs,
  runtimePrefsBodyFields,
  type PromptOptions,
} from './agent-server-turn-options';
export type { PromptOptions } from './agent-server-turn-options';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { employeeTopicFor } from '../session/sessionIdentity';
// ⭐⭐⭐ v1.0.33 / fix-43 —— 异步派工的回报（常驻订阅里处理 ⇒ 回合结束后也能收到）。
import {
  DISPATCH_COMPLETED_EVENT_TYPE,
  handleDispatchCompletedEvent,
} from '../bus/dispatchReportBridge';
// ⭐ v1.0.33 / fix-52 —— 派工开始事件（任务 Tab 立刻可见）
import { handleDispatchStartedEvent } from '../bus/dispatchBridge';
// plan 065 Δ282 — 官方网关 provider id + 令牌读取（与聊天路同一个函数，
// 刻意不复制第二份取 token 的代码：令牌只应有一处保管方式，ADR-045）。
import { OFFICIAL_GATEWAY_PROVIDER_ID, resolveOfficialGatewayChatApiKey } from '../llm/officialGateway';
// v1.0.33 / fix-37 —— 「本轮生效的 pin」的推导（与网关令牌判据必须同源）。
import { effectiveModelPin } from '../llm/modelPin';
// ⭐ v1.0.33 / fix-41 —— 「用户禁用的技能」清单（UI 偏好状态，随请求下发）。
//   sidecar 的按需层（**唯一**预筛器）据此排除 ⇒ 禁用 = 真的不出现。
import { getDisabledSkillIds } from '../skills/skillCatalogInjection';
// v1.0.32 (plan 067) — the long-running prompt POST goes over Tauri IPC,
// not fetch: WKWebView caps fetch at ~60s, which every real CEO turn
// blows through. See the prompt() body for the full rationale.
import { invoke } from '../tauri';
import {
  handleApprovalRequired,
  classifyBashCommand,
  type ApprovalRequiredPayload,
} from '../security/tool-approval-handler';
// v1.0.30 — 实时 token usage（绕过 5s 轮询 + chars/4 估算）。
import { handleSessionTokenUsageEvent } from '../bus/tokenUsageBridge';
// v1.0.33 — 会话压缩事件（自动 / 手动）。见下方接线处的说明：
// 这个 handler 之前只有单测在调，事件从来没到过前端。
import { handleSessionCompactedEvent, handleSessionCompactingEvent } from '../bus/tokenUsageBridge';
// v1.0.33 / plan 074 W4 — 停滞告警（只提示，绝不 abort）
import { handleSessionStalledEvent, clearSessionStallHint } from '../bus/stallBridge';
// v1.0.33 / plan 075 W6 — 记忆写入应答（bus 往返）
// ponytail: Plan 047 W10 wiring — `ask_user_question` extension 决策点
// 工具从 extensions/ask-user-question.ts:262 publish，用的是 `kind` 字段
// （不是 type，跟 session.token_usage 路径不一样）。bridge 校验失败时
// 静默丢弃，sidecar 那边有 60s timeout 兜底不会永远卡死。
// v1.0.33 / plan 052 §0.2.5：对话式建员工的桌面侧应答
// ⭐⭐ v1.0.34 / plan 092 W1 —— 事件名**从共享真相源取**（不写字面量）。
//   总线事件名是跨进程契约：两侧各写一个字面量 ⇒ 拼错一个字母 ⇒
//   事件发出去**没人收**且**没有任何报错** ⇒ 弹窗永不出现（真机 2026-11-05）。
// v1.0.27 — safetyInterceptor wired into tool_call SSE path (Phase A).
// See onmessage body for the rationale + Phase B follow-up.
import { safetyInterceptor } from '../security/safety-interceptor';
// v1.0.29 (plan 045) — per-topic EventSource singleton. Replaces the
// per-prompt EventSource in `prompt()` so a user switching tabs while a
// stream is in flight keeps receiving the tail of the run when they
// come back. See services/agent-events.ts for the lifecycle rules.
// ⭐⭐ v1.0.36 / plan 137 —— 「一轮订阅何时结束」的唯一实现位置（回合终态 ∧ 无在途派工 ⇒ 退订）。
//   ⚠️ 本文件**不再**直接 import `subscribeAgentEvents` ⇒ 订阅生命周期只有一个实现位置。
import { createTurnSubscription, type TurnSubscription } from './agent-server-turn-sub';
// ⭐ v1.0.34 / plan 092 W3 —— `kind` 型总线事件的分发（问答 / 建员工 / 安装 / 记忆）。
import { dispatchBusKindEvent } from './agent-server-bus-events';
import type { ContentBlock } from '../llm/contentBlock';
// ⭐ v1.0.34 / plan 105 —— prompt 载荷封顶（正文里的内联 data URL + 字符预算）。
import { applyPromptBudget } from '../chat/promptBudget';

// ⭐ v1.0.35 / plan 133 —— `PromptOptions` 已搬到 `agent-server-turn-options.ts`
//   （拆出去是为了守住 800 行硬门槛）⇒ 上面只做 **re-export**，
//   保持 `import type { PromptOptions } from './agent-server'` 的旧调用面不变。

/**
 * v1.0.27-pi bug 022 — typed error thrown when the SDK still has an
 * in-flight turn and the FE didn't pre-declare `streamingBehavior`.
 * Call sites that want graceful queueing should catch this and retry
 * the prompt with `streamingBehavior: 'followUp'`. The literal string
 * comes from `@earendil-works/pi-coding-agent` 0.80.10
 * `agent-session.js:836` — do NOT change the matcher without bumping
 * the SDK pin.
 */
export class GatewayBusyError extends Error {
  readonly originalDetail: string;
  constructor(detail: string) {
    super(`Gateway error: 500 Internal Server Error — ${detail}`);
    this.name = 'GatewayBusyError';
    this.originalDetail = detail;
  }
}

/**
 * ⭐ v1.0.33 / fix-32 W4 —— 「停止」的结果类型住在 `sessionCancel.ts`
 * （与「停止」请求的实现同源）。
 */
export type { AbortOutcome };

/** HTTP-based session for browser use */
export interface AgentServerSession {
  subscribe(listener: (event: AgentEvent) => void): () => void;
  prompt(text: string, options?: PromptOptions): Promise<{ reply: string; execSteps?: Array<{ command: string; kind: string; output?: string; status: string; startedAt?: string }> }>;
  abort(): Promise<AbortOutcome>;
  dispose(): void;
}

/** Session creation options for the agent-server session */
export interface CreateAgentServerSessionOptions extends IssueTurnOptions {
  employeeId: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  /** Project workspace path — Pi native tools operate in this directory */
  cwd?: string;
  // Bug 004-006: pin the model so the sidecar never falls into
  // findInitialModel() (which returns undefined when auth.json is empty).
  modelProvider?: string;
  modelName?: string;
  /**
   * Plan 037-B — protocol override + baseUrl of the resolved ModelEntry.
   * Forwarded to `POST /api/employee/:id/prompt` as the
   * `resolvePinnedModel` fallback (covers the race window between entry
   * save and `/api/providers/sync` landing on models.json).
   */
  modelApi?: string;
  modelBaseUrl?: string;
  /**
   * plan 065 Δ282 — 官方网关的**本轮**会话令牌。
   *
   * ⚠️ 调用方**不要**自己填：留空即可。由本文件在
   *   `modelProvider === OFFICIAL_GATEWAY_PROVIDER_ID` 时从 accountBridge
   *   现取 —— 与聊天路同一个 `resolveOfficialGatewayChatApiKey()`。
   *   自己填 = 第二条令牌来源，而令牌只应有一处保管方式（ADR-045）。
   *
   * ⚠️ 侧车只把它放进**内存**（`ModelRuntime.setRuntimeApiKey`），
   *   不写 auth.json、不进 session JSONL（ADR-045 §2.1）。
   */
  apiKey?: string;
  /**
   * v1.0.27-pi follow-up — per-turn runtime prefs (能力 / 思考 / 授权 /
   * 浏览器操控). Forwarded to the sidecar in the POST body; the sidecar
   * applies them with Pi-native APIs (`setThinkingLevel` /
   * `setActiveToolsByName`). `alwaysApprove` is also consumed locally
   * by the safety interceptor to skip the approval popup.
   */
  capabilityIds?: string[];
  thinkingLevel?: ChatThinkingLevel;
  allowBrowser?: boolean;
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
  /**
   * ⭐ v1.0.33 / fix-53 —— **任务级员工会话 id**（派工一单一会话）。
   * 传了 ⇒ topic/请求体用 `clawdao:employee:<id>:<sid>`；不传 ⇒ 历史 key。
   * ⚠️ topic 必须与侧写 `entry.key` 逐字相同，否则收不到 SSE 帧。
   */
  sessionId?: string;
}

/**
 * Create a browser-compatible Pi session that uses HTTP to communicate
 * with the agent-server instead of the local SDK.
 */
export async function createAgentServerSession(
  options: CreateAgentServerSessionOptions,
): Promise<AgentServerSession> {
  const {
    employeeId, systemPrompt, tools, cwd,
    // ⭐ fix-53 —— 任务级员工会话 id（改名避免与 `PromptOptions` 同名字段混淆）。
    sessionId: taskSessionId,
    // 会话创建时的 pin 是**兜底**；真正生效的是每轮推导出来的那个
    // （见 prompt()）—— 刻意改名，避免与「本轮」同名而混为一谈。
    modelProvider: sessionModelProvider,
    modelName: sessionModelName,
    modelApi, modelBaseUrl,
    capabilityIds, thinkingLevel, allowBrowser, allowComputerUse, alwaysApprove, issueMode, issuePublicNo,
  } = options;
  // v1.0.32 — mirror the sidecar's employeeIdToSessionKey (pi-runtime.ts):
  // per-session CEO (`ceo:<id>`) keys as `clawdao:ceo:<id>`, everything
  // else as `clawdao:employee:<id>`. This string is the bus topic that
  // carries BOTH the session stream (thinking/tool_call/token_usage) AND
  // extension events (ask:user-question) — a mismatch here means the CEO
  // chat silently receives zero SSE frames and the ask modal never fires.
  // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一构造入口）。
  // ⭐ fix-53 —— topic 收敛到 `employeeTopicFor`（与侧写同一条规则；
  //   `taskSessionId` 只影响「任务级员工会话」这一支）。
  const sessionKey = employeeTopicFor(employeeId, taskSessionId);
  // Store subscribers
  const subscribers = new Set<(event: AgentEvent) => void>();

  // v1.0.29 (plan 045) — EventSource is now a per-topic singleton, not
  // a per-prompt handle. We hold an unsub function instead of a raw
  // EventSource so cancel() can drop our subscription; the singleton
  // itself stays open as long as any other component cares about this
  // topic. `aborted` keeps the same role as before: stop dispatching
  // events after the user has cancelled, so a late replay frame
  // doesn't reach a dead bubble.
  let unsubAgentEvents: (() => void) | null = null;
  let abortController: AbortController | null = null;

  /**
   * Send a prompt to the gateway.
   *
   * Architecture: connect SSE FIRST, then POST. This ensures the
   * real-time event stream is established before the prompt starts
   * executing, so no events are missed.
   *
   * Flow:
   *   1. Connect EventSource to /api/sse/:topic (server-side bus subscription)
   *   2. Wait for SSE connection (with 5s timeout fallback)
   *   3. POST /api/employee/:id/prompt (blocks until completion)
   *   4. Close EventSource when POST completes
   */
  const prompt = async (text: string, options?: PromptOptions) => {
    abortController = new AbortController();
    // ponytail: race fix — `unsubAgentEvents` is a session-scoped variable
    // (closure), but two concurrent `prompt()` calls on the same session
    // (e.g. user fires msg A then msg B before A's fetch returns) share it.
    // If A's catch unsubs the module-level var, it kills B's listener
    // mid-flight. Capture THIS call's unsub locally and only null out the
    // session-scoped var if it's still pointing at ours.
    let myUnsub: (() => void) | null = null;
    // ⭐ v1.0.36 / plan 137 —— 本轮订阅句柄（声明在 try 外 ⇒ catch 也够得着）。
    let turnSub: TurnSubscription | null = null;

    // v1.0.32 (plan 067) — `promptStart` still drives the latency log,
    // but the 10-minute hard timeout is GONE. It was added under the
    // HTTP transport where it was unreachable dead code: WKWebView tore
    // the socket down at ~60s, so the 10-minute timer could never fire
    // first. It only made things worse by implying a safety net that did
    // not exist. Under IPC there is no ceiling to defend against, and
    // `postCancel()` is the real user-driven stop path.
    const promptStart = Date.now();

    try {
      // v1.0.27-pi follow-up — detect the sidecar's pre-execution approval
      // gate once per prompt. When enabled, the legacy post-hoc bash dialog
      // below goes badge-only (the gate owns prompting; two dialogs for one
      // command would race). Old sidecars 404 this endpoint → legacy path.
      let approvalGateEnabled = false;
      try {
        // v1.0.33 — 这个 await 在**发 prompt 之前**，所以它一旦挂住整轮
        // 对话就发不出去（用户看到「消息没反应」）。直连 fetch 在 SSE
        // 占满连接池时会无限排队，给它一个上限：超时按「老 sidecar」处理
        // （走 legacy 事后弹窗），宁可降级也不能让 prompt 卡住。
        const gateRes = await fetchWithAuth('/api/approval/gate', { timeoutMs: 10_000 });
        if (gateRes.ok) {
          approvalGateEnabled = ((await gateRes.json()) as { enabled?: boolean }).enabled === true;
        }
      } catch {
        approvalGateEnabled = false;
      }

      // Step 1: Subscribe to the per-topic EventSource singleton BEFORE
      // posting the prompt. Plan 045 (v1.0.29) — the previous version
      // created a fresh EventSource per prompt here, which closed when
      // the POST returned. The new singleton keeps the channel alive
      // across prompts AND across React mount/unmount, so a user who
      // switches tabs while the model is streaming keeps receiving
      // deltas on the live EventSource and the late tail replays from
      // `?since=<lastSeq>` after a network blip.
      //
      // We do NOT wait for the EventSource to open here. The previous
      // 5s onopen wait was a defence against a race where the sidecar
      // published the first delta before the renderer subscribed; with
      // the singleton, the sidecar's `?since=` replay fills that gap
      // for free. Removing the wait drops prompt latency by 5s when
      // the sidecar is slow to bind.
      //
      // v1.0.30 — swap, don't stack. `prompt()` runs once per user
      // turn and the old handle was overwritten without ever being
      // called, so every turn leaked one subscriber on the singleton:
      // after N turns each frame ran N listeners (N× the ask /
      // approval / token dispatches). The gap between this unsub and
      // the re-subscribe is covered by the replay cursor, which is
      // exactly what it is for.
      if (unsubAgentEvents) {
        try { unsubAgentEvents(); } catch { /* best effort */ }
        unsubAgentEvents = null;
      }
      turnSub = createTurnSubscription(sessionKey, (event) => {
        // SSE events from the server are already in AgentEvent format
        // (mapped by pi-runtime.ts mapEvent()).  Skip the initial
        // { type: 'connected' } handshake message (the singleton's
        // own status callbacks handle connection state).
        if (event.type === 'connected' || event.type === 'replay-complete') {
          return;
        }
        // AgentStreamEvent 是开放记录（type: string），真实帧里的
        // tool_call / approval_required / session.token_usage 都不在
        // AgentEvent 的 6-literal 联合里 — 这里直接用真类型，后续
        // 窄化才不会报 "no overlap"。转发给 subscribers 时再收窄回
        // 公共漏斗类型 AgentEvent。
        const data = event;
        // v1.0.30 — 实时 token 用量（Pi 真实数字，绕过 5s 轮询 + chars/4 估算）。
        // sidecar pi-runtime.ts:1011 在每个 LLM 响应后用 per-session topic 发
        // {type:'session.token_usage', sessionKey, totalTokens, ...}。
        // 静默派发到 tokenUsageBridge.setUsage，不返回——其他 subscriber
        // （chat / execSteps）继续收。
        // ponytail: 用 as { type: string } 绕过 AgentStreamEvent 联合类型的窄化，
        // session.token_usage 不在声明里但运行时确实会到。
        if ((data as { type: string }).type === 'session.token_usage') {
          handleSessionTokenUsageEvent(data);
        }
        // v1.0.33 — 会话被压缩（自动 / 手动）的事件。
        //
        // ⚠️ 这条**之前完全没有生产调用方**：`handleSessionCompactedEvent`
        // 只在自己的单测里被调用过 ⇒ 侧写发的事件从来没人接 ⇒ 用户反馈
        // 的「token 达到 100% 也没看到自动启动会话压缩」就是这个洞。
        //
        // 事件形状统一为 `{type:'session.compacted', sessionKey,
        // tokensBefore, tokensAfter, manual, via}`，发到**会话 topic**
        // （与 `session.token_usage` 同一个漏斗）。
        if ((data as { type: string }).type === 'session.compacted') {
          handleSessionCompactedEvent(data);
        }
        // ⭐ v1.0.33 / fix-30 —— 「正在压缩」提示（SDK 的 compaction_start）。
        if ((data as { type: string }).type === 'session.compacting') {
          handleSessionCompactingEvent(data);
        }
        // v1.0.33 / plan 074 W4 —— 停滞告警（只提示，绝不 abort）。
        //
        // sidecar 的停滞看门狗在「长时间无任何输出」时发这个事件 ⇒ 前端在
        // 「思考中」气泡上显示「模型仍在思考，已等待 N 分钟」。
        // ⭐ 只读不干预：绝不在这里停会话（深度思考本来就慢）。
        if ((data as { type: string }).type === 'session.stalled') {
          handleSessionStalledEvent(data);
        } else {
          // v1.0.33 / plan 074 W4 —— **任何其它事件都说明 agent 还活着**
          // ⇒ 撤掉停滞提示（否则提示会一直挂着，用户以为还卡着）。
          clearSessionStallHint(sessionKey);
        }
        // ⭐⭐⭐ v1.0.33 / fix-43 —— **异步派工的回报**。
        //
        // ⚠️ 为什么在这里（而不是 useCeoChat 的回合回调里）：
        //   派工是**异步**的 ⇒ 回报到达时 **CEO 回合早就结束了**
        //   ⇒ 回合级回调已经注销 ⇒ 回报会**无处可去**。
        //
        // ⇒ 这里订阅的是**常驻**的 per-topic EventSource（不是回合级订阅）
        //   ⇒ 回合结束后回报照样能收到 ⇒ 渲染成 CEO 会话里的一条「员工回报」。
        if ((data as { type: string }).type === DISPATCH_COMPLETED_EVENT_TYPE) {
          handleDispatchCompletedEvent(data);
        }
        // ⭐ v1.0.33 / fix-52 —— 派工**开始**：任务 Tab 立刻出现条目。
        //   旧实现只发 completed ⇒ 执行期间前端零信息。
        if ((data as { type: string }).type === 'dispatch.started') {
          handleDispatchStartedEvent(data);
        }
        // ⭐ v1.0.34 / plan 092 W3 —— **kind 型**总线事件（问答 / 建员工提案
        //   / 建员工落库 / 安装 / 记忆写入）统一交给一个模块分发。
        //   拆出去的理由：这个族是**内聚**的（每个 kind 对应一个桥接），
        //   而主文件是「会话生命周期」—— 两件事混在一起会让两边都难读，
        //   也会把主文件顶过 800 行硬门槛。
        dispatchBusKindEvent(data);
        // ponytail: plan 18 — after cancel() flips `aborted`, the
        // singleton is still receiving events from the live channel
        // (the sidecar doesn't know we cancelled yet). Drop them
        // here so a late replay frame doesn't reach a dead bubble.
        if (aborted) return;
        // v1.0.27-pi follow-up — pre-execution approval gate (sidecar
        // extensions/approval-gate.ts). The tool call is SUSPENDED
        // sidecar-side until we POST the decision back; unlike the
        // legacy post-hoc path below, denying here truly blocks
        // execution. Fire-and-forget: the sidecar fails closed on
        // timeout. Not forwarded to chat subscribers — the
        // ApprovalDialog is the UI.
        if (data.type === 'approval_required' && (data as { payload?: unknown }).payload) {
          void handleApprovalRequired(
            (data as unknown as { payload: ApprovalRequiredPayload }).payload,
            { alwaysApprove },
          );
          return;
        }
        if (data.type === 'tool_call') {
          const payload = (data as { payload?: { toolName?: string; input?: { command?: string }; sessionId?: string } }).payload;
          if (payload?.toolName === 'bash') {
            const cmd: string = payload?.input?.command ?? '';
            // v1.0.27 — 提取 sessionId 让 auditLog 能按 sessionId 过滤
            // v1.0.27-pi follow-up — mapEvent drops the session key, so fall
            // back to the renderer-known sessionKey for audit + approval
            // session scoping.
            const sessionId: string | undefined =
              payload?.sessionId ?? (data as { sessionId?: string }).sessionId ?? sessionKey;
            // v1.0.27 v7.9.2 — fix bash tool_call event 永远不通知 subscribers：
            // 之前 path 把 listener() 放在 safetyInterceptor.checkBash() 的 .then /
            // .catch 内部，如果 checkBash() 永远 pending（用户没点审批）或抛错，bash
            // tool_call event 永远不传给 ceoChat/employee chat 的 subscribers，
            // CEO chat 看不到执行步骤 (ChatBubble 的 effectiveSteps 永远 0)。
            //
            // 修法：listener 同步调（保证 tool_call event 立即传到 ChatBubble 渲染），
            // safetyInterceptor async 评估 verdict 后 mutate event.payload._safety 字段，
            // 后续 tool_result event 也能用 verdict 渲染"denied" badge。
            for (const listener of subscribers) {
              try {
                listener(data as unknown as AgentEvent);
              } catch (err) {
                console.warn('[gatewaySession] subscriber threw:', err);
              }
            }
            if (approvalGateEnabled) {
              // Gate owns prompting (approval_required 通道，执行前)。
              // 这里只做 classify-only 的 _safety badge——审计记录已由
              // handleApprovalRequired 写过，不再重复，也不再弹窗
              // （否则同一命令双弹窗竞态）。
              try {
                const verdict = classifyBashCommand(cmd);
                if (payload && typeof payload === 'object') {
                  (payload as Record<string, unknown>)._safety = {
                    decision: verdict.decision,
                    allowed: verdict.decision !== 'forbidden',
                    reason: verdict.justification,
                  };
                }
              } catch (err) {
                console.warn('[gatewaySession] safety classify threw:', err);
              }
            } else {
              // Legacy path（旧 sidecar / CLAWDAO_APPROVAL_GATE=0）：
              // async 追加 _safety verdict + 写 audit log（不阻塞渲染）。
              // 注意此路径的审批弹窗是事后的，挡不住已发生的执行。
              void safetyInterceptor.checkBash(cmd, sessionId, { alwaysApprove })
                .then((verdict) => {
                  if (payload && typeof payload === 'object') {
                    (payload as Record<string, unknown>)._safety = {
                      decision: verdict.decision,
                      allowed: verdict.allowed,
                      reason: verdict.reason,
                    };
                  }
                })
                .catch((err) => {
                  console.warn('[gatewaySession] safety check threw:', err);
                });
            }
            return;
          }
        }
        for (const listener of subscribers) {
          try {
            listener(data as unknown as AgentEvent);
          } catch (err) {
            console.warn('[gatewaySession] subscriber threw:', err);
          }
        }
      });
      // v1.0.30 — record THIS prompt's handle as the session's current
      // subscriber. The unsub block above only clears the slot when the
      // handle it owns is still the active one, so swapping here (rather
      // than only setting `myUnsub`) is what actually prevents each
      // turn from stacking another listener on the singleton.
      // ⭐ v1.0.36 / plan 137 —— 句柄现在是 `turnSub.release`（退订策略单一实现）。
      myUnsub = turnSub.release;
      unsubAgentEvents = myUnsub;

      // Step 2: POST the prompt (blocks until completion on the server)
      //
      // v1.0.30 — onion 收敛点。`PromptOptions.content: ContentBlock[]` 在
      // 这里拆成 sidecar wire format：`text` part 拼到 `prompt` 字段,
      // `image` part 走 `images: ImageContent[]` 字段（pi-coding-agent
      // SDK 的 `session.prompt(text, { images })` 接口强约束,详见
      // `pi-runtime.ts:1756-1758` 注释）。
      const contentBlocks = options?.content ?? [];
      const textParts: string[] = [];
      const imageBlocks: Array<{ type: 'image'; data: string; mimeType: string }> = [];
      for (const b of contentBlocks) {
        if (b.type === 'text') textParts.push(b.text);
        else imageBlocks.push({ type: 'image', data: b.data, mimeType: b.mimeType });
      }
      // ⭐⭐⭐ v1.0.34 / plan 105 —— **prompt 载荷封顶**（这是 FE → sidecar 的
      // **唯一出口** ⇒ CEO 路径与员工路径一次覆盖）。
      //
      // ⚠️⚠️ 真机 2026-11-10 10:22（`~/.clawdao/logs/agent-server.log`）：
      // ```
      // 10:23:19.765  POST /api/employee/6f0f0b76/prompt   promptChars=788833
      // ```
      // 用户只发了一张 **578 KB** 的图 + 两行文字 ⇒ 788,833 字符。
      // 差额来自「图片落盘失败 ⇒ base64 整段内联进正文」（578KB × 4/3 ≈ 771KB），
      // 而那张图**同时**又作为 **content block** 发了一遍 ⇒ **重复投递**。
      //
      // ⇒ 后果：sidecar 把这 788KB 写进会话 JSONL（实测 861KB 文件）
      //   ⇒ 之后每一轮的上下文都背着它；重复派发 × N ⇒ **卡死**。
      //
      // ⇒ 两道闸（都在 `applyPromptBudget` 里）：① 正文里的 data URL **剥掉**
      //   （图片本体走 content block 通道）；② 剩下的正文套一个**字符预算**
      //   （超了带标记截断，不静默丢）。
      const finalPrompt = applyPromptBudget(
        textParts.length > 0
          ? (text ? `${text}\n\n${textParts.join('\n\n')}` : textParts.join('\n\n'))
          : text,
      ).text;

      // v1.0.32 (plan 067) — transport swap: HTTP fetch → Tauri IPC.
      //
      // A CEO turn is a long agentic loop: one `session.prompt()` stays
      // open across dozens of tool round-trips. Measured real turn
      // times (2026-09-29): 101s / 217s / 359s / 468s / 566s, worst
      // ~9 min. WKWebView caps `fetch` at ~60s, so the renderer tore
      // down the socket while the sidecar kept working — surfacing as
      // `TypeError: Load failed` + a blank bubble on a turn that
      // actually succeeded server-side (`success:true`). Tauri IPC has
      // no request-duration ceiling, so the same request can stay open
      // as long as the task genuinely needs.
      //
      // The sidecar endpoint is unchanged; only the transport moves.
      // Cancelling is NOT done by aborting the IPC call (not abortable)
      // — `postCancel()` already calls `/api/cancel` server-side, which
      // is the path that actually stops the LLM loop.
      //
      // ⚠️ plan 065 Δ282 — 官方网关的**本轮**令牌，**在这里现取**
      // （不在 options 里预取，因为 options 是调用方在上一轮就构造好的，
      //   缓存它就等于把「每轮重取」这个承重性质做没了）。
      // ⭐ v1.0.33 / fix-37 —— 判据用**本轮生效的 pin**（不是会话创建时那个）：
      //   两者必须同源，否则「pin 指网关、令牌没带」⇒ 401（见 modelPin.ts）。
      const { modelProvider, modelName } = effectiveModelPin(options, {
        modelProvider: sessionModelProvider,
        modelName: sessionModelName,
      });
      const gatewayApiKey = modelProvider === OFFICIAL_GATEWAY_PROVIDER_ID
        ? await resolveOfficialGatewayChatApiKey()
        : undefined;
      // ⭐ v1.0.35 / plan 133 —— **本轮**的执行参数（能力 / 思考 / 浏览器 / 授权）。
      //   「本轮 ?? 会话级」的解析在 `agent-server-turn-options.ts`
      //   （⚠️ 会话按员工缓存 ⇒ 建会话时给的值会漏给下一轮 ⇒ 必须按轮覆盖）。
      const turnPrefs = resolveTurnRuntimePrefs(
        { capabilityIds, thinkingLevel, allowBrowser, allowComputerUse, alwaysApprove },
        options?.runtimePrefs,
      );
      const promptBody = JSON.stringify({
        sessionKey,
        // ⭐ v1.0.33 / fix-53 —— 让侧写建/续**同一个任务会话**。
        ...(taskSessionId ? { sessionId: taskSessionId } : {}),
        prompt: finalPrompt,
        systemPrompt,
        systemPromptOverride: options?.systemPromptOverride,
        // v1.0.27-pi bug 022 — forward the SDK's queue option so a
        // second prompt while the previous turn is still settling
        // doesn't get 500'd. See GatewayBusyError.
        ...(options?.streamingBehavior ? { streamingBehavior: options.streamingBehavior } : {}),
        // v1.0.30 — 拆分 ContentBlock[] 的 image part 到 sidecar 旁路。
        // 旁路是 pi-coding-agent SDK 接口要求（`session.prompt(text, { images })`）,
        // 不能删,但**只在此处**翻译一次,renderer 端其它调用点不直接碰。
        ...(imageBlocks.length > 0 ? { images: imageBlocks } : {}),
        tools,
        cwd,
        // Bug 004-006: forward the model pin so the sidecar can
        // bypass the SDK's empty-auth.json fallback chain.
        // ⭐ v1.0.33 / fix-37 —— 发的是**本轮生效的 pin**（本轮 ?? 会话创建时的）：
        //   模型改了就按轮收敛，不必重建会话（sidecar 的会话指纹不含模型）。
        ...(modelProvider && modelName ? { modelProvider, modelName } : {}),
        // Plan 037-B: resolvePinnedModel fallback (sync race window).
        ...(modelApi ? { modelApi } : {}),
        ...(modelBaseUrl ? { modelBaseUrl } : {}),
        // ⚠️ plan 065 Δ282 — 官方网关的**本轮**令牌。
        //
        //   为什么必须**现取**而不是启动时缓存一次：令牌随登录变化，
        //   而员工 session 长期缓存 ⇒ 缓存一次会在用户重新登录后一直用
        //   旧令牌 ⇒ 401 表现为「员工突然不干活」而不是「请重新登录」。
        //
        //   为什么只在 provider 是网关时取：其它 provider 的 key 在
        //   `auth.json`（用户自己配的），这里是第二套保管方式（ADR-045）。
        //
        //   为什么不让调用方传：见 `CreateAgentServerSessionOptions.apiKey`。
        ...(gatewayApiKey ? { apiKey: gatewayApiKey } : {}),
        // v1.0.27-pi follow-up — per-turn runtime prefs (能力/思考/浏览器/授权).
        // ⭐ v1.0.35 / plan 133 —— 字段由 `runtimePrefsBodyFields` 统一生成
        //   （「空值不落字段」的语义只有一处 ⇒ 改一次就够）。
        ...runtimePrefsBodyFields(turnPrefs),
        // ⭐⭐ v1.0.33 / fix-41 —— **用户禁用的技能**（UI 偏好状态）。
        //
        //   ⚠️ 为什么在**发送点**现算，而不是让调用方传进来：
        //     · 这个适配器是 FE → sidecar 的**唯一出口**（CEO 路径与员工路径
        //       都经它）⇒ 放在这里就**不可能漏掉某一条路径**
        //       （fix-38 的教训：「同一份真相源被漏掉一处」）；
        //     · 用户随时可以改启用/禁用 ⇒ 会话级缓存会**过期** ⇒ 发送时现取。
        //
        //   ⚠️ sidecar 侧据此从**按需层**（唯一预筛器）里排除 ⇒ 禁用 = 真的不出现。
        disabledSkillIds: getDisabledSkillIds(),
        ...issueTurnFields({ issueMode, issuePublicNo }), // ⭐ plan 126 W4：只带开关+编号（令牌由 sidecar 注入，见 agent-server-issue.ts）
      });

      let raw: string;
      try {
        raw = await invoke<string>('gateway_prompt', {
          path: `/api/employee/${employeeId}/prompt`,
          body: promptBody,
        });
      } catch (e) {
        // v1.0.27-pi bug 022 — keep the typed-error contract so call
        // sites can still retry with `streamingBehavior:'followUp'`
        // instead of dumping a raw "Gateway error" toast.
        const detail = e instanceof Error ? e.message : String(e);
        if (/Agent is already processing/i.test(detail)) {
          throw new GatewayBusyError(detail);
        }
        throw e;
      }

      // v1.0.32 (plan 067) — user pressed 停止 while we were waiting.
      // Under the old fetch transport `abortController.abort()` tore
      // the request down instantly; Tauri IPC is not abortable, so the
      // call only unwinds once the sidecar acknowledges `/api/cancel`
      // (2-5s). Surface a real AbortError so the caller's existing
      // isAbort branch paints "⏹ 已停止" instead of letting a late
      // empty/error reply render as a bogus bubble.
      if (aborted) {
        const abortErr = new Error('Fetch is aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      // Rust returns the raw JSON body; non-2xx already became an Err
      // formatted as `Gateway error: <status> — <body>`.
      let parsed: {
        success?: boolean;
        reply?: string;
        error?: string;
        execSteps?: Array<{ command: string; kind: string; output?: string; status: string; startedAt?: string }>;
      };
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(`Gateway error: malformed response (${String(raw).slice(0, 200)})`);
      }

      // v1.0.32 (plan 066) — the sidecar now reports provider failures
      // through `success:false` instead of a phantom success+empty
      // reply, so surface it rather than rendering a blank bubble.
      if (parsed.success === false) {
        throw new Error(parsed.error || 'Employee prompt failed');
      }

      const result = parsed;

      // v1.0.31 — instrument how long the prompt round-trip actually
      // took. Under the IPC transport this is no longer capped by
      // WKWebView, so the number is genuinely the task duration.
      console.log(
        `[gatewaySession] prompt resolved latency=${Date.now() - promptStart}ms ` +
          `sessionKey=${sessionKey} employeeId=${employeeId}`,
      );

      // ⭐ v1.0.36 / plan 137 —— 本轮**本地**已结束 ⇒ 兜底：万一回合终态没来，
      //   宽限到期后按同口径退订 ⇒ 连接不会因「回合结束」而常驻。
      turnSub?.settle();

      // Return the server-collected output text (matches promptEmployee pattern)
      return { reply: result.reply ?? '', execSteps: result.execSteps };
    } catch (err) {
      // On error: drop our subscription so a future retry on the
      // same topic opens a fresh EventSource (the old one might
      // be wedged on a half-replayed stream). Singleton still
      // works correctly because the close-on-last-unsub invariant
      // is the only thing that drives its teardown.
      //
      // Race-safe: use `myUnsub` (THIS prompt's handle) instead
      // of the session-scoped `unsubAgentEvents`. If a newer
      // prompt has already replaced it, only clear the global
      // when we're still pointing at it — otherwise we'd
      // accidentally zero out a live subscriber.
      if (myUnsub) {
        // ⭐ v1.0.36 / plan 137 —— 回合失败但**可能已派工** ⇒ 回报还得有人听 ⇒ 等回报再退。
        try { turnSub?.releaseWhenIdle(); } catch { /* best effort */ }
        if (unsubAgentEvents === myUnsub) unsubAgentEvents = null;
      }

      const message = err instanceof Error ? err.message : String(err);
      for (const listener of subscribers) {
        try {
          listener({
            type: 'error',
            timestamp: new Date().toISOString(),
            payload: { error: message },
          });
        } catch {
          // Ignore subscriber errors
        }
      }
      // v1.0.32 (plan 067) — the 10-minute hard-timeout re-throw and its
      // `finally { clearTimeout }` are gone with the timer itself; see the
      // note next to `promptStart`.
      throw err;
    }
  };

  /**
   * Subscribe to session events
   */
  const subscribe = (listener: (event: AgentEvent) => void): (() => void) => {
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  };

  /**
   * ponytail: shared abort path (plan 18 stage 1).
   *
   * Cancels BOTH sides of the chat turn so the in-flight LLM actually
   * stops — without server-side cancel, the FE abort was a UI flag only
   * and the model kept generating tokens server-side until the natural
   * finish (see "处理失败: Fetch is aborted" + 26s terminal capture).
   *
   * Order matters:
   *   1. POST /api/cancel with this session's own sessionKey — the
   *      server-side handler calls pi-runtime.cancelActivePrompt() which
   *      invokes the registered AbortController on the Pi SDK session.
   *      This is best-effort: if the sidecar is unreachable the FE
   *      abort below still tears down the local SSE stream.
   *   2. Flip `aborted` so the SSE callback stops dispatching events
   *      — otherwise the singleton's live channel would keep feeding
   *      tool events into a dead bubble.
   *   3. Abort the in-flight fetch + drop our singleton subscription.
   *      We DON'T close the EventSource itself (it's per-topic now);
   *      other panes on the same topic keep receiving events.
   */
  let aborted = false;
  /**
   * ⭐⭐⭐ v1.0.33 / fix-42 —— **记住第一次取消的结果**。
   *
   * ⚠️ 真机 2026-10-29 10:25:01：第二次点停止被说成「⚠️ 停止请求未送达」
   * 而后台其实**早就停了** ⇒ 纯误报。⇒ 第二次及以后**复述第一次的结果**。
   * （细节与决策点在 `sessionCancel.ts` 的 `createCancelOutcomeMemo`。）
   */
  const cancelMemo = createCancelOutcomeMemo();
  /**
   * ⭐ v1.0.33 / fix-32 W4 —— **如实回传「后台到底停没停」**。
   *
   * 实现搬到了 `sessionCancel.ts`（本文件原本已 781 行，硬门槛 800）。
   * 返回值语义见那里的 `AbortOutcome`：
   * - `true`  —— 后台确认中止了那个在跑的 prompt；
   * - `false` —— 后台**没有**运行中的 prompt（回合其实已经结束）；
   * - `null`  —— **不知道**（请求失败 / 响应体读不出来）⇒ 界面不许说成「已停」。
   */
  const postCancel = async (): Promise<boolean | null> =>
    await requestSessionCancel(sessionKey);
  const abort = async (): Promise<AbortOutcome> => {
    // ⭐ fix-42 —— 已经取消过 ⇒ **复述上次的结果**（不是「不知道」）。
    //    决策在纯函数 `cancelMemo.replay()` 里（唯一实现 ⇒ 可单测）。
    const replay = cancelMemo.replay();
    if (replay !== undefined) return { cancelled: replay };
    aborted = true;
    const cancelled = await postCancel();
    cancelMemo.remember(cancelled);
    abortController?.abort();
    // v1.0.29 (plan 045) — drop our subscription. The per-topic
    // singleton stays open for any other consumer on the same
    // topic; if we're the last one it closes naturally.
    if (unsubAgentEvents) {
      try { unsubAgentEvents(); } catch { /* best effort */ }
      unsubAgentEvents = null;
    }
    return { cancelled };
  };

  /**
   * Clean up the session
   */
  const dispose = (): void => {
    abort();
    subscribers.clear();
  };

  return {
    prompt,
    subscribe,
    abort,
    dispose,
  };
}

/** Create a session via the agent-server HTTP API (replaces createAgentSession in browser) */
export async function createEmployeeSessionViaAgentServer(
  options: CreateAgentServerSessionOptions,
): Promise<AgentServerSession> {
  return createAgentServerSession(options);
}

// ⭐ v1.0.33 / fix-41 —— CEO 会话创建已拆到 `./agent-server-ceo`。
//   原因：本文件撞了仓内的 **800 行硬门槛**（811 行）⇒ 仓内先例是拆分而非加豁免。
//   ⇒ 唯一生产调用方（`stage/services/ceo-chat-service.ts`）改为从新模块 import。
//   ⚠️ 这里**故意不 re-export**：那会形成循环 import（本文件要
//      `createAgentServerSession`，那边又要 re-export 本文件）。
