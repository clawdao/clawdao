import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
// ponytail: plan 18 stage 4 — session IO used to go through a
// hand-written JSONL parser (`services/pi/sessionJsonl.ts`, now
// deleted). All disk reads/writes now proxy `SessionManager` over HTTP
// via the sidecar, so two writers can't corrupt the file.
import {
  appendSessionMessage,
  deleteSessionOnDisk,
  listSessions,
} from '../services/http/gatewayService';
import type { SessionListItem } from '../services/http/gatewayService';
import type { PersistedAvatarType } from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
import { stripAllInjectedBlocks } from '../services/chat/injectedBlocks';
// ⭐ v1.0.39 —— CEO 会话的 key 前缀（员工侧列表要按它排除 CEO 会话）。
import { LEGACY_CEO_PREFIX } from '../services/session/sessionIdentity';
import { createInFlightOnce } from '../services/async/inFlightOnce';
// ⭐ v1.0.39 —— 会话列表的合并语义（纯函数，规则见该模块文件头）。
import { mergeSessionList } from './sessionListMerge';
import type { ExecStep } from '../services/chat/types';
import type { ModelState } from './modelSlice';
import { resolveLlmCredentials } from '../services/memory/llmCredentials';
import type { RootState } from './index';
import type { Attachment } from '../hooks/useAttachmentPicker';

export interface SessionMessage {
  id: string;
  role: 'user' | 'agent' | 'system' | 'tool';
  agentId?: string;
  agentName?: string;
  content: string;
  timestamp: string;
  /** Message status for tracking agent response lifecycle */
  status?: 'thinking' | 'completed' | 'failed';
  /**
   * v1.0.27-pi plan 19 stage 2 — non-overriding stop marker. Set when
   * the user clicks 停止 mid-turn. <ChatBubble /> renders the footnote
   * beneath the body without touching `content`. Pre-fix behaviour
   * PATCHed `content: '⏹ 已停止'` and clobbered the already-streamed
   * reply — see <StopFootnote /> for the rationale.
   */
  stoppedAt?: string;
  /**
   * plan 065 Δ237 决定 ⑥ —— 写下 `stoppedAt` 那一刻**本次实际使用的
   * LLM entry id**。官方网关下厂商照跑完、账本全额落账（Δ227 实测）⇒
   * UI 要告知；自有 Key 下 abort 真生效 ⇒ 不告知。
   *
   * ⭐ 不能读全局开关（`model.activeModelIds.llm` 是**全局**真值）：
   *   多员工 / 按会话绑定下会与本次实际路由不符 ⇒ 对没花钱的那次谎报收费。
   * ⚠️ 老消息没有该字段 ⇒ **不显示告知**（把「不知道」说成「要收费」是 D1 违规）。
   */
  stoppedViaEntryId?: string;
  /**
   * v1.0.28-pi plan 20 stage 6 — attachments staged alongside the
   * user message. Same shape as `CeoChatMessage.attachments` (now an
   * alias of the canonical `Attachment` in `useAttachmentPicker.ts`).
   * Optional, persisted via IndexedDB only — `appendSessionMessage`
   * does NOT carry them to the sidecar JSONL.
   */
  attachments?: Attachment[];
  /**
   * v1.0.31 — inbound IM source metadata. Set on `role: 'user'`
   * messages that originated from an IM platform (WeChat Work /
   * Feishu / DingTalk / etc.), so the SessionPanel can render a
   * "来自：飞书" label above the bubble and the user can tell
   * local-typed input apart from remote IM traffic.
   *
   * Not persisted via `appendSessionMessage` — `source` is a UI
   * affordance and is rebuilt on session reload from the active
   * `Session.platform` binding (see `findOrCreateImSession`). Storing
   * the whole `source` object in the JSONL would duplicate the
   * `Session.platform` / `Session.conversationId` columns and risk
   * drift between session-level and message-level platform labels.
   */
  source?: {
    platform: string;
    platformName: string;
    icon?: string;
    senderId: string;
    senderName?: string;
  };
  /** Tool-call metadata (only set when role === 'tool'). v2.16 — self-evolution. */
  toolCall?: {
    /** Name of the tool being invoked, e.g. "web_search", "kb_search" */
    name: string;
    /** Tool parameters as JSON string (e.g. '{"query": "北京天气"}') */
    parameters?: string;
    /** Tool execution result (filled when the SDK returns tool_result) */
    result?: string;
    /** Whether the call succeeded */
    success?: boolean;
    /** Duration in ms (if known) */
    durationMs?: number;
  };
}

export interface RetrievedChunkMeta {
  index: number;
  source: string;
  content: string;
}

export interface Session {
  id: string;
  title: string;
  agentIds: string[];
  messages: SessionMessage[];
  characterId: string | null;
  /** ⚠️ 会话文件是持久化的 ⇒ 老会话里可能仍是 'vrm' / 'live2d'，用前走 normalizeAvatarType()。 */
  avatarType: PersistedAvatarType | null;
  avatarModelUrl: string | null;
  knowledgeBaseIds?: string[];
  lastRetrievedChunks?: RetrievedChunkMeta[];
  createdAt: string;
  updatedAt: string;

  /**
   * ⭐ v1.0.36 / plan 140 —— **列表元数据**（不拉正文也能拿到的那部分）。
   *
   * ## 为什么要有
   *
   * W2（惰性水合）之后，启动期**不再**把每个会话的正文拉一遍
   * ⇒ 侧栏标题 / 项目副标题 / 归档消息数**不能**再从 `messages` 里算
   * ⇒ 必须有一份「不依赖正文」的等价信号。
   *
   * · `messageCount` —— 磁盘上的消息条数（`/api/sessions` 的行自带）；
   * · `firstMessage` —— 第一条**用户**消息（`title` 的兜底来源，
   *   也是「这个会话有没有用户消息」的判据）。
   *
   * ⚠️ 正文被水合后，这两个字段**仍然保留**（它们是磁盘事实，不随正文变化）。
   */
  messageCount?: number;
  firstMessage?: string;

  // ── IM Session binding (memory-only, not persisted to DB) ──
  /** Bound IM conversation ID for reply routing */
  conversationId?: string | null;
  /** IM platform identifier (e.g. 'wechat', 'feishu') */
  platform?: string | null;
  /** Employee ID assigned to handle this conversation */
  employeeId?: string | null;
  /** Artifact file paths associated with this session (Phase 2) */
  artifactFilePaths?: string[];

  // ── Skill binding ──
  /** Enabled skill IDs for this session */
  skillIds?: string[];
  /** Enabled MCP server IDs for this session */
  mcpServerIds?: string[];

  /**
   * P0 #1 review-followup — last time memory extraction ran for this session.
   * Used by `switchActiveSession` to debounce re-extraction when the user
   * tabs back and forth, and by the Pi Gateway sweep (P0 #1 branch C) to
   * find sessions that have new messages since the last extraction.
   */
  /** 👉 关联的项目 ID（v1.0.23+ 项目 Tab 重构）*/
  projectId?: string | null;

  /**
   * v1.0.28 bug 026 — 「已归档」标记。true = session 仍然在
   * IndexedDB / Redux state 里（数据保留、可恢复），但侧栏把它
   * 移到独立的「已归档」折叠区，不参与置顶 / 应用 / 任务 主分组
   * 的 useMemo 计算。设置时机：useSessionMeta 检测到 orphan
   * session（projectId 指向已删除 / 已归档的 project）时自动打
   * 标，避免大量孤儿 session 让侧栏重新渲染时卡顿。
   *
   * 保留 projectId 是有意为之：恢复时直接把 archived 置回 false
   * 即可回到原项目分组，不需要重新建 binding。如果原项目真的不
   * 存在了，resolveSessionCwd 会回退到默认 workspace。
   */
  archived?: boolean;

  lastExtractedAt?: string;

