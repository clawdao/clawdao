/**
 * LlmHandler — Handles LLM_FALLBACK intents.
 *
 * This is the only handler that makes network calls. It:
 *   1. Resolves an LLM config via resolveModelConfig()
 *   2. Calls the existing processUserInput() (the previous CEO service)
 *      to build a system prompt, invoke the LLM, and parse any
 *      <<tasks>> or <<switch>> tags from the response.
 *   3. Maps the CeoChatResult into a ClassifyIntentResult.
 *
 * processUserInput is marked @internal in ceo-chat-service.ts and should
 * only be called from this handler.
 */

import {
  resolveModelConfig,
  toProviderConfig,
} from '../../../services/llm';
import { processUserInput, buildCeoSystemPrompt } from '../ceo-chat-service';
import type { Handler, HandlerContext, ClassifyIntentResult } from '../intent-classifier';
import type { IntentResult } from '../../../orgs/director-core';
// v1.0.27-pi bug 022 — re-thrown through LlmHandler so the
// useCeoChat hook can catch it and retry with
// `streamingBehavior: 'followUp'` instead of swallowing the retry
// opportunity and showing a raw "处理失败" toast.
import { GatewayBusyError } from '../../../services/adapters/agent-server';
// onboarding (plan TBD) — when the failure is "no model / no API key"
// (the fresh-install case), surface the guided setup modal instead of
// the raw `Gateway error: 500 — No API key found ...` string.
//
// Δ177：`classifyGatewayError` 与 `isLlmConfigError` 在这里**曾经**是 import
// 却从不被调用（只出现在注释里）—— 死 import，最容易让人以为判定还在本文件。
// 判定已全部收敛到 `resolveChatFailure`。
import {
  promptLlmSetup,
  resolveChatFailure,
  extractGatewayErrorText,
} from '../../../services/llm/llmSetupPrompt';
import { diagnoseNoUsableModel } from '../../../services/llm/llmSetupDiagnose';
// Δ177：判定「这次失败该算在谁头上」需要 provider 身份。它复用官方网关模块里
//   **既有的** `isOfficialGatewayEntry`（同时认 providerId 与 id 两个标记）——
//   不新写一个：这里已经有一份更完备的判定，新写只会更差且多一个真相源。
//   依赖方向保持单向（官方网关模块 import `llmSetupPrompt`，反过来会成环）。
import { isOfficialGatewayEntry } from '../../../services/llm';
// plan 070 D1：官方网关「模型目录」真值闭环 —— 发送前校准 + 404 后自愈。
// 事故背景见该模块顶部注释（2026-10-18：平台换模型，客户端一直发旧模型）。
import {
  ensureOfficialGatewayCatalog,
  reconcilePinnedModel,
  isModelUnavailableFailure,
  shouldSelfHealModel,
} from '../../../services/llm/officialGatewayCatalog';

