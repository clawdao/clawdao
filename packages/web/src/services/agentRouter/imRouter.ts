/**
 * imRouter — listens for IM incoming messages and routes them to the
 * correct Session (CEO Chat or per-employee IM Session).
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出 IM 监听 + routeToImSession）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Routing priority:
 *  1. msg.accountId → exact employee match (if any)
 *  2. activeEmployee fallback
 *  3. CEO/director employee
 *  4. First non-CEO employee
 *  5. Retry after 2s if employee roster was empty
 */
import { listen } from '@/services/tauri';
import { store } from '../../store';
import {
  addUserMessage,
} from '../../store/slices/ceoChat.slice';
import {
  addMessage,
  findOrCreateImSession,
  persistMessage,
} from '../../store/sessionSlice';
import {
  receiveMessage,
  updateOutboundStatus,
} from '../../store/imGatewaySlice';
import { handleImSessionResponse } from '../imSessionService';
import { runCeoChatResponse } from './ceoChatRouter';
import { getPlatformDisplayName, getPlatformIcon } from '../im/platformMeta';
import type { Employee } from '@clawdao/shared-types';
import {
  IM_MESSAGE_DEDUP_MS,
  type RouterContext,
} from './types';

const SLOTS = {
  IM_INCOMING: 'im-incoming',
  IM_REPLY_STATUS: 'im-reply-status',
} as const;

interface IncomingImMessage {
  messageId?: string;
  platform?: string;
  conversationId?: string;
  senderId?: string;
  content?: string;
  chatType?: 'direct' | 'group';
  timestamp?: number;
  accountId?: string;
}

interface NormalizedImMessage {
  id: string;
  platform: string;
  conversationId: string;
  senderId: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
  receivedAt: number;
  accountId?: string;
}

/**
 * Build the structured `source` payload that travels alongside
 * any user message originating from an IM platform. Two call sites:
 *   - `routeToImSession` (non-CEO path) — attached to the
 *     `SessionMessage` for the regular SessionPanel.
 *   - `dispatchMessage` (CEO path) — attached to the
 *     `CeoChatMessage` for the CEO chat surface.
 *
 * `platformName` / `icon` are resolved eagerly so a session
 * replayed after `IM_PLATFORM_CONFIGS` was renamed still shows
 * the human-readable label that was in effect when the message
 * arrived, instead of falling back to the raw id at render
 * time. Same shape on both surfaces — single source of truth
 * (§10 单一机制) for "where did this message come from".
 */
function buildImSource(msg: NormalizedImMessage) {
  return {
    platform: msg.platform,
    platformName: getPlatformDisplayName(msg.platform),
    icon: getPlatformIcon(msg.platform),
    senderId: msg.senderId,
  };
}