  // ── v1.0.27 — Per-session state overrides ──────────────────────────
  /**
   * Chat-params override for this session only (top_p / temperature /
   * reasoning.* / thinking.* / vendor-private).
   *
   * ⚠️⚠️ Δ183：**本字段当前是「只写不读」的** —— 上面那句
   *   「beats character-level (L2) in resolveChatParams」**是假的**。
   *   实测（全仓扫描，守卫见 `store/__tests__/perSessionOverrideWiring.test.ts`）：
   *     · `resolveChatParams` 的 L4（第 4 个）参数**有实现、有 12 条用例**，
   *       但**唯一的生产调用方 `client.ts::buildRequest` 只传 3 个参数**
   *       ⇒ L4 没有任何喂入点；
   *     · `setSessionChatParamsOverride` 有 reducer、有导出，**从未被 dispatch**；
   *     · 本字段的标识符在 `store/` 之外**只出现在两处注释里**。
   *   ⇒ 「以本会话为准」这个 toggle **既没有 UI，也没有任何读者**。
   *
   * `null` / `undefined` = "以员工为准"（默认值，见 `createSession`）。
   * ⭐ 要接通它需要三件事，本轮**刻意不做**（属产品/交互面取舍）：
   *   ① 一个写它的 UI ② `ChatOptions.sessionOverride` 字段
   *   ③ `buildRequest` 把该字段作为第 4 参传进去。
   *   同族的 `thinkingLevel` / `reasoningOn` / `goalId` / `allowBrowser` /
   *   `alwaysApprove` **是活的**（有 UI、有 dispatch、有读者）。
   */
  chatParamsOverride?: Record<string, unknown> | null;
  /**
   * Reasoning toggle state for this session. `true` = enable extended
   * thinking; `false` = disable.
   *
   * ⚠️ Δ183 更正：原文写「Drives `chatParamsOverride.reasoning.*`」——
   *   而那个 override 只写不读，**这条路是断的**。**真正生效的链路**是
   *   `thinkingLevel` → `setSessionThinkingLevel`（同时联动本字段）
   *   → `SessionPanel` 读出 `effThinkingLevel` → `chatWithCharacter` 的选项。
   */
  reasoningOn?: boolean;
  /**
   * v1.0.27-pi follow-up — 思考深度档位 (off/low/medium/high), mapped
   * 1:1 onto Pi's `setThinkingLevel()`. When undefined, derived from
   * `reasoningOn` (true → 'medium', false → 'off') for back-compat.
   */
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * Per-session model override (entry id). `null` / `undefined` = use
   * employee default.
   *
   * ⚠️⚠️ Δ183：本字段**同样只写不读**（与 `chatParamsOverride` 并列，
   *   是 v1.0.27 v7 整簇 7 个字段里唯二没接通的）。`setSessionModelOverride`
   *   有 reducer、有导出，**从未被 dispatch**。
   * ⭐⭐ **撞名警告**：`services/llm/dispatch.ts` 与
   *   `services/knowledgeBase/embedding.ts` 里也有 `modelOverride`，
   *   但那是 `llmComplete` 的入参 `{ entryId: string }` —— 与本字段的
   *   `string | null` **是同名的两个东西**。全仓 grep `modelOverride`
   *   会得到「有 9 处读」的错觉；实际上**没有一处读的是 session 上的这个**。
   *   （安全性由类型系统兜底：把 `string` 塞进 `{entryId}` 会被 tsc 拦下。）
   */
  modelOverride?: string | null;
  /**
   * v1.0.27 v7 — 单选 active goal id（codex 风格：每 session 一个 active goal）。
   * 后端真实数据走 goalSlice.bySession[sessionId]（也是单 goal 6 态状态机）。
   * sessionSlice.goalId 仅作为 L4 客户端 override — null = 用员工默认。
   */
  goalId?: string | null;
  /**
   * Allow browser-use tool (browser_* tools) for this session. When
   * `true`, LLM may call browser_* tools; `false` = force disabled
   * regardless of employee default.
   */
  allowBrowser?: boolean;
  /**
   * ⭐ plan 197 §24 —— 电脑操控（computer_use_* 桌面工具）：默认 false，
   * 仅当用户在「＋更多 › 电脑操控」显式打开才放行；写操作仍走审批门。
   */
  allowComputerUse?: boolean;
  /**
   * "始终授权" — when `true`, skip approval popup for this session
   * (any tool call auto-approves). Persists across the session.
   */
  alwaysApprove?: boolean;
}

export interface SessionState {
  sessions: Session[];
  activeSessionId: string | null;
  /**
   * v1.0.29-pi visual review 2026-07-19 — sidebar 项目 `+` click no
   * longer creates a phantom session. It sets this draft pointer
   * instead; the session is materialized lazily by handleSendMessage
   * when the user actually submits a message, with the title derived
   * from that first message. `null` = no draft.
   */
  draftProjectId: string | null;
  loading: boolean;
  error: string | null;
}

const initialState: SessionState = {
  sessions: [],
  activeSessionId: null,
  draftProjectId: null,
  loading: false,
  error: null,
};

export const createSession = createAsyncThunk(
  'session/create',
  async ({ title, agentIds, characterId, avatarType, avatarModelUrl, projectId }: {
    title: string;
    agentIds: string[];
    characterId?: string | null;
    avatarType?: PersistedAvatarType | null;
    avatarModelUrl?: string | null;
    projectId?: string | null;
  }) => {
    // Sub-Plan E (U6): session records live as JSONL files in
    // `~/.clawdao/sessions/`. The first `appendMessageToSession`
    // call will lazily create the file with a Pi session header.
    // No "create" round-trip is needed — the session is just an
    // in-memory record until something writes to it.
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    // Phase 3 M3.3: notify the memory subsystem (fire-and-forget). Dynamic
    // import keeps the slice independent of the memory module init order.
    void (async () => {
      try {
        const { onSessionStart } = await import('../services/memory/sessionHooks');
        await onSessionStart({
          sessionId: id,
          agentId: agentIds[0] ?? null,
          title,
        });
      } catch (e) {
        console.warn('[session] memory onSessionStart failed:', e);
      }
    })();
    // v1.0.29-pi bug 003 — persist employee binding so it survives reload.
    void (async () => {
      try {
        const { persistSessionEmployeeBinding } = await import('../services/session/sessionEmployeeStore');
        await persistSessionEmployeeBinding(id, {
          characterId: characterId ?? null,
          agentIds,
        });
      } catch (e) {
        console.warn('[session] persistSessionEmployeeBinding failed:', e);
      }
    })();
    return {
      id, title, agentIds, messages: [],
      characterId: characterId || null,
      avatarType: avatarType == null ? null : normalizeAvatarType(avatarType),
      avatarModelUrl: avatarModelUrl || null,
      projectId: projectId || null,
      // v1.0.27 v7 — 默认值（"以员工为准"）：override 留空，reasoning 默认关，
      // modelOverride 留空走员工默认，goalId null = 用员工默认，allowBrowser 默认允许，alwaysApprove 默认关
      chatParamsOverride: null,
      reasoningOn: false,
      thinkingLevel: 'off',
      modelOverride: null,
      goalId: null,
      allowBrowser: true,
      allowComputerUse: false,
      alwaysApprove: false,
      createdAt: now, updatedAt: now,
    } as Session;
  }
);

/**
 * Ensure a default session exists for the given character.
 * If the character already has sessions, activate the most recent one.
 * If not, create a new default session and activate it.
 */
export const ensureDefaultSession = createAsyncThunk(
  'session/ensureDefault',
  async ({ characterId, characterName, agentIds = [] as string[] }: {
    characterId: string;
    characterName: string;
    agentIds?: string[];
  }, { getState, dispatch }) => {
    const state = (getState() as any).session as SessionState;
    // Find existing session for this character
    const existing = state.sessions.find((s) => s.characterId === characterId);
    if (existing) {
      dispatch(setActiveSession(existing.id));
      return existing;
    }
    // Create a default session
    const result = await dispatch(createSession({
      title: characterName,
      agentIds,
      characterId,
      avatarType: null,
      avatarModelUrl: null,
    }));
    return result.payload as Session;
  }
);

/**
 * Find or create an IM-bound Session for a given conversation.
 * Each (conversationId, platform) pair gets its own independent Session.
 * These Sessions are memory-only (not persisted to DB) and tied to an employee.
 */
export const findOrCreateImSession = createAsyncThunk(
  'session/findOrCreateIm',
  async (
    {
      conversationId,
      platform,
      employeeName,
      employeeId,
      agentIds = [] as string[],
    }: {
      conversationId: string;
      platform: string;
      employeeName: string;
      employeeId: string;
      agentIds?: string[];
    },
    { getState, dispatch }
  ) => {
    const state = (getState() as { session: SessionState }).session;

    // 1. Look for existing IM-bound session
    const existing = state.sessions.find(
      (s) => s.conversationId === conversationId && s.platform === platform
    );
    if (existing) {
      // Ensure employeeId is up to date (employee may have changed)
      if (existing.employeeId !== employeeId) {
        dispatch(updateImSessionEmployee({ sessionId: existing.id, employeeId }));
      }
      dispatch(setActiveSession(existing.id));
      return existing;
    }

    // 2. Create a new IM session
    const title = `${employeeName} — ${platform}: ${conversationId.slice(0, 20)}`;
    const result = await dispatch(
      createSession({ title, agentIds, characterId: null, avatarType: null, avatarModelUrl: null })
    );
    const session = result.payload as Session;

    // 3. Bind IM metadata (memory-only)
    dispatch(
      bindImSession({
        sessionId: session.id,
        conversationId,
        platform,
        employeeId,
      })
    );
    dispatch(setActiveSession(session.id));
    return { ...session, conversationId, platform, employeeId } as Session;
  }
);

