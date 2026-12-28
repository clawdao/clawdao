/**
 * IM Gateway Slice — ClawDao v2.6
 *
 * Redux state for IM Gateway sidecar management.
 * Tracks runtime status of each IM platform's sidecar process.
 */

import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke, listen, toDataArray, toDataObject } from '@/services/tauri';
import type { IMGatewayPlatform } from '@clawdao/shared-types';

import type { RootState } from './index';

// Re-defined here to avoid build dependency issues with shared-types
interface IMGatewayConfig {
  platform: string;
  enabled: boolean;
  credentials: Record<string, string>;
  dmPolicy: string;
  groupPolicy: string;
  allowFrom: string[];
  groupAllowFrom: string[];
  autoReply: boolean;
  mentionTrigger: boolean;
  advanced?: Record<string, unknown>;
  /** Employee/account identifier for multi-account per platform support */
  accountId?: string;
}

interface IMGatewayRuntimeStatus {
  platform: string;
  status: string;
  pid?: number;
  startedAt?: string;
  stoppedAt?: string;
  lastError?: string;
  accountInfo?: Record<string, unknown>;
  qrUrl?: string;
  loginStatus?: string;
  /** Employee/account identifier for multi-account per platform */
  accountId?: string;
}

// ── Types ──

export interface IMIncomingMessage {
  id: string;
  platform: string;
  conversationId: string;
  senderId: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
  receivedAt: number;
  /** Employee/account that owns this IM connection */
  accountId?: string;
}

/**
 * Outbound message (employee → IM user).
 *
 * Added in v1.0.29 to surface the reply pipeline in the IM settings
 * panel — previously only `messages` (inbound) was shown, so users
 * couldn't tell whether their employee's reply actually made it back
 * to WeChat Work / DingTalk / etc. We optimistically insert the entry
 * the moment the frontend calls `send()`, then `updateOutboundStatus`
 * patches it when the sidecar emits `im:reply:status` with
 * `status=sending|sent|failed|skipped`.
 */
export interface IMOutboundMessage {
  id: string;
  platform: string;
  conversationId: string;
  content: string;
  /**
   * Sidecar-reported status:
   *  - `sending`  — request dispatched to sidecar
   *  - `sent`     — sidecar confirmed delivery
   *  - `failed`   — retries exhausted (3 attempts in sidecar)
   *  - `skipped`  — sidecar rejected (missing conversationId, no adapter, etc.)
   */
  status: 'sending' | 'sent' | 'failed' | 'skipped';
  /** Frontend `Date.now()` when we asked the sidecar to send. */
  timestamp: number;
  /** Sidecar-confirmed send time, populated when status flips to `sent`. */
  sentAt?: number;
  /** Failure reason when status is `failed` / `skipped`. */
  error?: string;
  /** Employee/account that owns this IM connection */
  accountId?: string;
}

interface IMGatewayState {
  /** Runtime status per platform */
  statuses: Record<string, IMGatewayRuntimeStatus>;
  /** Whether any operation is in progress */
  loading: boolean;
  /** Last error message */
  error: string | null;
  /** Whether we're listening to Tauri events */
  listening: boolean;
  /** Recent incoming messages (for debug/display) */
  messages: IMIncomingMessage[];
  /** Outbound messages — replies the employee sent to IM users. */
  outbound: IMOutboundMessage[];
}

const initialState: IMGatewayState = {
  statuses: {},
  loading: false,
  error: null,
  listening: false,
  messages: [],
  outbound: [],
};

// ── Async Thunks ──