export class LlmHandler implements Handler {
  async handle(intent: IntentResult, context: HandlerContext): Promise<ClassifyIntentResult> {
    const { employees, ceo, modelState } = context;

    console.log('[LlmHandler] Processing intent:', intent.intentType);
    console.log('[LlmHandler] modelState.entries:', modelState.entries.length);
    console.log('[LlmHandler] activeModelIds:', modelState.activeModelIds);

    // Resolve model config through the unified fallback chain
    const resolved = resolveModelConfig('llm', { ceo, employees, modelState });

    if (!resolved) {
      // ⚠️ 2026-10-11：原来这里写死「还没有可用的模型，已为你打开登录 / 配置引导」，
      //   而用户**当前就是登录态**（余额、DAO 都读得到）⇒ 让已登录用户去登录。
      //   现在交给统一状态机（llmSetupPrompt::diagnoseNoUsableModel），
      //   它把「有没有条目 / 是不是官方算力挡的路 / 有没有额度 / 登录没登录」
      //   一次性判完，给出**具体缺什么**。两个界面共用同一个判据（§10）。
      const diagnosis = diagnoseNoUsableModel({
        entries: modelState.entries,
        activeModelIds: modelState.activeModelIds,
        loggedIn: context.loggedIn,
        balance: context.gatewayBalance,
        gatewaySyncReason: context.gatewaySyncReason,
      });
      console.log(
        '[LlmHandler] No model config resolved →', diagnosis.reason,
        JSON.stringify({
          loggedIn: context.loggedIn,
          gatewaySyncReason: context.gatewaySyncReason,
        }),
      );
      promptLlmSetup({ reason: diagnosis.reason });
      return {
        type: 'LLM_FALLBACK',
        params: intent.params,
        confidence: intent.confidence,
        reply: diagnosis.copy,
        llmCalled: false,
      };
    }

    console.log('[LlmHandler] Resolved model:', resolved.model, 'provider:', resolved.entry.name);

    const provider = toProviderConfig(resolved.entry);
    let model = resolved.model;
    /**
     * 平台换模型时给用户的那一行说明（plan 070）。
     * 空串 = 本轮没换过。刻意在**真的换了之后**才说话 ——
     * 每轮都喊一句「已切换」比不说更吵。
     */
    let modelNotice = '';

    // ── plan 070 D1：发送**前**按 TTL 校准目录 ────────────────────────────
    // 只对官方算力做：第三方 provider 的可用模型由用户自己在 ModelTab 配，
    // 平台没有一份「白名单真值」可以拿来校准，硬套只会把用户的自配模型换掉。
    if (shouldSelfHealModel(resolved.entry)) {
      const snapshot = await ensureOfficialGatewayCatalog();
      if (snapshot.ok) {
        const reconciled = reconcilePinnedModel(resolved.entry, snapshot.models, model);
        if (reconciled.switched) {
          console.warn(
            '[LlmHandler] official gateway model reconciled:',
            reconciled.from, '→', reconciled.to,
          );
          model = reconciled.model;
          modelNotice = `ℹ️ 平台已下线模型「${reconciled.from}」，已自动切换到「${reconciled.to}」。\n\n`;
        }
      } else if (snapshot.stale) {
        // ⚠️ 刻意**不阻断**本轮请求。目录陈旧只是「可能」有问题，
        //   而在这里拒绝发送会把一次网络抖动放大成官方算力整体不可用。
        //   真正的兜底在下面的 catch 里：真撞上 404 会自愈重试。
        console.warn('[LlmHandler] official gateway catalog stale:', snapshot.error);
      }
    }

    /**
     * 一次真实的模型调用。
     *
     * ⚠️ `buildCeoSystemPrompt` 刻意放在**里面**而不是提前算好：
     *   它会把 `model` 注入到 CEO 的系统提示（Plan 038 P2.5「你正在用哪个模型」）。
     *   提前算好再换模型 ⇒ CEO 会**嘴上说旧模型、实际跑新模型**，
     *   而这正是 657b23b2 那个「CEO 误报 DeepSeek」缺陷的同款形状。
     */
    const callLlm = async (modelId: string) => {
      const systemPrompt = await buildCeoSystemPrompt(employees, {
        provider: provider.name || provider.id,
        model: modelId,
      });
      console.log('[LlmHandler] Calling processUserInput with model:', modelId);
      return processUserInput(context.text, {
        messages: (context.messages || []).slice(-20),
        employees,
        provider,
        model: modelId,
        // Plan 044 (W1) — carry the desktop session id so `update_plan`
        // tool results can mirror into planSlice under the chat's key.
        sessionId: context.sessionId,
        // ⭐⭐⭐ v1.0.36 / plan 145 —— 「按会话自己的绑定解析工作目录」。
        //   只有**后台唤醒**（回合发往非当前会话）才为 true。
        ...(context.preferSessionProject
          ? { preferSessionProject: true }
          : {}),
        // Plan 037-B — forward the resolved entry's protocol/baseUrl so
        // the sidecar's resolvePinnedModel fallback can synthesize a
        // model when the providers/sync push hasn't landed yet.
        modelApi: resolved.entry.api,
        modelBaseUrl: resolved.entry.baseUrl,
        systemPrompt,
        /**
         * v2.16 — pipe user-uploaded attachments through to the
         * multimodal chat call so the LLM can see images / read
         * document content the user attached to this turn.
         */
        attachments: context.attachments,
        /**
         * v2.18 — forward user-pinned skills so processUserInput
         * can pre-execute them (web-search / datetime-tool) and
         * inject the real tool result into the LLM context.
         */
        selectedSkillIds: context.selectedSkillIds,
        // v1.0.27-pi follow-up — per-turn runtime prefs (思考/授权/浏览器).
        thinkingLevel: context.thinkingLevel,
        allowBrowser: context.allowBrowser,
        allowComputerUse: context.allowComputerUse,
        alwaysApprove: context.alwaysApprove,
        // v1.0.32 — forward the entire event-callback bag instead
        // of three independent fields. The new subscription gate
        // in `processUserInput` (`events.onStep || events.onExecEvent
        // || events.onEvent`) is union, not conjunction — so just
        // forwarding `events` wholesale preserves whatever
        // combination the upstream caller chose. See
        // `services/im/ceoSessionEvents.ts` for the design.
        events: context.events,
      });
    };

    try {
      let result: Awaited<ReturnType<typeof callLlm>>;
      try {
        result = await callLlm(model);
      } catch (firstErr: unknown) {
        // ── plan 070 D1：**反应式**自愈 ──────────────────────────────────
        // 发送前校准只是「大概率不会走到这里」。走到这里说明目录是
        // 刚刚变的（TTL 窗口内），或者那一刻网络不通。
        // 此时**强制**重拉一次（有服务端回来的可用清单就用它，没有就
        // 拿实时目录），换模型后**重试一次**。
        //
        // ⚠️ 为什么重试是**免费**的：404 / 403 都发生在
        //   `consumption.record()` **之前**（`controller/platform/openaiCompat.js`
        //   的模型解析与白名单闸门都在进厂商之前），账本上根本没有这一行
        //   ⇒ 不存在双扣。所以这里**不需要**复用幂等键
        //   （plan 070 §2.3 早先写的「复用同一枚键」是多余的，已更正）。
        //
        // ⚠️ 为什么只重试一次：第二次还失败说明不是「模型名不对」，
        //   而是别的原因（额度 / 网关 / 厂商）—— 再试第三次只是把
        //   一个可诊断的失败拖成一个慢速失败。
        const canSelfHeal =
          shouldSelfHealModel(resolved.entry) && isModelUnavailableFailure(firstErr);
        if (!canSelfHeal) throw firstErr;

        console.warn('[LlmHandler] model unavailable — forcing catalog refresh to self-heal');
        const snapshot = await ensureOfficialGatewayCatalog({ force: true });
        const reconciled = reconcilePinnedModel(resolved.entry, snapshot.models, model);
        if (!reconciled.switched) throw firstErr;

        model = reconciled.model;
        modelNotice = `ℹ️ 平台已下线模型「${reconciled.from}」，已自动切换到「${reconciled.to}」。\n\n`;
        result = await callLlm(model);
      }

      console.log('[LlmHandler] processUserInput result:', result.reply?.slice(0, 100));

      return {
        type: 'LLM_FALLBACK',
        params: intent.params,
        confidence: intent.confidence,
        reply: modelNotice ? `${modelNotice}${result.reply ?? ''}` : result.reply,
        // ⭐ v1.0.33 / fix-39 —— 不再透传 tasks / delegations / escalations。
        //   那三个字段是「CEO 派工的前端链路」的产物 ⇒ 透传它们就等于
        //   「CEO 有两套派工机制」⇒ 派工只走 sidecar 原生 `dispatch_to_employee`。
        command: result.command,
        scheduledTasks: result.scheduledTasks,
        llmCalled: true,
      };
    } catch (err: any) {
      // v1.0.27-pi bug 022 — propagate GatewayBusyError up so the
      // caller (useCeoChat.send) can catch it and retry with
      // `streamingBehavior: 'followUp'`. Swallowing it here would
      // leave the user staring at a "处理失败: Gateway error..."
      // toast even though the SDK has a clean recovery path.
      if (err instanceof GatewayBusyError) {
        console.warn('[LlmHandler] propagating GatewayBusyError for upstream followUp retry');
        throw err;
      }
      // v1.0.27-pi bug 022 — same family of issues for cancellation.
      // When the user clicks 停止, the FE's `abortController.abort()`
      // tears down the in-flight fetch. The browser then throws a
      // typed `AbortError` (or a wrapped `TypeError: Fetch is
      // aborted` in some Chrome paths). Without re-throwing here,
      // this catch swallows the abort into a `处理失败: Fetch is
      // aborted` reply, which useCeoChat then renders as the
      // LLM's response — so the user sees a red error bubble even
      // though they explicitly cancelled. Re-throw so useCeoChat's
      // existing wasAborted detection can paint "⏹ 已停止" instead.
      // ⚠️⚠️ plan 070 D2：下面两行曾经读 `err?.message`。而**这一层拿到的
      //   常常根本不是 Error 对象**：
      //     ddn-hub 404 → sidecar 包成 "LLM 请求失败: 404: {...}"
      //       → `gateway_prompt: Result<String,String>` ⇒ Tauri 把 Err
      //         序列化成**纯字符串** ⇒ `err.message` 恒为 undefined
      //   ⇒ `resolveChatFailure(undefined)` ⇒ 用户看到「处理失败: 未知错误」，
      //   而控制台里那句带完整模型名的原文就在同一行上方（2026-10-18 实测）。
      //
      //   判据：Chrome 控制台打印纯字符串时会加 `- "` 前缀 ——
      //   截图里 `[LlmHandler] Error: - "Gateway error: 500 …"` 就是它。
      //   `extractGatewayErrorText`（本仓早就为这个契约写的）才是形态无关的读法。
      const errMessage = extractGatewayErrorText(err);
      const errName = String((err as { name?: unknown })?.name ?? '');
      const isAbort =
        err?.name === 'AbortError' ||
        err?.code === 'ABORT_ERR' ||
        err?.cause?.name === 'AbortError' ||
        /\babort(ed)?\b/i.test(errMessage) ||
        /\babort(ed)?\b/i.test(errName) ||
        // ponytail: Chrome's user-abort fetch failure has neither
        // "abort" in message nor AbortError as name — it's a
        // `TypeError: Failed to fetch`. Catch by name + message.
        (err?.name === 'TypeError' &&
          /\b(failed to fetch|networkerror|fetch is aborted)\b/i.test(errMessage));
      if (isAbort) {
        console.warn('[LlmHandler] propagating abort for upstream ⏹ 已停止 display');
        throw err;
      }
      console.error('[LlmHandler] Error:', err);
      // v1.0.32 / plan 065 Δ20 + Δ65：网关失败统一走 `resolveGatewayFailure`。
      //
      // ⚠️ Δ65 之前这里是**第三份**独立判定（`classifyGatewayError` +
      //   `isLlmConfigError`、兜底 `'no-api-key'`），与 SessionPanel / useCeoChat
      //   那两份各不一致。最直接的后果：**网关 5xx 不被识别** —— 它两份都认不出，
      //   于是落进下面的 `处理失败: <原始报错>`，用户看到的是一串技术文本，
      //   而不是「平台侧临时问题，你的设置完全正常」。
      //   另有一处本地抄的气泡文案副本（改共享表时它不会跟着变）。
      //
      // ⚠️ Δ177：这里此前**无条件**套官方算力文案，而 `resolved` 决定的是
      //   「用户自选的那一条」—— 官方算力条目与用户自己的 Key 是
      //   `modelState.entries` 里的**平级项**。于是一个用自己 OpenAI Key 的
      //   用户，Key 的额度耗尽时看到的是「⚠️ 官方算力已用完」并被弹去充算力。
      //   探针实测：自有 Key 的 5 种真实报错**全部**命中这个误归属。
      //   `resolved` 在上面（try 之前）声明，catch 里可见 ⇒ 归因是查得到的，
      //   之前只是没查。
      const failure = resolveChatFailure(
        err,
        isOfficialGatewayEntry(resolved.entry) ? 'official-gateway' : 'other-provider',
      );
      if (failure.isGuided) promptLlmSetup({ reason: failure.reason });
      return {
        type: 'LLM_FALLBACK',
        params: intent.params,
        confidence: intent.confidence,
        reply: failure.copy,
        llmCalled: false,
      };
    }
  }
}