/**
 * 2026-07-24 — bug 005/006 fix. The session list is owned by the
 * Bun sidecar (`/api/sessions`) and the sidecar boots asynchronously
 * after Tauri starts the Rust host. The renderer's mount-time
 * `dispatch(loadSessions())` can land *before* the sidecar is ready,
 * and the first call returning an empty list is sticky: the React UI
 * renders "no sessions" until the user manually refreshes in DataTab.
 *
 * Retry the call with a 250ms backoff for up to ~3s before giving
 * up. Each attempt is short — the failure is always "sidecar not
 * listening yet", so a single 250ms is enough for the bind to land.
 */
async function retryListSessions(maxAttempts = 12, backoffMs = 250): Promise<unknown[]> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { sessions } = await listSessions();
      // Sidecar is up but legitimately has zero sessions — done.
      if (Array.isArray(sessions)) return sessions;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, backoffMs));
  }
  console.warn('[loadSessions] sidecar unreachable after', maxAttempts, 'attempts:', lastErr);
  return [];
}

/**
 * ⭐ v1.0.33 / fix-52 —— 会话**员工身份**的唯一判定。
 *
 * 优先级：本地绑定 > 后端身份（`role === 'employee'` 时 `ownerId` 就是员工 id）
 * ⇒ sidecar 建的会话（CEO 派工 / 定时任务）不再被误判成「员工数据缺失」。
 * 纯函数 ⇒ 可直接单测（守卫 G8）。
 */
export function resolveSessionCharacterId(
  info: { role?: 'ceo' | 'employee'; ownerId?: string },
  binding: { characterId: string | null } | undefined,
): string | null {
  if (binding?.characterId) return binding.characterId;
  if (info.role === 'employee' && info.ownerId) return info.ownerId;
  return null;
}

/**
 * ⭐⭐ v1.0.36 / plan 139 —— **在飞去重**标记。
 *
 * ## 为什么需要
 *
 * `loadSessions` 会**逐个会话**把正文全量拉回来（`hydrateSession()` ⇒
 * `GET /api/sessions/:key/entries`）⇒ 启动时 ≈ **390 MB**。
 * 而它是在 `bootReady` 翻真时派发的（`App.tsx`）⇒ 闸门抖动 / 并发派发
 * ⇒ **同一个进程里跑两遍** ⇒ 流量翻倍。
 *
 * ⭐ 实测（2026-11-21 桌面 dev 形态）：一次启动 2229 次 entries 请求
 * （274 个 CEO 会话 × **6 遍** + 289 个员工/裸会话 × 2 遍）⇒ **≈ 2.3 GB**。
 * ⇒ plan 135 §7 里「6 GB = SSE 流量」的前提被证伪（真因见 plan 139 §1）。
 *
 * ## 语义边界（**必须**守住）
 *
 * · 只挡**并发**：串行再派发一次**照跑**（DataTab 的「导入后刷新 / 删除后刷新」
 *   依赖这个语义 ⇒ 见 plan 139 的 G3 守卫）；
 * · 跑完自动放开 ⇒ 不会把「刷新」变成「只跑一次」。
 */
const _loadSessionsOnce = createInFlightOnce();

export const loadSessions = createAsyncThunk('session/load', async (_, { getState, dispatch }) => {
  // ⭐ v1.0.36 / plan 139 —— 并发去重（串行刷新不受影响，见上方注释）。
  //   `tryAcquire` 是**同步**的（中间没有 await）⇒ 并发派发只有一个能拿到执行权。
  //
  // ⭐⭐ v1.0.39 —— **不许返回 `undefined`**：旧实现 `return;` ⇒ `fulfilled` 的
  //   payload 是 `undefined` ⇒ reducer 会把 `state.sessions` 写成 `undefined`
  //   ⇒ 侧栏 `sessions.filter(...)` 直接炸（"整个会话列表消失"）。
  //   ⇒ 现在返回**空数组**（合并语义下 = 什么都不改 ⇒ 无副作用）。
  if (!_loadSessionsOnce.tryAcquire()) return [] as Session[];
  try {
    // ponytail: plan 18 stage 4 — load session list from `SessionManager.list()`
    // (the new disk-truth endpoint), then hydrate messages for each one
    // through `getSessionEntries()`. The renderer's localStorage / hand-written
    // JSONL parser is gone — this is the only path now.
    //
    // 2026-07-24 — bug 005/006 fix: retry the sidecar call a few times
    // before giving up. Tauri boots the Rust host first, then spawns the
    // Bun sidecar in a child process — there's a 1-3s window where the
    // React app's mount-time `dispatch(loadSessions())` lands *before*
    // the sidecar is ready, and the first call gets a 503 / fetch failed
    // that wipes the entire session list. Without this retry the user
    // sees the previous sessions vanish after every reload until they
    // manually trigger a refresh in DataTab. CEO chat dodges the same
    // race because its slice is hydrated from localStorage instead.
    //
    // ⭐⭐ v1.0.36 / plan 140 —— **这里不再水合正文**（旧的 `hydrateSession()`
    //   + `setSessionMeta` 调用已删）⇒ 列表期零正文请求。
    //   正文改成**激活时按需水合**（`switchActiveSession` → `ensureSessionLoaded`）。
    //   compaction / label / branch_summary / model_change / thinking_level_change
    //   这些 meta 也在激活时随正文一起回来（`ensureSessionLoaded` 写完整 meta）。
    //
    // v1.0.29-pi plan 23 stage 0 — hydrate `Session.projectId` from the
    // Tauri Store `sessionProjects` map (legacy compat layer maintained
    // for ceo-chat-service / pi adapter). Without this read the project
    // grouping would be lost on every reload.
    const sessions = await retryListSessions();

    // Read the persisted project map once per load. Keyed by session id →
    // project path. Reverse-indexed against `state.project.projects` for
    // session.projectId which the slice already exposes (id, not path).
    //
    // ⭐ v1.0.33 / fix-53 —— 索引/归一化搬进 `sessionProjectResolve`（唯一实现）：
    //   · 路径归一（分隔符 / 尾部斜杠 / 大小写兜底）
    //   · 会话 → 应用的**四档**顺序（store → projectPath → projectId → cwd）
    //   旧代码只有「store 里的 path」一档 ⇒ sidecar 建的会话（派工）永远
    //   `projectId: null` ⇒ 侧栏落到「任务」分组。
    const projectList = ((getState() as any).project?.projects ?? []) as Array<{
      id: string;
      path: string;
    }>;
    const { indexProjectsByPath, resolveProjectIdForSession } = await import(
      '../services/session/sessionProjectResolve'
    );
    const pathToProjectId = indexProjectsByPath(projectList);
    const knownProjectIds = new Set(projectList.map((p) => p.id));
    const { loadSessionProjects } = await import('../services/session/sessionProjectStore');
    const sessionProjects = await loadSessionProjects();

    // v1.0.29-pi bug 003 — load persisted employee bindings so historical
    // sessions retain their characterId / agentIds across reload.
    const { loadSessionEmployeeBindings } = await import('../services/session/sessionEmployeeStore');
    const sessionEmployeeBindings = await loadSessionEmployeeBindings();

    const result: Session[] = [];
    for (const info of sessions as SessionListItem[]) {
      // ⭐⭐ v1.0.36 / plan 140 —— **列表期只取元数据，不拉正文**。
      //
      // 旧实现在这里 `await hydrateSession(info.key)` ⇒ **逐个会话**把全文拉回来
      // ⇒ 实测一次启动 **848 次请求 / 1073.5 MiB**（plan 139 §4.4）。
      //
      // 而列表层要的东西**全在元数据里**（`/api/sessions` 的行自带）：
      //   `name` / `firstMessage` / `messageCount` / `created` / `modified` /
      //   `projectId` / `projectPath`
      // ⇒ 正文改成**激活时按需水合**（`switchActiveSession` → `ensureSessionLoaded`，
      //    唯一机制，不新增第二条路径 ⇒ §10）。
      //
      // ⚠️ 副作用（正向）：不再把 569 份 meta 写进 chatSession 切片
      // ⇒ localStorage 里那份 4.3 MB 的 `clawdao.chatSession.sessions.v1` 不再涨。
      //
      // ⭐⭐ v1.0.39（真机 2026-12-12，用户批注「这个是 CEO 会话吧，不能显示在
      //   『员工』页面里」）—— **CEO 会话必须在这里跳过**。
      //
      // 起因：`/api/sessions` 自 plan 140 起**也补扫 `sessions/ceo/`**（`pi-runtime`
      // 的 `listAllSessionsFromDisk` 专门加了这段，因为 CEO 会话要能被恢复），
      // 返回行里就带上了 `clawdao:ceo:*`。而本切片是**员工页侧栏**
      // （`SessionPanel` → `SessionSidebar`）的唯一数据源 ⇒ 不过滤就会把 CEO
      // 的对话当成员工会话列出来（还会按置顶位顶到最上面，最容易被看见）。
      //
      // CEO 会话的唯一归属是 `ceoChat` 切片（老板页）⇒ 这里直接跳过，
      // 不新增第二条判定（`role === 'ceo'` 只作兜底，key 前缀才是真值）。
      if (info.key.startsWith(LEGACY_CEO_PREFIX) || info.role === 'ceo') continue;
      // plan 23 stage 0: resolve persisted project from path → projectId
      // plan 23 stage 0: try both clawdao:uuid and bare uuid keys
      // (persistSessionProject saves with bare uuid).
      const bareKey = info.key.replace(/^clawdao:/, '');
      const persistedPath = sessionProjects[info.key] ?? sessionProjects[bareKey];
      // ⭐ v1.0.33 / fix-53 —— 四档归一化（store → projectPath → projectId → cwd）。
      //   `info` 就是 `/api/sessions` 的行：sidecar 绑定的应用、会话实际 cwd
      //   都在里面 ⇒ 派工建的任务会话也能落到正确的应用分组。
      const projectId = resolveProjectIdForSession({
        persistedPath,
        backend: info,
        pathToProjectId,
        knownProjectIds,
      });
      // v1.0.29-pi bug 003 — resolve employee binding; fall back to
      // empty arrays if none persisted (pre-fix sessions).
      const binding = sessionEmployeeBindings[info.key] ?? sessionEmployeeBindings[bareKey];
      result.push({
        id: info.key,
        // firstMessage is the raw disk first user message — sidecar injects
        // `<project cwd="…">` XML before the real input (bug 003 family);
        // strip at seed so restored titles never carry the markers.
        //
        // ⭐ v1.0.33 / fix-41 —— 用**全部**注入块剥离器（头部 + 尾部）：
        // 磁盘原文的尾部还挂着按需层技能详解 ⇒ 只剥头部的话，
        // 用户输入短的时候标题会被那坨技能文本吃掉前半截。
        title:
          info.name ?? (stripAllInjectedBlocks(info.firstMessage || '').slice(0, 60) || info.key),
        agentIds: binding?.agentIds ?? [],
        // ⭐ v1.0.33 / fix-52 —— **后端身份兜底**。
        //
        // sidecar 为员工建的会话（CEO 派工 / 定时任务）在本地绑定表里
        // **没有任何记录**（`sessionEmployeeBindings` 只有前端 createSession
        // 时才会写）⇒ 旧代码 `characterId: null` ⇒ SessionPanel 判「员工数据缺失」，
        // 发送被挡（真机截图 2026-10-31）。
        //
        // 而 `/api/sessions` 早就带了 `ownerId` / `role`（plan 070 W3）：
        //   `clawdao:employee:<employeeId>` ⇒ ownerId=<employeeId>、role=employee
        //   `clawdao:ceo:<sid>`             ⇒ ownerId=ceo、role=ceo
        // ⇒ 员工会话直接把 ownerId 当 characterId。不需要迁移，也不需要回写。
        characterId: resolveSessionCharacterId(info, binding),
        avatarType: null,
        avatarModelUrl: null,
        // v1.0.29-pi plan 23 stage 0: hydrate from Tauri Store map
        // (was previously always `undefined` after reload, breaking the
        // 项目 vs 任务 sidebar grouping).
        projectId: projectId ?? null,
        // ⭐ v1.0.36 / plan 140 —— 正文**按需水合** ⇒ 列表期这里是空的。
        //   `messageCount` / `firstMessage` 是**磁盘事实**（不依赖正文）⇒
        //   归档行的消息数、项目副标题的「landed」判定都改用它们。
        messages: [],
        messageCount: info.messageCount,
        firstMessage: info.firstMessage,
        createdAt: info.created,
        updatedAt: info.modified,
      });
    }
    return result;
  } finally {
    _loadSessionsOnce.release();
  }
});