function normalize(d: IncomingImMessage): NormalizedImMessage {
  return {
    id: d.messageId || `im-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    platform: d.platform || 'unknown',
    conversationId: d.conversationId || 'unknown',
    senderId: d.senderId || 'unknown',
    content: d.content || '',
    chatType: d.chatType || 'direct',
    timestamp: d.timestamp || Date.now(),
    receivedAt: Date.now(),
    accountId: d.accountId,
  };
}

function pickTargetEmployee(msg: NormalizedImMessage): {
  target?: Employee;
  ceo?: Employee;
  reason: 'msg-account' | 'active' | 'ceo-fallback' | 'none';
} {
  const state = store.getState() as {
    employee: {
      activeEmployeeId: string | null;
      items: Employee[];
    };
  };
  const items = state.employee.items;
  const ceo = items.find((e) => e.role === 'director' || e.title?.toLowerCase().includes('ceo'));

  if (msg.accountId) {
    const match = items.find((e) => e.id === msg.accountId);
    if (match) return { target: match, ceo, reason: 'msg-account' };
  }
  const active = items.find((e) => e.id === state.employee.activeEmployeeId);
  if (active) return { target: active, ceo, reason: 'active' };
  return { ceo, reason: ceo ? 'ceo-fallback' : 'none' };
}

async function routeToImSession(
  msg: NormalizedImMessage,
  employee: Employee,
): Promise<void> {
  try {
    console.log('[AgentRouter:imRouter] routeToImSession started for employee:', employee.name, 'msg:', msg.content.slice(0, 50));

    const result = await store.dispatch(
      findOrCreateImSession({
        conversationId: msg.conversationId,
        platform: msg.platform,
        employeeName: employee.name,
        employeeId: employee.id,
        agentIds: employee.agentId ? [employee.agentId] : [],
      }),
    );

    if (!result.payload || (result as { error?: unknown }).error) {
      const errMsg = (result as { error?: { message?: string } }).error?.message || 'Failed to create IM session';
      throw new Error(errMsg);
    }

    const session = result.payload as { id: string; messages: unknown[] };
    console.log('[AgentRouter:imRouter] IM Session ready:', session.id, 'messages:', session.messages?.length);

    const userMsg = {
      id: msg.id,
      role: 'user' as const,
      agentId: msg.platform,
      // v1.0.31 — `agentName` is what the agent (agent-bubble) row
      // shows in the chat. For an IM-originated user message the
      // "agent" is the human on the other end of the chat, so we
      // label the bubble with the IM sender (rather than the platform
      // id, which used to render as the cryptic "wechat-work (zzw)").
      // The platform id is preserved on `source.platform` so the
      // "来自：xxx" label and any platform-keyed logic still work.
      agentName: msg.senderId,
      content: msg.content,
      timestamp: new Date(msg.timestamp).toISOString(),
      // v1.0.31 — IM-source metadata so SessionPanel can render
      // "来自：飞书" / "🟢 来自：企业微信" above the bubble. See
      // SessionMessage.source in sessionSlice.ts. Built via the
      // shared `buildImSource` helper so the CEO chat and the
      // regular SessionPanel see byte-identical source objects.
      source: buildImSource(msg),
    };
    store.dispatch(addMessage({ sessionId: session.id, message: userMsg }));
    store.dispatch(persistMessage({ sessionId: session.id, message: userMsg }));

    await handleImSessionResponse(msg.content, {
      sessionId: session.id,
      conversationId: msg.conversationId,
      platform: msg.platform,
      employee,
      // plan 098 W3 — 多账号同平台时，回复只由对应网关实例发送。
      accountId: msg.accountId,
    }, session.messages as Parameters<typeof handleImSessionResponse>[2]);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '未知错误';
    console.error('[AgentRouter:imRouter] Failed to route IM message to Session:', err);
    try {
      await (context_service_sendEvent())(msg.conversationId, msg.platform, `❌ 处理失败: ${errMsg}`);
    } catch (sendErr) {
      console.error('[AgentRouter:imRouter] Failed to send error reply to IM:', sendErr);
    }
  }
}

// Indirection: bridges can't easily access the service singleton here
// without a circular import.  We expose this through RouterContext.
let _sendEventFallback: ((conversationId: string, platform: string, content: string) => Promise<void>) | null = null;
function context_service_sendEvent() {
  return async (conversationId: string, platform: string, content: string) => {
    if (_sendEventFallback) {
      return _sendEventFallback(conversationId, platform, content);
    }
    throw new Error('IM Router sendEvent not initialised');
  };
}

/**
 * Bind a fallback sendEvent so the imRouter can report errors back to IM
 * platforms without depending on the AgentRouterService class directly.
 */
export function bindImRouterSendEvent(
  fn: (conversationId: string, platform: string, content: string) => Promise<void>,
): void {
  _sendEventFallback = fn;
}

async function dispatchMessage(msg: NormalizedImMessage, context: RouterContext): Promise<void> {
  store.dispatch(receiveMessage(msg));

  const { target, ceo, reason } = pickTargetEmployee(msg);
  console.log('[AgentRouter:imRouter] Routing decision:', {
    reason,
    targetName: target?.name,
    ceoName: ceo?.name,
  });

  if (target && (target.role === 'director' || target.title?.toLowerCase().includes('ceo'))) {
    // v1.0.31 — pass `source` to addUserMessage so the CEO chat
    // bubble can render "🟢 来自：企业微信 · zzw" above the
    // user message. Without this, IM-originated CEO messages
    // were indistinguishable from local-typed input.
    store.dispatch(addUserMessage(msg.content, undefined, buildImSource(msg)));
    // v1.0.27-pi IM fix — CEO 回复此前只进本地 store，从未发回 IM。
    // v1.0.29 — runCeoChatResponse owns the IM-side start/finish stream.
    // ⭐ plan 098 W2 —— 乐观 outbound 气泡改由 `sendTracked()` 在**发送前**
    //   插入；这里不再补（补在 await 之后会晚于 sidecar 的 sent 状态 ⇒
    //   永久「⏳发送中」）。
    await runCeoChatResponse(msg.content, msg.conversationId, msg.platform, msg.accountId);
    return;
  }
  if (target) {
    await routeToImSession(msg, target);
    return;
  }
  if (ceo) {
    store.dispatch(addUserMessage(msg.content, undefined, buildImSource(msg)));
    // See the comment in the CEO-target branch above — runCeoChatResponse
    // owns both the stream and the optimistic outbound tracking.
    await runCeoChatResponse(msg.content, msg.conversationId, msg.platform, msg.accountId);
    return;
  }
  // No target/CEO → try first employee, or retry after 2s
  const first = (store.getState() as { employee: { items: Employee[] } }).employee.items[0];
  if (first) {
    await routeToImSession(msg, first);
    return;
  }
  console.warn('[AgentRouter:imRouter] Employee roster empty, retrying routing in 2s...');
  setTimeout(() => {
    const retryEmp = (store.getState() as { employee: { items: Employee[] } }).employee.items[0];
    if (retryEmp) {
      routeToImSession(msg, retryEmp).catch((err) => {
        console.error('[AgentRouter:imRouter] Retry IM Session routing failed:', err);
      });
    } else {
      console.warn('[AgentRouter:imRouter] Retry failed — still no employee found');
    }
  }, 2000);
}

/**
 * Start listening for `im:incoming:message` and `im:reply:status` events.
 */
export async function startImListeners(context: RouterContext): Promise<void> {
  try {
    const unlisten = await listen<{ type: string; data?: IncomingImMessage }>('im:incoming:message', async (ev) => {
      const payload = ev.payload;
      if (payload.type !== 'im:incoming:message' || !payload.data) return;
      const msg = normalize(payload.data);

      // Dedup within 10s window
      const now = Date.now();
      const lastTime = context.lastImMessageIds.get(msg.id);
      if (lastTime && now - lastTime < IM_MESSAGE_DEDUP_MS) {
        console.log('[AgentRouter:imRouter] Skipping duplicate IM message:', msg.id);
        return;
      }
      context.lastImMessageIds.set(msg.id, now);

      await dispatchMessage(msg, context);
    });
    context.unlisten.set(SLOTS.IM_INCOMING, unlisten);
  } catch (e) {
    console.warn('[AgentRouter:imRouter] Failed to listen to IM events:', e);
  }

  try {
    const unlistenStatus = await listen<{ type: string; data?: Record<string, unknown> }>('im:reply:status', (ev) => {
      const data = (ev.payload?.data || ev.payload) as {
        platform?: string;
        conversationId?: string;
        status?: 'sending' | 'sent' | 'failed' | 'skipped';
        reason?: string;
      };
      console.log('[AgentRouter:imRouter] IM reply status:', JSON.stringify(data));
      // v1.0.29 — patch the optimistic outbound bubble so the IM settings
      // panel reflects the real send result. We only update entries that
      // are still `sending` (the find() in the reducer enforces that),
      // so a late-arriving `sent` doesn't overwrite a later `failed` etc.
      if (data?.platform && data?.conversationId && data?.status) {
        const patch: Parameters<typeof updateOutboundStatus>[0] = {
          platform: data.platform,
          conversationId: data.conversationId,
          status: data.status,
        };
        if (data.status === 'sent') patch.sentAt = Date.now();
        if (data.reason) patch.error = data.reason;
        store.dispatch(updateOutboundStatus(patch));
      }
    });
    context.unlisten.set(SLOTS.IM_REPLY_STATUS, unlistenStatus);
  } catch (e) {
    console.warn('[AgentRouter:imRouter] Failed to listen to IM reply status:', e);
  }
}