/** Start an IM Gateway sidecar */
export const startGateway = createAsyncThunk(
  'imGateway/start',
  async (config: IMGatewayConfig, { rejectWithValue }) => {
    try {
      const result = await invoke<IMGatewayRuntimeStatus>('im_gateway_start', { config });
      return result;
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

/** Stop an IM Gateway sidecar */
export const stopGateway = createAsyncThunk(
  'imGateway/stop',
  async ({ platform, accountId }: { platform: IMGatewayPlatform; accountId?: string }, { rejectWithValue }) => {
    try {
      await invoke('im_gateway_stop', { platform, account_id: accountId });
      return { platform, accountId };
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

/** Get status of a specific gateway */
export const getGatewayStatus = createAsyncThunk(
  'imGateway/getStatus',
  async ({ platform, accountId }: { platform: IMGatewayPlatform; accountId?: string }, { rejectWithValue }) => {
    try {
      const result = await invoke<unknown>('im_gateway_get_status', { platform, account_id: accountId });
      // ⭐ v1.0.34 fix-118 —— 浏览器形态下这是**原生专属**命令（查的是 Rust
      // 内存里的 IM 网关运行时）⇒ gateway 回 503 ⇒ `invoke()` 返回
      // 「不可用」哨兵（**对象**，不是状态）⇒ 归一成 `null`，
      // 否则哨兵会被存进 `state.statuses[key]` ⇒ 下游读 `status?.status`
      // 拿到 `undefined` ⇒ 把「浏览器形态没有这个运行时」显示成「状态异常」。
      return toDataObject<IMGatewayRuntimeStatus>(result);
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

/** List all gateway statuses */
export const listGatewayStatuses = createAsyncThunk(
  'imGateway/listStatuses',
  async (_, { rejectWithValue }) => {
    try {
      const result = await invoke<unknown>('im_gateway_list_statuses');
      // ⭐ v1.0.34 fix-118 —— 同上，但这条是**列表**：哨兵是**对象**不是数组
      // ⇒ 不归一的话，reducer 里 `for (const s of action.payload)` 直接抛
      // `TypeError: action.payload is not iterable`
      // （2026-11-13 用户实测：浏览器形态老板页一挂载就弹「未捕获异常」）。
      return toDataArray<IMGatewayRuntimeStatus>(result);
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

// ── Event Listener ──

let _unlistenStatus: (() => void) | null = null;
/**
 * ⭐ plan 098 W5 —— 引用计数。
 *
 * 现在有**两个**常驻消费者：ImSettingsTab 与老板页 ImStatusBar。
 * 旧实现「谁先 stop 谁就把监听拆了」⇒ 另一个消费者静默失去状态更新。
 */
let _listenerRefCount = 0;
let _listenPromise: Promise<void> | null = null;

/** Start listening to Tauri IM gateway status events */
export async function listenToGatewayEvents(
  dispatch: (action: unknown) => void,
  _getState?: () => RootState
) {
  _listenerRefCount += 1;
  if (_unlistenStatus) return;
  if (_listenPromise) return _listenPromise;

  _listenPromise = (async () => {

  const unlistenStatus = await listen<IMGatewayRuntimeStatus>('im:gateway:status', (event) => {
    console.log('[IM Gateway] Status event:', event.payload.platform, event.payload.status, event.payload.lastError ?? '');
    dispatch(imGatewaySlice.actions.updateStatus(event.payload));

    // v1.0.29 — if the sidecar transitions to `error` / `stopped`
    // (process crashed, startup timeout killed it, or user clicked
    // "停止 Gateway"), any optimistic outbound bubbles that are still
    // `sending` will NEVER get a reply status from the sidecar. Mark
    // them as `failed` here so the IM settings panel doesn't show
    // a permanent "⏳发送中" badge for messages the sidecar never
    // actually delivered.
    if (event.payload.status === 'error' || event.payload.status === 'stopped') {
      const reason =
        event.payload.status === 'error'
          ? `Sidecar 状态变为错误：${event.payload.lastError ?? '未知原因'}`
          : 'Sidecar 已停止';
      dispatch(imGatewaySlice.actions.failPendingOutbound({
        platform: event.payload.platform,
        accountId: event.payload.accountId,
        reason,
      }));
    }
  });

  // NOTE: im:incoming:message listener is now in agentRouter.ts (global singleton)
  // to avoid duplicate dispatch when ImSettingsTab mounts/unmounts.

  // Ponytail: surface sidecar stderr/stderr-out to the Renderer's
  // devtools. The hint message ("请查看终端日志 / stderr 输出来定位原因")
  // is meaningless to a user running the packaged `.app`, where stderr
  // never reaches a terminal — the real cause sits here instead.
  await listen<{ platform: string; level: string; message: string }>(
    'im:gateway:log',
    (event) => {
      console.debug(
        `[im-gateway-${event.payload.platform}-${event.payload.level}]`,
        event.payload.message
      );
    }
  );

    _unlistenStatus = unlistenStatus;
    dispatch(imGatewaySlice.actions.setListening(true) as unknown as { type: string; payload: boolean });
  })();

  try {
    await _listenPromise;
  } finally {
    _listenPromise = null;
  }
}

/** Stop listening to Tauri IM gateway status events (ref-counted). */
export function stopListeningToGatewayEvents() {
  _listenerRefCount = Math.max(0, _listenerRefCount - 1);
  if (_listenerRefCount > 0) return;
  if (_unlistenStatus) {
    _unlistenStatus();
    _unlistenStatus = null;
  }
}

// ── Slice ──

const imGatewaySlice = createSlice({
  name: 'imGateway',
  initialState,
  reducers: {
    updateStatus(state, action: PayloadAction<IMGatewayRuntimeStatus>) {
      const key = action.payload.accountId
        ? `${action.payload.accountId}-${action.payload.platform}`
        : action.payload.platform;
      state.statuses[key] = action.payload;
    },
    receiveMessage(state, action: PayloadAction<IMIncomingMessage>) {
      // Deduplicate by message id
      if (state.messages.some((m) => m.id === action.payload.id)) {
        return;
      }
      state.messages.unshift(action.payload);
      // Keep only last 100 messages to prevent memory bloat
      if (state.messages.length > 100) {
        state.messages = state.messages.slice(0, 100);
      }
    },
    /**
     * Optimistic insert: called from imRouter right before `send()`,
     * so the UI can show the outgoing bubble with status=`sending` before
     * the sidecar confirms. Dedup by `id` so re-renders don't double-insert.
     */
    addOutboundMessage(state, action: PayloadAction<IMOutboundMessage>) {
      if (state.outbound.some((m) => m.id === action.payload.id)) {
        return;
      }
      state.outbound.unshift(action.payload);
      if (state.outbound.length > 100) {
        state.outbound = state.outbound.slice(0, 100);
      }
    },
    /**
     * Patch an outbound message's status (sending → sent / failed / skipped).
     * The sidecar's `im:reply:status` payload doesn't carry our internal id
     * (only `platform` + `conversationId` + `status` + `reason`), so the
     * caller matches by `platform` + `conversationId` and patches the
     * most-recent matching `sending` entry.
     */
    updateOutboundStatus(
      state,
      action: PayloadAction<{
        platform: string;
        conversationId: string;
        status: IMOutboundMessage['status'];
        sentAt?: number;
        error?: string;
      }>,
    ) {
      const { platform, conversationId, status, sentAt, error } = action.payload;
      const target = state.outbound.find(
        (m) => m.platform === platform && m.conversationId === conversationId && m.status === 'sending',
      );
      if (target) {
        target.status = status;
        if (sentAt !== undefined) target.sentAt = sentAt;
        if (error !== undefined) target.error = error;
      }
    },
    /**
     * Mark every `sending` outbound for the given platform+account as
     * `failed`. Triggered when the IM gateway status flips to `error`
     * or `stopped` — at that point the sidecar is gone and the
     * per-message `im:reply:status` event will never arrive.
     *
     * Without this, the IM settings panel would show a permanent
     * "⏳发送中" badge for messages the sidecar never delivered
     * (which is misleading and contradicts the gateway's `error` /
     * `stopped` status).
     */
    failPendingOutbound(
      state,
      action: PayloadAction<{ platform: string; accountId?: string; reason: string }>,
    ) {
      const { platform, accountId, reason } = action.payload;
      for (const m of state.outbound) {
        if (m.status !== 'sending') continue;
        if (m.platform !== platform) continue;
        if (accountId !== undefined && m.accountId !== accountId) continue;
        m.status = 'failed';
        m.error = reason;
      }
    },
    clearMessages(state) {
      state.messages = [];
    },
    clearOutbound(state) {
      state.outbound = [];
    },
    setListening(state, action: PayloadAction<boolean>) {
      state.listening = action.payload;
    },
    clearError(state) {
      state.error = null;
    },
    resetStatuses(state) {
      state.statuses = {};
    },
  },
  extraReducers: (builder) => {
    // startGateway
    builder
      .addCase(startGateway.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(startGateway.fulfilled, (state, action) => {
        state.loading = false;
        const key = action.payload.accountId
          ? `${action.payload.accountId}-${action.payload.platform}`
          : action.payload.platform;
        state.statuses[key] = action.payload;
      })
      .addCase(startGateway.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      });

    // stopGateway
    builder
      .addCase(stopGateway.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(stopGateway.fulfilled, (state, action) => {
        state.loading = false;
        const { platform, accountId } = action.payload;
        const key = accountId ? `${accountId}-${platform}` : platform;
        if (state.statuses[key]) {
          state.statuses[key].status = 'stopped';
          state.statuses[key].pid = undefined;
        }
      })
      .addCase(stopGateway.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      });

    // getGatewayStatus
    builder.addCase(getGatewayStatus.fulfilled, (state, action) => {
      // ⭐ v1.0.34 fix-118 —— 归一**在 reducer 这一层也要做**：thunk 已经归一过，
      //   但 reducer 是「最后一道闸」—— 任何人都能 `dispatch(fulfilled(x))`，
      //   而 RTK **不保证** payload 与声明的类型一致（哨兵就是活生生的反例）。
      const status = toDataObject<IMGatewayRuntimeStatus>(action.payload);
      if (status) {
        const key = status.accountId
          ? `${status.accountId}-${status.platform}`
          : status.platform;
        state.statuses[key] = status;
      }
    });

    // listGatewayStatuses
    builder.addCase(listGatewayStatuses.fulfilled, (state, action) => {
      // ⭐ v1.0.34 fix-118 —— 同上：**绝不能**裸迭代 `action.payload`
      //   （哨兵是对象 ⇒ `TypeError: action.payload is not iterable`）。
      for (const status of toDataArray<IMGatewayRuntimeStatus>(action.payload)) {
        const key = status.accountId
          ? `${status.accountId}-${status.platform}`
          : status.platform;
        state.statuses[key] = status;
      }
    });
  },
});

export const { updateStatus, setListening, clearError, resetStatuses, receiveMessage, clearMessages, addOutboundMessage, updateOutboundStatus, clearOutbound, failPendingOutbound } = imGatewaySlice.actions;
export default imGatewaySlice.reducer;

// ── Selectors ──

export const selectGatewayStatus = (state: { imGateway: IMGatewayState }) => state.imGateway.statuses;

/** Get status for a specific account+platform (supports multi-account per platform) */
export const selectGatewayStatusForPlatform = (platform: string, accountId?: string) =>
  (state: { imGateway: IMGatewayState }) => {
    const key = accountId ? `${accountId}-${platform}` : platform;
    return state.imGateway.statuses[key];
  };

export const selectGatewayLoading = (state: { imGateway: IMGatewayState }) => state.imGateway.loading;
export const selectGatewayError = (state: { imGateway: IMGatewayState }) => state.imGateway.error;
export const selectGatewayListening = (state: { imGateway: IMGatewayState }) => state.imGateway.listening;
export const selectGatewayMessages = (state: { imGateway: IMGatewayState }) => state.imGateway.messages;
export const selectGatewayOutbound = (state: { imGateway: IMGatewayState }) => state.imGateway.outbound;