/**
 * ⭐ v1.0.33 / fix-52 —— **只加载一个会话**（派工跳转用）。
 *
 * 为什么需要：点「任务」Tab 里的派工条目要跳到员工会话，但该会话可能是
 * sidecar 建的、前端 Redux 里**还没有条目** ⇒ `switchActiveSession` 只能把
 * activeSessionId 设成一个不存在的 id ⇒ 面板空白。
 *
 * 这里只 hydrate 这一个 key（不跑全量 `loadSessions`），入库后即可切换。
 * 幂等：已存在就 upsert 同一 id（内存里更新的消息不会被旧快照覆盖）。
 *
 * ⭐ v1.0.33 / fix-53 —— 参数扩成对象（`{sessionKey, projectId?, projectPath?}`），
 *   并顺手取回后端那一行的**应用归属** ⇒ 派工建的任务会话
 *   （`clawdao:employee:<id>:<sid>`）一出现就落在正确的应用分组下。
 */
export const ensureSessionLoaded = createAsyncThunk(
  'session/ensureLoaded',
  async (
    arg: string | { sessionKey: string; projectId?: string | null; projectPath?: string | null },
    { dispatch, getState },
  ) => {
    const sessionKey = typeof arg === 'string' ? arg : arg.sessionKey;
    const hint = typeof arg === 'string' ? null : arg;
    const { hydrateSession } = await import('../services/chat/hydrateFromSidecar');
    // ⚠️ 派工刚发生时员工会话可能还没有任何条目（hydrate 返回 null）
    //   ⇒ 仍然要建一条**壳**记录，否则点击跳过去是空白面板。
    const hydrated = await hydrateSession(sessionKey).catch(() => null);
    const hydratedMessages = hydrated?.messages ?? [];

    // ⭐ v1.0.34 / plan 089 —— **同时写 `chatSession` 的执行步骤**（断点 A）。
    //
    // 旧实现只 `upsertSession`（**`sessionSlice`**）⇒ 被派工的任务会话在
    // **`chatSession`** 切片里**根本没有条目** ⇒ `useSessionMetaForBubble`
    // 返回 `null` ⇒ `ChatBubble` 的 `effectiveSteps` 恒空
    // ⇒ **气泡上永远不渲染执行摘要**（用户 2026-11-04 截图反馈）。
    //
    // ⚠️ 这里**只写 steps**（不整块替换 meta）⇒ 周期刷新不会冲掉别的字段。
    if (hydrated) {
      const { addSession, setSessionMeta, setSessionExecSteps } = await import('./slices/chatSession.slice');
      // ⭐ v1.0.36 / plan 140 —— chatSession 切片里**还没有**这个会话时
      //   （列表期不再写 meta 了 ⇒ 从磁盘恢复出来的会话就是这种）⇒ 写**完整** meta
      //   （compactions / labels / modelChanges / execSteps 一并回来）。
      //   已有条目（= 用户在这个 app 会话里聊过的）⇒ 维持旧语义：**只写 steps**，
      //   免得用磁盘快照盖掉前端实时路径推进来的东西。
      const hadChatSession = Boolean((getState() as any).chatSession?.sessions?.[sessionKey]);
      dispatch(addSession({ sessionKey, role: 'employee' }));
      if (!hadChatSession) {
        dispatch(setSessionMeta({ sessionKey, meta: hydrated.meta }));
      }
      dispatch(setSessionExecSteps({ sessionKey, steps: hydrated.meta.execSteps ?? [] }));
    }

    // ⭐⭐ v1.0.34 / plan 110 —— **计划快照也要从会话快照重建**（断点 C）。
    //
    // 为什么必须在这里：派工 / 定时任务建出来的员工会话是被
    // `useDispatchFeed` / `right-panel` 拉进前端的（用户**没有**在里面打字
    // ⇒ 不会有回合级订阅 ⇒ 那条 `tool_event` 镜像分支根本不会跑）；
    // 而 `planSlice` 又不持久化 ⇒ 这些会话在前端**永远**没有计划快照
    // ⇒ 输入框上方的「计划胶囊」永远是空的（用户 2026-11-10 / 2026-11-12 截图）。
    //
    // 规则只有一份：`refreshPlanFromSession`（与 SessionPanel 同一实现），
    // 且它**只在空槽位写** ⇒ 幂等、不会倒退实时进度。
    //
    // ⭐ 重建源是**执行步骤**（真机形状）：`update_plan` 在磁盘上只以
    // 「assistant 消息内的 toolCall block」+「toolResult 条目」存在，
    // 而 toolResult **不进 messages**（plan 077 根因 B）
    // ⇒ 扫消息永远扫不到 ⇒ 必须扫 `meta.execSteps`（`argsPreview` = 原始 args）。
    //
    // ⚠️ 用**动态** import：本文件在模块加载期就会被 `store/index.ts` 引入。
    try {
      const { refreshPlanFromSession } = await import('../services/plan/planRefresh');
      refreshPlanFromSession({ getState, dispatch } as never, sessionKey, {
        execSteps: hydrated?.meta?.execSteps ?? [],
        messages: hydratedMessages,
      });
    } catch (e) {
      // 计划重建失败**不能**拖垮会话加载（它只是 UI 增强）。
      if (import.meta.env.DEV) console.warn('[ensureSessionLoaded] plan refresh failed:', e);
    }

    // 从 key 推员工 id（与 plan 070 的 normalizeSessionRef 同口径，简版即可：
    // 这里只处理 `clawdao:employee:<id>[:<sid>]` 形态）。
    const match = /^clawdao:employee:([^:]+)/.exec(sessionKey);
    const characterId = match?.[1] ?? null;

    // ⭐⭐ v1.0.33 / fix-53 —— 取后端这一行的**元数据**（标题 / 应用绑定 / cwd）。
    //
    // 为什么不能只用 key 推：派工建的任务会话需要
    //   ① 正确的标题（磁盘 firstMessage，且要剥掉注入块）
    //   ② 应用归属（sidecar 绑定表 / 会话 cwd）⇒ 侧栏按应用分组
    // 一次 `GET /api/sessions`（小体积列表）就够，**不**跑全量 loadSessions
    // （那会把每个会话都 hydrate 一遍）。
    // ⭐⭐ v1.0.36 / plan 140 —— **优先复用 store 里已有的那一行**。
    //
    // 列表期（`loadSessions`）已经把元数据放进 store 了 ⇒ 切换会话**不需要**
    // 再拉一次 `/api/sessions`（那一次实测 1~2 s / ~500 KB ⇒ 每次点会话都付一遍
    // 不可接受）。只有「store 里没有这个会话」（派工刚建的、还没进列表）才去拉。
    const existingSession = ((getState() as any).session?.sessions ?? []).find(
      (x: Session) => x.id === sessionKey,
    ) as Session | undefined;

    let row: SessionListItem | undefined;
    if (!existingSession) {
      try {
        const { listSessions } = await import('../services/http/gatewayService');
        const { sessions } = await listSessions();
        row = sessions.find((r) => r.key === sessionKey || r.canonicalKey === sessionKey);
      } catch (e) {
        // sidecar 不可达 / 会话文件还没落盘 ⇒ 用 hint 兜底（下面处理）
        if (import.meta.env.DEV) console.warn('[ensureSessionLoaded] listSessions failed:', e);
      }
    }

    const projectList = ((getState() as any).project?.projects ?? []) as Array<{
      id: string;
      path: string;
    }>;
    const { indexProjectsByPath, resolveProjectIdForSession } = await import(
      '../services/session/sessionProjectResolve'
    );
    const pathToProjectId = indexProjectsByPath(projectList);
    const knownProjectIds = new Set(projectList.map((p) => p.id));
    const { loadSessionProjects } = await import('../services/session/sessionProjectStore');
    const sessionProjects = await loadSessionProjects();
    const bareKey = sessionKey.replace(/^clawdao:/, '');
    const persistedPath = sessionProjects[sessionKey] ?? sessionProjects[bareKey];
    // ⭐ v1.0.36 / plan 140 —— store 里已有这一行 ⇒ 它的 `projectId` 就是
    //   列表期解析好的结果（当时手里有真实的 `/api/sessions` 行）⇒ 直接用，
    //   **不要**为了重算它再拉一次列表。
    const projectId =
      existingSession?.projectId ??
      resolveProjectIdForSession({
        persistedPath,
        backend: row ?? hint,
        pathToProjectId,
        knownProjectIds,
      }) ??
      null;

    const firstUser = hydratedMessages.find((m) => m.role === 'user');
    // ⚠️ store 里的 title 若**等于 key** ⇒ 说明它只是「没有名字/首条消息」的兜底
    //   ⇒ 不用它，让下面的「正文里的首条用户消息」接手。
    const existingTitle =
      existingSession?.title && existingSession.title !== sessionKey ? existingSession.title : '';
    const title =
      row?.name ||
      (row?.firstMessage ? stripAllInjectedBlocks(row.firstMessage).slice(0, 60) : '') ||
      existingTitle ||
      (firstUser?.text ?? '').slice(0, 60) ||
      (characterId ? `与 ${characterId} 的会话` : sessionKey);

    // ⚠️ 幂等保护：这个会话已经在前端跑过（用户可能正在里面聊天）时，
    //   磁盘上的消息数不一定比内存里新 ⇒ **不要用旧快照覆盖更新的内存**。
    const existing = existingSession;
    const hydratedAsSessionMessages = hydratedMessages.map((m) => ({
      id: m.id,
      role: (m.role === 'assistant' ? 'agent' : (m.role as 'user' | 'system' | 'tool')) as SessionMessage['role'],
      agentId: null,
      agentName: null,
      content: m.text,
      timestamp: m.createdAt,
      stoppedAt: m.stoppedAt,
      status:
        m.status === 'cancelled'
          ? ('completed' as const)
          : m.status === 'running'
            ? ('thinking' as const)
            : ('completed' as const),
    }));
    const messages =
      existing && existing.messages.length > hydratedAsSessionMessages.length
        ? existing.messages
        : hydratedAsSessionMessages;

    const session: Session = {
      id: sessionKey,
      title: title || existing?.title || sessionKey,
      agentIds: existing?.agentIds ?? [],
      // ⭐ v1.0.36 / plan 140 —— store 里已有这一行 ⇒ `characterId` 已经在列表期
      //   用真实的列表行解析过了 ⇒ 直接用（`role` / `ownerId` 都在那一行里）。
      characterId: existingSession
        ? existingSession.characterId
        : resolveSessionCharacterId(
            row ?? { role: 'employee', ...(characterId ? { ownerId: characterId } : {}) },
            undefined,
          ),
      avatarType: null,
      avatarModelUrl: null,
      projectId,
      messages,
      createdAt: existing?.createdAt ?? row?.created ?? new Date().toISOString(),
      // ⚠️ v1.0.36 / plan 140 —— 没有列表行时**不能**用「现在」当 updatedAt
      //   ⇒ 侧栏按 updatedAt 排序 ⇒ 会把老会话顶到最前面。
      updatedAt: row?.modified ?? existing?.updatedAt ?? new Date().toISOString(),
    };
    dispatch(upsertSession(session));
    return sessionKey;
  },
);

/**
 * ⭐ v1.0.34 / plan 089 —— 执行步骤集合的**廉价指纹**（用来判断「真的变了没有」）。
 *
 * ## 为什么需要它
 *
 * `chatSession` 是**持久化切片**（localStorage）⇒ 每次 dispatch 都会触发
 * 一次（300ms 防抖后的）整包写盘。而派工运行中我们**每 3s** 刷一次步骤
 * ⇒ 若每次都 dispatch（哪怕内容一模一样）⇒ 就是**每 3s 写一次盘**
 * ⇒ 正是 fix-35 踩过的那个坑（localStorage 被写爆 ⇒ 卡死）。
 *
 * ⇒ 指纹相同 ⇒ **不 dispatch** ⇒ 不写盘。
 *
 * ⚠️ 指纹只看「长度 + 最后一步的身份/状态/输出长度」：
 *   它**不**保证逐字段相等（理论上可能漏掉一次变化）⇒
 *   代价是「极偶尔少显示一次中间态」，而不是「写爆 localStorage」。
 *   ⇒ 宁可漏一次刷新，也不要制造 fix-35 那种卡死。
 */
export function execStepsFingerprint(steps: ExecStep[] | undefined | null): string {
  if (!steps || steps.length === 0) return '';
  const last = steps[steps.length - 1];
  return [
    steps.length,
    last.callId,
    last.status,
    last.finishedAt ?? '',
    last.output?.length ?? 0,
  ].join('|');
}

/**
 * ⭐ v1.0.34 / plan 089 —— **刷新一个会话的执行步骤**（派工运行中周期调用）。
 *
 * ## 为什么需要它（断点 B）
 *
 * fix-53 的 `useDispatchFeed` 用 `attempted` 水位（`key|status`）保证
 * 「同一个任务会话只 hydrate 一次」⇒ 派工**刚起**时文件里只有 system+user
 * ⇒ `execSteps = []` ⇒ 即便断点 A 修好，步骤也**永远是空的**
 * （只有状态变成 done/failed 才会再 hydrate 一次 ⇒ 那时用户已经不需要看了）。
 *
 * ## 为什么走 JSONL 而不是 SSE
 *
 * 派工是 **sidecar 自己跑**的回合 ⇒ 前端没有订阅那条 topic ⇒ 拿不到实时帧；
 * 而走 JSONL 投影 ⇒ **实时视图 = 重载视图**（fix-44 的核心性质）。
 * （另见 plan 089 §2.3：SSE 要新开连接，撞浏览器同源 6 连接上限。）
 *
 * @module store/sessionSlice
 */
export const refreshSessionExecSteps = createAsyncThunk(
  'session/refreshExecSteps',
  async (sessionKey: string, { dispatch, getState }) => {
    if (!sessionKey) return 0;
    const { hydrateSession } = await import('../services/chat/hydrateFromSidecar');
    const hydrated = await hydrateSession(sessionKey).catch(() => null);
    const steps = hydrated?.meta?.execSteps ?? [];
    // ⚠️ 空 ⇒ 不写（reducer 里也会兜一层）⇒ 不覆盖前端实时路径推进来的步骤。
    if (steps.length === 0) return 0;
    // ⭐ 没变 ⇒ **不 dispatch** ⇒ 不触发 localStorage 写盘（见指纹函数的说明）。
    const current = (getState() as any).chatSession?.sessions?.[sessionKey]?.meta?.execSteps;
    if (execStepsFingerprint(current) === execStepsFingerprint(steps)) return steps.length;
    const { addSession, setSessionExecSteps } = await import('./slices/chatSession.slice');
    dispatch(addSession({ sessionKey, role: 'employee' }));
    dispatch(setSessionExecSteps({ sessionKey, steps }));
    return steps.length;
  },
);

/**
 * v1.0.29-pi plan 23 stage 0 — `Session.projectId` is the durable
 * binding between a session and a project; before stage 0 it lived only
 * in Redux and disappeared on every reload, dropping the session out
 * of the 「项目」sidebar group and into 「任务」.
 *
 * This thunk is the only sanctioned write path:
 *   1. Persist `{ sessionId → projectPath }` to Tauri Store's
 *      `sessionProjects` map (legacy compat layer maintained for
 *      ceo-chat-service / pi adapter — same map `useSessionMeta` writes).
 *   2. Synchronously dispatch `setSessionProjectId` so the UI reflects
 *      the new binding on the next render tick.
 *
 * `projectId === null` removes the binding from both stores (and from
 * the sidebar grouping). Failure in the persistence step is
 * best-effort logged — Redux still updates, so the visible UI does
 * not block on disk; the user keeps the click-through UX they had.
 */
export const updateSessionProjectId = createAsyncThunk(
  'session/updateProjectId',
  async (
    { sessionId, projectId }: { sessionId: string; projectId: string | null },
    { getState, dispatch }
  ) => {
    // Resolve the durable storage key (project path) once. Fall back to
    // `null` if the project was deleted between render and dispatch.
    const projects = ((getState() as any).project?.projects ?? []) as Array<{
      id: string;
      path: string;
    }>;
    const project = projectId ? projects.find((p) => p.id === projectId) ?? null : null;
    const path = project?.path ?? null;

    // Persist (best-effort): swallow the helper's rejection — components
    // already dispatched the user's intent; we never want a slow disk
    // to bubble into the UI as a thunk error.
    const { persistSessionProject } = await import('../services/session/sessionProjectStore');
    try {
      await persistSessionProject(sessionId, path);
    } catch (e) {
      console.warn('[session] updateSessionProjectId persist failed:', e);
    }

    // Redux update — same shape as the legacy reducer. Components see
    // the new binding immediately whether or not disk wrote.
    dispatch(setSessionProjectId({ sessionId, projectId }));
  }
);

/**
 * v1.0.28 bug 026 — 孤儿会话扫描 / 恢复 thunk。
 *
 * 触发时机（由 useSessionMeta 安排）：
 *   1. 启动时扫一次 → 兜底历史脏数据（v1.0.26 之前的删除流程没清
 *      session.projectId）。
 *   2. projectSlice 变化时再扫一次 → 用户刚删除 / 归档了 project，
 *      立即把新出现的孤儿归档，避免它们在下次 render 之前还在主分组里。
 *
 * 行为：
 *   - 扫当前 state.session.sessions + state.project.projects。
 *   - 对每个 `projectId` 指向不存在 project 的 session 标 archived=true
 *     （idempotent：已是 archived 的不重设）。
 *   - 「恢复」模式（restore=true）会把所有 archived session 解除归档，
 *     适合用户主动点「恢复」批量按钮（当前 UI 不暴露，按需启用）。
 *
 * 注意：保持 session.projectId 原值不动 —— 恢复时直接 archived=false
 * 就能回到原 project 分组，比清掉 projectId 再让用户重选更省事。
 */
export const archiveOrphanSessions = createAsyncThunk(
  'session/archiveOrphanSessions',
  async (
    opts: { restore?: boolean } = {},
    { getState, dispatch }
  ) => {
    const root = getState() as {
      session?: { sessions?: Session[] };
      project?: { projects?: Array<{ id: string; status?: string }> };
    };
    const sessions = root.session?.sessions ?? [];
    const projects = root.project?.projects ?? [];
    // 与 selectActiveProjects 对齐：只把 status === 'active' 的 project
    // 视作"还存在"。archived project 的 session 也走孤儿路径 —— 这
    // 是故意的，sidebar 本来就把它们从主分组里剔除，archive 区是它们
    // 的兜底位置（用户可以主动「恢复」会话再决定 project 怎么办）。
    const validProjectIds = new Set(
      projects
        .filter((p) => (p.status ?? 'active') === 'active')
        .map((p) => p.id),
    );
    const orphanIds: string[] = [];
    for (const s of sessions) {
      if (s.archived && !opts.restore) continue;
      if (s.projectId && !validProjectIds.has(s.projectId)) {
        orphanIds.push(s.id);
      }
    }
    if (opts.restore) {
      const restoreIds = sessions.filter((s) => s.archived).map((s) => s.id);
      if (restoreIds.length > 0) {
        dispatch(archiveSessions({ sessionIds: restoreIds, archived: false }));
      }
      return { archived: 0, restored: restoreIds.length };
    }
    if (orphanIds.length > 0) {
      dispatch(archiveSessions({ sessionIds: orphanIds, archived: true }));
    }
    return { archived: orphanIds.length, restored: 0 };
  }
);
export const deleteSession = createAsyncThunk(
  'session/delete',
  async (sessionId: string, { getState }) => {
    // Phase 1 M1.6 review-followup (P0 #1, branch A — explicit close):
    // Run LLM extraction on the conversation BEFORE the file disappears.
    // This is the most reliable "session ended" signal — user explicitly
    // tossed the session, so everything in it is fair game to learn from.
    void runSessionEndExtractionFromState(sessionId, getState as () => unknown);
    // ponytail: plan 18 stage 4 — DELETE /api/sessions/:key removes the
    // underlying JSONL via the sidecar's `unlinkSync`. The Pi SDK never
    // had its own session handle attached, so this is a clean delete.
    try {
      await deleteSessionOnDisk(sessionId);
    } catch (e) {
      console.warn(`[Session] Failed to delete session file ${sessionId}:`, e);
    }
    return sessionId;
  }
);

// Helper: extract memories for a session by ID, reading its messages out of
// the current Redux state. Fire-and-forget; never throws. The dynamic import
// keeps the slice independent of the memory module init order.
async function runSessionEndExtractionFromState(
  sessionId: string,
  getState: () => unknown,
): Promise<void> {
  try {
    const root = getState() as { session?: { sessions: Session[] }; model?: ModelState };
    const session = root.session?.sessions.find((s) => s.id === sessionId);
    if (!session || session.messages.length === 0) return;
    const agentId = session.agentIds[0] ?? null;
    const messages = session.messages
      .filter((m): m is SessionMessage & { role: 'user' | 'assistant' | 'system' } =>
        m.role === 'user' || m.role === 'agent' || m.role === 'system')
      .map((m) => ({
        role: (m.role === 'agent' ? 'assistant' : m.role) as 'user' | 'assistant' | 'system',
        content: m.content,
      }));
    if (messages.length === 0) return;

    // Resolve the current LLM model config for memory extraction, so the
    // memory-extract script has a valid provider/model/apiKey to call.
    // Shared with the cron-bridge + consolidator paths (llmCredentials.ts).
    const modelOpts = resolveLlmCredentials(root.model) ?? {};

    const { onSessionEnd } = await import('../services/memory/sessionHooks');
    await onSessionEnd(
      {
        sessionId,
        agentId,
        title: session.title,
        // KB 链接（reference 方向）：把会话绑定的 KB 传给记忆抽取钩子，
        // 新记忆会与这些 KB 中的文档做匹配并建立链接。
        knowledgeBaseIds: session.knowledgeBaseIds,
      },
      messages,
      modelOpts,
    );
  } catch (e) {
    console.warn('[session] onSessionEnd extraction failed:', e);
  }
}

/**
 * P0 #1 branch B — switch to a different active session.
 *
 * Wraps the synchronous `setActiveSession` reducer with a debounced
 * memory-extraction kick for the OUTGOING session. The reducer itself is
 * still exported and used by other slice actions (createSession.fulfilled,
 * ensureDefaultSession.fulfilled, findOrCreateImSession.fulfilled). UI code
 * that switches sessions should prefer this thunk so departures get learned.
 *
 * Debouncing rule: only re-extract if `lastExtractedAt` is null OR
 * `lastExtractedAt < lastMessageTime` AND `now - lastExtractedAt > 1 hour`.
 * Otherwise the user rapidly tabbing through sessions would burn LLM tokens
 * on conversations that already had nothing new since the last extraction.
 */
const EXTRACTION_DEBOUNCE_MS = 60 * 60 * 1000; // 1 hour

export const switchActiveSession = createAsyncThunk(
  'session/switchActive',
  async (nextSessionId: string | null, { dispatch, getState }) => {
    const root = getState() as { session: { activeSessionId: string | null; sessions: Session[] } };
    const previousId = root.session.activeSessionId;

    // Fire extraction on the LEAVING session, not the incoming one. The
    // outgoing session is the one whose conversation is "ending" from the
    // user's perspective.
    if (previousId && previousId !== nextSessionId) {
      const session = root.session.sessions.find((s) => s.id === previousId);
      if (session && session.messages.length > 0) {
        const lastExtracted = session.lastExtractedAt ? Date.parse(session.lastExtractedAt) : 0;
        const lastMessage = session.messages.at(-1);
        const lastMessageTs = lastMessage ? Date.parse(lastMessage.timestamp) : 0;
        const isStale = lastExtracted < lastMessageTs;
        const cooledDown = Date.now() - lastExtracted > EXTRACTION_DEBOUNCE_MS;
        if (isStale && cooledDown) {
          void runSessionEndExtractionFromState(previousId, getState).then(() => {
            dispatch(markSessionExtracted({ sessionId: previousId, at: new Date().toISOString() }));
          });
        }
      }
    }

    dispatch(setActiveSession(nextSessionId));

    // ⭐⭐ v1.0.36 / plan 140 —— **激活即水合**。
    //
    // W2 之后列表期**不再**拉正文 ⇒ 正文必须在会话被**激活**时按需拉。
    // 所有切会话的入口最终都走 `switchActiveSession`
    // （`SessionPanel.onSelect` / `OrgMemberCollapsible` / `right-panel` /
    //   `PreviewPanel` / `ExecutionHistoryPanel` / 派工回报 / 任务中心）
    // ⇒ 接在这里就覆盖了**全部**入口（单一机制，§10）。
    //
    // ⚠️ 幂等：**已经有正文就不重复拉** ——
    //   否则点一次会话就重拉一遍 31 MB 的会话（比原来还糟）。
    //   判据用 `messages.length`（正文为空的会话重拉一次也只是 42 KB 的小请求；
    //   而 `messageCount` 只数 `type === 'message'` 的条目 ⇒ 用它判断会漏掉
    //   「只有工具调用、没有消息」的会话）。
    //
    // ⚠️ 不 await：切换必须**立刻**生效，正文随后补上（UI 先切、内容后到）。
    if (nextSessionId) {
      const target = root.session.sessions.find((s) => s.id === nextSessionId);
      if (target && target.messages.length === 0) {
        void dispatch(ensureSessionLoaded(nextSessionId) as never);
      }
    }
    return nextSessionId;
  }
);

export const persistMessage = createAsyncThunk(
  'session/persistMessage',
  async ({ sessionId, message }: { sessionId: string; message: SessionMessage }) => {
    // ponytail: plan 18 stage 4 — append goes through the sidecar's
    // `SessionManager.appendMessage()`. The renderer no longer touches
    // the JSONL file directly, so two writers (SDK + FE) can't corrupt
    // the same record.
    try {
      const persistableRole = message.role === 'tool' ? 'system' : message.role;
      const persistableContent = message.role === 'tool'
        ? `[Tool] ${message.content}${message.toolCall?.parameters ? ' ' + message.toolCall.parameters : ''}`
        : message.content;
      await appendSessionMessage(sessionId, {
        id: message.id,
        role: persistableRole as 'user' | 'agent' | 'system',
        agentId: message.agentId ?? null,
        agentName: message.agentName ?? null,
        content: persistableContent,
        timestamp: message.timestamp,
      });
    } catch (e) {
      console.warn(`[Session] Failed to persist message for ${sessionId}:`, e);
    }
    return { sessionId, message };
  }
);

export const sessionSlice = createSlice({
  name: 'session',
  initialState,
  reducers: {
    setActiveSession: (state, action: PayloadAction<string | null>) => {
      state.activeSessionId = action.payload;
    },
    /**
     * ⭐ fix-52 —— 单条会话入库（存在则合并，不存在则追加）。
     * 只给 `ensureSessionLoaded` / 派工跳转用；全量刷新仍是 `loadSessions`。
     */
    upsertSession: (state, action: PayloadAction<Session>) => {
      const idx = state.sessions.findIndex((s) => s.id === action.payload.id);
      if (idx >= 0) state.sessions[idx] = { ...state.sessions[idx], ...action.payload };
      else state.sessions.push(action.payload);
    },
    /**
     * v1.0.29-pi visual review 2026-07-19 — sidebar `+` enters draft
     * mode. Side effect: also clears `activeSessionId` so the input
     * pane renders as a fresh "untitled" workspace bound to this
     * project, not as an empty continuation of whatever session was
     * previously active. The session itself is not created here —
     * that happens on first message in `handleSendMessage`.
     */
    setDraftProjectId: (state, action: PayloadAction<string | null>) => {
      state.draftProjectId = action.payload;
      if (action.payload !== null) {
        state.activeSessionId = null;
      }
    },
    clearDraftProjectId: (state) => {
      state.draftProjectId = null;
    },
    /**
     * P0 #1 review-followup — bump lastExtractedAt after the session-end
     * extractor finishes successfully. Used by switchActiveSession's debounce
     * so rapid tab switches don't re-extract the same conversation.
     */
    markSessionExtracted: (
      state,
      action: PayloadAction<{ sessionId: string; at: string }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.lastExtractedAt = action.payload.at;
    },
    addMessage: (state, action: PayloadAction<{ sessionId: string; message: SessionMessage }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.messages.push(action.payload.message);
        session.updatedAt = new Date().toISOString();
      }
    },
    /**
     * v2.16 — Record a tool call in a session. The Pi adapter (or any
     * agent adapter) calls this when a `tool_event` arrives from the
     * gateway so the chat panel can render a tool-call chip next to
     * the agent's text. `toolCall.name` is required; the other fields
     * are optional and can be filled in incrementally as the SDK
     * streams more events (e.g. tool_result fills in `result`).
     */
    addToolCall: (state, action: PayloadAction<{
      sessionId: string;
      toolCall: NonNullable<SessionMessage['toolCall']>;
      agentId?: string;
      agentName?: string;
    }>) => {
      const { sessionId, toolCall, agentId, agentName } = action.payload;
      const session = state.sessions.find((s) => s.id === sessionId);
      if (!session) return;
      const message: SessionMessage = {
        id: crypto.randomUUID(),
        role: 'tool',
        agentId,
        agentName,
        content: toolCall.name,
        toolCall,
        timestamp: new Date().toISOString(),
        status: toolCall.result !== undefined ? 'completed' : 'thinking',
      };
      session.messages.push(message);
      session.updatedAt = new Date().toISOString();
    },
    updateSessionTitle: (state, action: PayloadAction<{ sessionId: string; title: string }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.title = action.payload.title;
      }
    },
    // v1.0.29-pi plan 23 stage 0 — `updateSessionProjectId` is now a
    // thunk (see below). Components dispatch the thunk to persist the
    // new project binding to Tauri Store; the thunk in turn dispatches
    // this `setSessionProjectId` reducer for the synchronous Redux
    // update. The legacy `updateSessionProjectId` action export is
    // removed — direct reducer dispatch no longer ships the side effect.
    setSessionProjectId: (state, action: PayloadAction<{ sessionId: string; projectId: string | null }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.projectId = action.payload.projectId;
      }
    },
    // v1.0.28 bug 026 — single-session archive toggle. Restoring an
    // archived session (`archived: false`) re-enters the main sidebar
    // grouping; the project's projectId is preserved across the round
    // trip so the user lands back in the right project group when the
    // project still exists.
    setSessionArchived: (state, action: PayloadAction<{ sessionId: string; archived: boolean }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (!session) return;
      session.archived = action.payload.archived;
      session.updatedAt = new Date().toISOString();
    },
    // v1.0.28 bug 026 — batch archive pass. `useSessionMeta` calls
    // this on startup + on every projectSlice mutation to fold any
    // orphan session (`projectId` set but project missing) into the
    // archive bucket.  Idempotent: already-archived sessions are
    // skipped so repeated scans don't churn Redux subscribers.
    archiveSessions: (state, action: PayloadAction<{ sessionIds: string[]; archived: boolean }>) => {
      const { sessionIds, archived } = action.payload;
      if (sessionIds.length === 0) return;
      const now = new Date().toISOString();
      for (const id of sessionIds) {
        const session = state.sessions.find((s) => s.id === id);
        if (!session) continue;
        if (Boolean(session.archived) === archived) continue;
        session.archived = archived;
        session.updatedAt = now;
      }
    },
    // ── v1.0.27 — Per-session state overrides (4 toggle + 「…」) ──
    setSessionChatParamsOverride: (
      state,
      action: PayloadAction<{ sessionId: string; override: Record<string, unknown> | null }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.chatParamsOverride = action.payload.override;
    },
    setSessionReasoningOn: (
      state,
      action: PayloadAction<{ sessionId: string; on: boolean }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.reasoningOn = action.payload.on;
    },
    // v1.0.27-pi follow-up — thinkingLevel 与 reasoningOn 联动（level==='off'
    // ⇔ reasoningOn=false），旧字段保留给既有持久化数据与只读消费方。
    setSessionThinkingLevel: (
      state,
      action: PayloadAction<{ sessionId: string; level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.thinkingLevel = action.payload.level;
        session.reasoningOn = action.payload.level !== 'off';
      }
    },
    setSessionModelOverride: (
      state,
      action: PayloadAction<{ sessionId: string; modelId: string | null }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.modelOverride = action.payload.modelId;
    },
    setSessionGoalId: (
      state,
      action: PayloadAction<{ sessionId: string; goalId: string | null }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.goalId = action.payload.goalId;
    },
    setSessionAllowBrowser: (
      state,
      action: PayloadAction<{ sessionId: string; allow: boolean }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.allowBrowser = action.payload.allow;
    },
    setSessionAllowComputerUse: (
      state,
      action: PayloadAction<{ sessionId: string; allow: boolean }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.allowComputerUse = action.payload.allow;
    },
    setSessionAlwaysApprove: (
      state,
      action: PayloadAction<{ sessionId: string; always: boolean }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.alwaysApprove = action.payload.always;
    },
    // v1.0.27 — 把员工 id 加入 active session 的 agentIds（拖拽邀请）
    setSessionAgentIds: (
      state,
      action: PayloadAction<{ sessionId: string; agentIds: string[] }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) session.agentIds = action.payload.agentIds;
    },
    // Legacy alias — the old reducer had no persistence; calls
    // migrated to the thunk below. Kept here as a deprecated no-op
    // shape so any straggler dispatch (debugger, third-party module)
    // still typechecks and updates Redux without persisting.
    legacyUpdateSessionProjectId: (state, action: PayloadAction<{ sessionId: string; projectId: string | null }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.projectId = action.payload.projectId;
      }
    },
    updateMessage: (state, action: PayloadAction<{ sessionId: string; messageId: string; content: string; status?: 'thinking' | 'completed' | 'failed' }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        const msg = session.messages.find((m) => m.id === action.payload.messageId);
        if (msg) {
          msg.content = action.payload.content;
          if (action.payload.status !== undefined) {
            msg.status = action.payload.status;
          }
        }
      }
    },
    /**
     * v1.0.27-pi plan 19 stage 2 — mark a placeholder SessionPanel
     * message as stopped without overwriting its already-rendered body.
     * Mirrors `ceoChat/setMessageStopped` so both panes share the
     * same cancellation contract. <ChatBubble /> reads `stoppedAt`
     * and renders the footnote beneath the body.
     */
    setMessageStopped: (
      state,
      action: PayloadAction<{
        sessionId: string;
        messageId: string;
        stoppedAt?: string;
        /**
         * plan 065 Δ237 决定 ⑥ —— 调用方**发送那一刻**解析出的 LLM entry id。
         * 官方网关下厂商照跑完、照全额落账（Δ227 实测），UI 要据此告知；
         * 自有 Key 下 abort 真生效 ⇒ 不告知。详见 `ChatMessage.stoppedViaEntryId`。
         */
        viaEntryId?: string;
      }>
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (!session) return;
      const msg = session.messages.find((m) => m.id === action.payload.messageId);
      if (!msg) return;
      msg.stoppedAt = action.payload.stoppedAt ?? new Date().toISOString();
      msg.stoppedViaEntryId = action.payload.viaEntryId;
      // Status moves to completed so the bubble stops pulsing — but
      // `content` is left alone, preserving the streamed body.
      if (msg.status === 'thinking') msg.status = 'completed';
    },
    setSessionKnowledgeBases: (state, action: PayloadAction<{ sessionId: string; knowledgeBaseIds: string[] }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.knowledgeBaseIds = action.payload.knowledgeBaseIds;
        // Sub-Plan E (U6): knowledge-base binding is no longer a
        // SQLite column. We just keep it in Redux + write a sidecar
        // file when the live Pi session asks for it. Best-effort
        // localStorage so a refresh keeps the binding.
        try {
          if (typeof localStorage !== 'undefined') {
            const key = `clawdao.session.${action.payload.sessionId}.kbIds`;
            localStorage.setItem(key, JSON.stringify(action.payload.knowledgeBaseIds));
          }
        } catch {
          // Ignore quota / private-mode errors.
        }
      }
    },
    setSessionRetrievedChunks: (state, action: PayloadAction<{ sessionId: string; chunks: RetrievedChunkMeta[] }>) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.lastRetrievedChunks = action.payload.chunks;
      }
    },
    bindImSession: (
      state,
      action: PayloadAction<{
        sessionId: string;
        conversationId: string;
        platform: string;
        employeeId: string;
      }>
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.conversationId = action.payload.conversationId;
        session.platform = action.payload.platform;
        session.employeeId = action.payload.employeeId;
      }
    },
    updateImSessionEmployee: (
      state,
      action: PayloadAction<{ sessionId: string; employeeId: string }>
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        session.employeeId = action.payload.employeeId;
      }
    },
    addSessionArtifactFiles: (
      state,
      action: PayloadAction<{ sessionId: string; paths: string[] }>
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (session) {
        const existing = new Set(session.artifactFilePaths || []);
        for (const p of action.payload.paths) {
          existing.add(p);
        }
        session.artifactFilePaths = Array.from(existing);
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(createSession.fulfilled, (state, action) => {
        state.sessions.unshift(action.payload);
        state.activeSessionId = action.payload.id;
      })
      .addCase(loadSessions.fulfilled, (state, action) => {
        // ⭐⭐⭐ v1.0.39 —— **合并**，不再是「整体替换」。
        //
        // 真机 2026-12-11：CEO 派了 3 单 ⇒ 磁盘上有 3 个任务会话文件、`/api/sessions`
        // 也返回它们，但员工页一条都看不见 —— 因为列表只在**启动时**加载一次，
        // 而「整体替换」还会把**前端自建、还没落盘**的会话冲掉。
        //
        // ⇒ 现在：① 合并（保住本地会话）② 员工页每次进入都重新同步（数据源 = 后端）。
        state.sessions = mergeSessionList(state.sessions, action.payload ?? []);
      })
      .addCase(deleteSession.fulfilled, (state, action) => {
        state.sessions = state.sessions.filter((s) => s.id !== action.payload);
        if (state.activeSessionId === action.payload) {
          state.activeSessionId = state.sessions.length > 0 ? state.sessions[0].id : null;
        }
      });
  },
});

export const { setActiveSession, upsertSession, markSessionExtracted, addMessage, updateMessage, setMessageStopped, updateSessionTitle, setSessionProjectId, setSessionArchived, archiveSessions, setSessionChatParamsOverride, setSessionReasoningOn, setSessionThinkingLevel, setSessionModelOverride, setSessionGoalId, setSessionAllowBrowser, setSessionAllowComputerUse, setSessionAlwaysApprove, setSessionAgentIds, setSessionKnowledgeBases, setSessionRetrievedChunks, bindImSession, updateImSessionEmployee, addSessionArtifactFiles, addToolCall, setDraftProjectId, clearDraftProjectId } = sessionSlice.actions;

// ── Project-aware Selectors (v1.0.23+ 项目 Tab 重构) ─────

/**
 * 按项目 ID 分组会话
 * 返回 { [projectId: string]: Session[] }，无 projectId 的归入 'unassigned'
 */
export const selectSessionsByProject = (state: RootState): Record<string, Session[]> => {
  const groups: Record<string, Session[]> = {};
  for (const session of state.session.sessions) {
    const key = session.projectId || 'unassigned';
    if (!groups[key]) groups[key] = [];
    groups[key].push(session);
  }
  return groups;
};

/**
 * 获取指定项目下的会话列表
 */
export const selectSessionsByProjectId =
  (projectId: string) =>
  (state: RootState): Session[] =>
    state.session.sessions.filter((s) => s.projectId === projectId);

/**
 * 获取未归类（无 projectId）的会话
 */
export const selectUnassignedSessions = (state: RootState): Session[] =>
  state.session.sessions.filter((s) => !s.projectId);

export default sessionSlice.reducer;
