/**
 * services/chat/chatTaskRegistry.ts — v1.0.28
 *
 * Runtime registry for in-flight chat tasks. Decouples task lifecycle
 * (abort / placeholder tracking / processing state) from any single
 * React component so tasks keep running while the user navigates
 * between views (老板 / 员工 / 会话 / 任务 / 空间 / 能力 / 应用 / 发现).
 *
 * ## Why a runtime singleton?
 *
 * Before v1.0.28, three chat axes (SessionPanel / CEO chat /
 * useActiveChatSession) each held their `AbortController` /
 * `pendingPlaceholders` / `textBuffer` in component-local `useRef`s.
 * When the user navigated away, the panel unmounted, refs were GC'd,
 * the module-bus listener was unhooked, and the in-flight task looked
 * "stopped" — even though the underlying sidecar SSE was still
 * streaming and the model was still consuming tokens. Coming back to
 * the panel left a stale "处理中..." state.
 *
 * `chatTaskRegistry` is the single source of truth. Components read
 * from it (via `useChatTaskStatus`) and dispatch through the existing
 * Redux slices (`session` / `ceoChat` / `chatSession`); the registry
 * itself only owns the **lifecycle** handles that have to survive
 * component unmounts.
 *
 * ## What lives here vs Redux
 *
 * | Lives here (runtime)         | Lives in Redux (data)              |
 * |------------------------------|------------------------------------|
 * | `aborter` (callable)         | message text / tool calls / status |
 * | `placeholders` (id + status) | session messages                   |
 * | `isProcessing` flag          | session metadata                   |
 * | `subscribers` (UI listeners) | persistence (Tauri Store / IDB)    |
 *
 * Per-message content stays in Redux — the registry doesn't replicate
 * data, it just tracks which messages are "live" and how to cancel
 * them.
 *
 * ## Scope
 *
 * This file only does lifecycle tracking. It does NOT dispatch
 * Redux actions on its own; callers (`SessionPanel`,
 * `useCeoChat`, ...) read here for cancellation and presence, and
 * keep using their existing `dispatch` for message content. This
 * keeps the data flow one-way and the registry trivial to reason
 * about.
 *
 * ## Future
 *
 * When `chatSession.slice` graduates from `CLAWDOO_CHAT_UNIFIED=1`
 * to default-on, the per-axis `aborter` slots can collapse into
 * the unified slice — the registry API stays the same.
 */

// ⭐ v1.0.34 / plan 105 —— 类型与纯函数拆到 `chatTaskRegistry.types.ts`
// （800 行硬门槛）⇒ 这里**原样 re-export**，公共 API 一字不变。
import {
  normalizeOutcome,
  STOP_NOTE_NOT_RUNNING,
  STOP_NOTE_STOPPING,
  STOP_NOTE_UNCONFIRMED,
  CEO_MODULE_KEY,
  type AborterOutcome,
  type ModuleKey,
  type RegisterTaskInput,
  type TaskEntry,
  type TaskPlaceholder,
} from './chatTaskRegistry.types';

export {
  normalizeOutcome,
  STOP_NOTE_NOT_RUNNING,
  STOP_NOTE_STOPPING,
  STOP_NOTE_UNCONFIRMED,
  CEO_MODULE_KEY,
  type AborterOutcome,
  type ModuleKey,
  type RegisterTaskInput,
  type TaskEntry,
  type TaskPlaceholder,
};

export class ChatTaskRegistry {
  private tasks = new Map<string, TaskEntry>();
  /**
   * ponytail: global subscribers that want to know when ANY
   * task's lifecycle changes (used by RightPanel to badge
   * every running session in the list, even ones not currently
   * mounted). Cleared on `__resetForTests`. Single-instance
   * use — components that need per-session reactivity should
   * use `subscribe(sessionId, ...)` instead, which is cheaper.
   */
  private globalSubscribers = new Set<() => void>();

  // ── Registration ───────────────────────────────────────────────

  /**
   * Register a new in-flight task. Idempotent on the same
   * `sessionId` — if a task is already registered it gets
   * overwritten (the caller is asserting "I am now the active
   * task for this session"). The previous task's `aborter` is
   * called defensively before the new one is installed.
   */
  register(input: RegisterTaskInput): TaskEntry {
    const existing = this.tasks.get(input.sessionId);
    if (existing) {
      try { existing.aborter(); } catch { /* old task already dead */ }
    }

    const aborters = new Map<ModuleKey, () => AborterOutcome | Promise<AborterOutcome>>();
    const entry: TaskEntry = {
      sessionId: input.sessionId,
      aborter: () => this.runAllAborters(entry),
      aborters,
      placeholders: new Map(),
      isProcessing: true,
      startedAt: Date.now(),
      subscribers: new Set(),
      alive: true,
      viaEntryId: input.viaEntryId,
    };

    if (input.placeholder) {
      entry.placeholders.set(input.placeholder.moduleKey, {
        msgId: input.placeholder.msgId,
        status: 'thinking',
        cancelled: false,
        startedAt: new Date().toISOString(),
      });
      aborters.set(input.placeholder.moduleKey, input.aborter);
    } else {
      aborters.set('__primary__', input.aborter);
    }

    this.tasks.set(input.sessionId, entry);
    this.notify(input.sessionId);
    return entry;
  }

  // ── Concurrent turns (v1.0.34 / plan 105) ───────────────────────

  /**
   * ⭐⭐⭐ v1.0.34 / plan 105 —— **开始一轮**（可与同会话的其它轮**并发**）。
   *
   * ⚠️⚠️ **为什么不能继续用 `register()`**（真机 2026-11-10 10:22~10:25）：
   *
   * `register()` 的语义是「**覆盖**」：
   * ① 新一轮进来时**调用上一轮的 aborter** ⇒ 上一轮被**中途杀掉**；
   * ② **替换整个 placeholders map** ⇒ 上一轮的占位消失
   *    ⇒ 那个气泡**永远停在「正在思考」**（用户截图里 3 个卡住的气泡）。
   *
   * 而员工路径的**设计意图**恰恰相反（见 `SessionPanel` 的注释）：
   * 「我们**希望**同会话允许多条在飞消息 —— SDK 会排队，用户每条消息
   * 得到一个『正在思考』占位，这正是想要的可视信号」。
   *
   * ⇒ **意图与实现相反** —— 这就是本轮的病根之一。
   *
   * ⇒ 现在拆成两个语义：
   * - `register()`：**替换**（CEO 路径靠它「新轮取代旧轮」）—— **行为不变**；
   * - `beginTurn()`：**追加**（员工路径用）—— 不杀任何在跑的轮。
   *
   * @param moduleKey **每轮唯一**（同一角色的两轮不能用同一个 key，
   *   否则第二轮会把第一轮的占位顶掉 ⇒ 第一轮永远收不到回复）。
   */
  beginTurn(input: {
    sessionId: string;
    moduleKey: ModuleKey;
    msgId: string;
    /** 本轮的指纹（用于「同内容重发」判据）。 */
    fingerprint?: string;
    /** 本轮的中止句柄（点「停止」时要停掉它）。 */
    aborter?: () => AborterOutcome | Promise<AborterOutcome>;
    /** 本轮实际走的模型入口（供停止时如实告知计费归属）。 */
    viaEntryId?: string;
  }): TaskEntry {
    let entry = this.tasks.get(input.sessionId);
    if (!entry) {
      entry = {
        sessionId: input.sessionId,
        aborter: () => this.runAllAborters(entry!),
        aborters: new Map(),
        placeholders: new Map(),
        isProcessing: true,
        startedAt: Date.now(),
        subscribers: new Set(),
        alive: true,
      };
      this.tasks.set(input.sessionId, entry);
    }
    // ⭐ **不**调用旧 aborter —— 同会话的其它轮**继续跑**。
    entry.placeholders.set(input.moduleKey, {
      msgId: input.msgId,
      status: 'thinking',
      cancelled: false,
      startedAt: new Date().toISOString(),
      ...(input.fingerprint ? { fingerprint: input.fingerprint } : {}),
    });
    if (input.aborter) {
      entry.aborters.set(input.moduleKey, input.aborter);
    }
    if (input.viaEntryId) {
      entry.viaEntryId = input.viaEntryId;
    }
    entry.isProcessing = true;
    entry.alive = true;
    this.notify(input.sessionId);
    return entry;
  }

  /**
   * ⭐ v1.0.34 / plan 105 —— **结束一轮**（按 msgId 精确）。
   *
   * - 只清**属于本轮**的占位（`msgId` 不匹配 ⇒ 不动）——
   *   与 `endModule()` 同一把钥匙（fix-42 的教训：按 id 精确，别按 key 猜）；
   * - 同时摘掉本轮的中止句柄；
   * - 该会话**再无活占位** ⇒ 结束条目（`isProcessing` 归 false）。
   */
  endTurn(sessionId: string, moduleKey: ModuleKey, msgId?: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    const ph = entry.placeholders.get(moduleKey);
    if (ph && (msgId === undefined || ph.msgId === msgId)) {
      entry.placeholders.delete(moduleKey);
      entry.aborters.delete(moduleKey);
    }
    if (entry.placeholders.size === 0) {
      this.finish(sessionId);
      return;
    }
    this.notify(sessionId);
  }

  /**
   * ⭐ v1.0.34 / plan 105 —— 该会话是否有**同内容**的轮次正在跑。
   *
   * 判重链的第二段（第一段是 `sendGuard`：覆盖「派发之前」的窗口）。
   * ⇒ 回合**已经在跑**时，用户再点一次同样的内容 ⇒ 不再发第二条。
   */
  hasLiveTurnWithFingerprint(sessionId: string, fingerprint: string): boolean {
    if (!fingerprint) return false;
    const entry = this.tasks.get(sessionId);
    if (!entry) return false;
    for (const [, ph] of entry.placeholders) {
      if (ph.status !== 'thinking') continue;
      if (ph.fingerprint === fingerprint) return true;
    }
    return false;
  }

  /**
   * 调用该会话**所有**在跑轮次的中止句柄。
   *
   * 结论取第一个「有话说」的（true / false）；一个都说不清 ⇒ `undefined`
   * （由 `abort()` 归一化成 `null` = 「不知道」）。
   */
  private runAllAborters(
    entry: TaskEntry,
  ): AborterOutcome | Promise<AborterOutcome> {
    const list = [...entry.aborters.values()];
    if (list.length === 0) return undefined;
    let first: AborterOutcome | Promise<AborterOutcome> | undefined;
    for (const ab of list) {
      try {
        const r = ab();
        if (r && typeof (r as Promise<AborterOutcome>).then === 'function') {
          const p = Promise.resolve(r).catch(() => undefined);
          if (first === undefined) first = p;
        } else if (first === undefined) {
          first = r;
        }
      } catch (err) {
        console.warn('[chatTaskRegistry] aborter threw:', err);
      }
    }
    return first;
  }

  // ── Placeholder tracking ───────────────────────────────────────

  /** Add or replace a placeholder on an already-registered task. */
  setPlaceholder(sessionId: string, moduleKey: ModuleKey, msgId: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    entry.placeholders.set(moduleKey, {
      msgId,
      status: 'thinking',
      cancelled: false,
      startedAt: new Date().toISOString(),
    });
    this.notify(sessionId);
  }

  /**
   * Mark a placeholder as cancelled. Late events for that
   * `msgId` should be dropped at the dispatch boundary — see
   * `isPlaceholderCancelled`.
   */
  markPlaceholderCancelled(sessionId: string, moduleKey: ModuleKey): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    const ph = entry.placeholders.get(moduleKey);
    if (!ph) return;
    ph.cancelled = true;
    ph.status = 'cancelled';
    this.notify(sessionId);
  }

  /**
   * Mark a placeholder as finished (completed / failed). Callers
   * should also `clearPlaceholder` once they've dispatched the
   * final `updateMessage({ status: 'completed' | 'failed' })`
   * so the next turn doesn't see a stale `moduleKey`.
   */
  completePlaceholder(
    sessionId: string,
    moduleKey: ModuleKey,
    status: 'completed' | 'failed',
  ): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    const ph = entry.placeholders.get(moduleKey);
    if (!ph) return;
    ph.status = status;
    this.notify(sessionId);
  }

  /** Remove a placeholder entirely (next turn can re-use the key). */
  clearPlaceholder(sessionId: string, moduleKey: ModuleKey): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    entry.placeholders.delete(moduleKey);
    this.notify(sessionId);
  }

  /**
   * ⭐ v1.0.33 / fix-40 —— **结束某个模块在某个会话里的回合**。
   *
   * 为什么要有它（用户 2026-10-28 19:34 截图：「这条会话就一直是运行状态，
   * 且无法停止」）：
   *
   * 修复前 `useCeoChat` 的收尾是**手写两步**：
   *
   * ```ts
   * chatTaskRegistry.clearPlaceholder(sessionId, 'ceo');
   * const entry = chatTaskRegistry.getEntry(sessionId);
   * if (entry && entry.placeholders.size === 0) chatTaskRegistry.finish(sessionId);
   * ```
   *
   * ⭐ 「清占位」与「结束条目」被拆成两步 ⇒ 中间任何一步被跳过
   * （异常 / 提前 return / 条件写错）⇒ 条目**永远停在 `isProcessing = true`**
   * ⇒ 右栏「运行中」永不消失、停止按钮调用的是一个已结束回合的 aborter ⇒ **空转**。
   *
   * ⇒ 现在收敛成**一次调用**：清占位 + 「再无占位就结束条目」**原子地**做完。
   *
   * @param moduleKey 不传 = 结束该会话的**所有**模块。
   * @param msgId ⭐ fix-42 —— **只结束属于本轮的那个占位**。
   *
   * ⚠️⚠️ **为什么需要它**（真机 2026-10-29 10:16~10:25）：
   * 收尾原本被「我是不是当前回合」整段门控 ⇒ 一旦同会话又开了一轮，
   * 上一轮的清理被**整段跳过** ⇒ 本地 `processing` 标志与占位 id
   * 永远停在「在跑」⇒ 界面永远「运行中 / 处理中 / 正在梳理思路」。
   *
   * ⇒ 现在收尾**按占位 id 精确化**：只删**本轮那个 msgId** 的占位
   * ⇒ 既不会清掉新一轮的占位，**也不会**把自己的留在那儿。
   */
  endModule(sessionId: string, moduleKey?: ModuleKey, msgId?: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    if (moduleKey === undefined) {
      entry.placeholders.clear();
    } else {
      const ph = entry.placeholders.get(moduleKey);
      // ⭐ fix-42 —— 只有「这个占位确实属于本轮」才删。
      if (ph && (msgId === undefined || ph.msgId === msgId)) {
        entry.placeholders.delete(moduleKey);
      }
    }
    // ⭐ 条目里再无活着的占位 ⇒ 这个会话**真的没有在跑的回合** ⇒ 结束条目。
    //   （`finish()` 会把 `isProcessing` 置 false 并把条目从 Map 里摘掉。）
    if (entry.placeholders.size === 0) {
      this.finish(sessionId);
      return;
    }
    this.notify(sessionId);
  }

  /**
   * ⭐ v1.0.33 / fix-40 —— 「这个会话有活着的占位吗」= **「它在跑吗」的单一判据**。
   *
   * ⚠️ 为什么不用 `entry.isProcessing`：
   *   `entry.isProcessing` 只能被 `finish()` 置 false，而 `finish()` 有**多条**调用路径
   *   ⇒ 一旦哪条路径漏了，状态就**永久**停在 true（用户实锤：「一直是运行状态」）。
   *   而「有没有活着的占位」是**回合本身的直接证据** —— 回合结束必然清占位。
   *
   * ⭐ 右栏徽章（`right-panel.tsx`）与 CEO 面板（`useCeoChat`）**必须同源** ——
   *   fix-38 的教训：「同一份真相源被漏掉一处」⇒ 两处显示不一致 ⇒ 用户以为卡死。
   *
   * @param moduleKey 不传 = 该会话**任意**模块有活着的占位就算。
   */
  hasLivePlaceholder(sessionId: string, moduleKey?: ModuleKey): boolean {
    const entry = this.tasks.get(sessionId);
    if (!entry) return false;
    for (const [key, ph] of entry.placeholders) {
      if (moduleKey !== undefined && key !== moduleKey) continue;
      if (ph.status === 'thinking') return true;
    }
    return false;
  }

  // ── Cancellation ───────────────────────────────────────────────

  /**
   * Trigger the task's `aborter` and mark every live placeholder
   * as cancelled. The dispatch layer (caller) is responsible for
   * painting the `⏹ 已停止` footnote via `setMessageStopped`.
   *
   * `aborter` may throw if the underlying transport was already
   * closed — we swallow because the user already pressed stop,
   * and the throw is informational at best.
   *
   * ⭐ v1.0.33 / fix-32 W4：
   * - **aborter 仍然被「同步」调用**（不等它 settle）⇒ 既有调用点
   *   （例如 `abort()` 紧跟 `finish()`）的时序**不变**；
   * - 但 `abort()` 现在返回一个 Promise，**透传 aborter 的结果**
   *   （`{ cancelled }`）⇒ 界面可以如实告诉用户「后台到底停没停」。
   */
  abort(sessionId: string): Promise<AborterOutcome> {
    const entry = this.tasks.get(sessionId);
    // ⭐⭐⭐ fix-42 —— **没有 entry ⇒ 后台本来就没有在跑的任务**。
    //
    // ⚠️⚠️ 真机 2026-10-29 10:25:01（用户截图）：
    // 「⚠️ 停止请求未送达（后台可能仍在运行）」—— 而真相是**后台 10:16:09 就停了**。
    // 旧实现返回 `undefined` ⇒ 前端三档判据里 `cancelled === undefined`
    // ⇒ 落到「未送达」这一档 ⇒ **语义正好反了**。
    //
    // ⇒ 现在如实回传 `{ cancelled: false }`（「后台没有运行中的任务」）。
    if (!entry) return Promise.resolve({ cancelled: false });
    for (const [, ph] of entry.placeholders) {
      if (ph.status === 'thinking') {
        ph.cancelled = true;
        ph.status = 'cancelled';
      }
    }
    // ⭐ v1.0.34 / plan 105 —— **停掉该会话的所有在跑轮次**
    // （同会话可以并发多轮 ⇒ 只停一个会漏）。
    const aborters = [...entry.aborters.values()];
    if (aborters.length === 0) {
      this.notify(sessionId);
      return Promise.resolve({ cancelled: null });
    }
    // ⚠️ aborter 仍然被「同步」调用（不等它 settle）⇒ 既有调用点的时序不变。
    const asyncResults: Promise<AborterOutcome>[] = [];
    let syncCancelled: boolean | null | undefined;
    let threw = false;
    for (const ab of aborters) {
      try {
        const r = ab();
        if (r && typeof (r as Promise<AborterOutcome>).then === 'function') {
          asyncResults.push(
            Promise.resolve(r)
              .then((v) => normalizeOutcome(v))
              .catch(() => ({ cancelled: null }) as AborterOutcome),
          );
        } else {
          const c = (r as { cancelled?: boolean | null } | undefined)?.cancelled;
          if (c === true) syncCancelled = true;
          else if (c === false && syncCancelled === undefined) syncCancelled = false;
        }
      } catch (err) {
        // ⭐ fix-42 —— 抛错 = **不知道** ⇒ 如实回传 `null`（未送达）。
        threw = true;
        console.warn('[chatTaskRegistry] aborter threw:', err);
      }
    }
    this.notify(sessionId);
    const syncPart: AborterOutcome =
      threw && syncCancelled === undefined
        ? { cancelled: null }
        : syncCancelled === undefined
          ? { cancelled: null }
          : { cancelled: syncCancelled };
    if (asyncResults.length === 0) return Promise.resolve(syncPart);
    return Promise.all(asyncResults).then((outs) => {
      // ⭐ 第一个「后台说了」的结论优先（true > false > 不知道）。
      for (const o of outs) {
        const c = (o as { cancelled?: boolean | null } | undefined)?.cancelled;
        if (c === true) return { cancelled: true };
      }
      for (const o of outs) {
        const c = (o as { cancelled?: boolean | null } | undefined)?.cancelled;
        if (c === false) return { cancelled: false };
      }
      return syncPart;
    });
  }

  // ── Lifecycle ───────────────────────────────────────────────────

  /**
   * ⭐⭐⭐ fix-42 —— **让这条会话「不再显示为运行中」，但保留 aborter**。
   *
   * ⚠️⚠️ **为什么不能直接用 `finish()`**：`finish()` 会把条目从 Map 里删掉
   * ⇒ **aborter 也就没了** ⇒ 用户再点一次「停止」会得到
   * 「后台没有运行中的任务」—— 而后台**可能还在跑**（取消请求失败时）。
   *
   * ⚠️ 真机 2026-10-29 10:25:01（用户截图）：界面一直「运行中 / 处理中 /
   * 正在梳理思路」，而后台 10:16:09 就停了 ⇒ 用户第二次点停止还收到
   * 「⚠️ 停止请求未送达（后台可能仍在运行）」—— **纯前端残留**。
   *
   * ⇒ 用户点了停止 ⇒ 界面**必须**收敛（这是用户明确表达的「到此为止」），
   * 但**后台结论仍要如实回传**（`abort()` 的三态不变）。
   *
   * ⇒ 与 `finish()` 的区别：**保留条目与 aborter**，只把「在跑」的表象清掉。
   * 条目最终仍由 `finish()`（回合正常收尾时）回收 ⇒ 不会无界增长。
   */
  settle(sessionId: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    entry.isProcessing = false;
    entry.placeholders.clear();
    this.notify(sessionId);
  }

  /**
   * Mark the task as fully done. Drops all placeholders and flips
   * `isProcessing` to false. Idempotent. Does NOT call `aborter`
   * — that's only for user-initiated stops; natural completion
   * lets the SDK settle on its own.
   *
   * Frees the entry after notifying — without this, every
   * sessionId ever registered accumulates (aborter closure +
   * subscribers Set + placeholders Map), and `activeCount()`'s
   * linear scan grows monotonically. Re-registering the same
   * sessionId creates a fresh entry via the normal `register`
   * path; we never read from a finished entry after `notify`.
   */
  finish(sessionId: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    entry.isProcessing = false;
    entry.alive = false;
    entry.placeholders.clear();
    // ⭐ v1.0.34 / plan 105 —— 中止句柄集合一并清空
    // （否则条目复活时会带着上一批的陈旧句柄）。
    entry.aborters.clear();
    this.notify(sessionId);
    // ponytail: free entry — bounded by `register()`-per-session,
    // not per-task. Stops the unbounded Map growth that pushed
    // RSS into the GB range after long sessions.
    this.tasks.delete(sessionId);
  }

  // ── Reads ───────────────────────────────────────────────────────

  getEntry(sessionId: string): TaskEntry | undefined {
    return this.tasks.get(sessionId);
  }

  isProcessing(sessionId: string): boolean {
    return this.tasks.get(sessionId)?.isProcessing ?? false;
  }

  /**
   * v1.0.29 (plan 045) — count the in-flight tasks across every
   * session. Used by the graceful-close handshake (Rust
   * `lifecycle::confirm_close_window`) to decide whether to show
   * the "X 个会话正在运行" confirmation dialog. Linear scan; the
   * registry tops out at O(active sessions), typically ≤ 5.
   */
  activeCount(): number {
    let n = 0;
    for (const entry of this.tasks.values()) {
      if (entry.isProcessing) n += 1;
    }
    return n;
  }

  /**
   * v1.0.29 (plan 045) — snapshot every sessionId that currently
   * has an in-flight task. Paired with `abort(sessionId)` for
   * the "停止所有任务并退出" close button. The returned list is a
   * copy; callers can iterate without worrying about concurrent
   * `finish()` calls mutating the registry mid-loop.
   */
  listActiveSessions(): string[] {
    const out: string[] = [];
    for (const [sessionId, entry] of this.tasks) {
      if (entry.isProcessing) out.push(sessionId);
    }
    return out;
  }

  getPlaceholder(sessionId: string, moduleKey: ModuleKey): TaskPlaceholder | undefined {
    return this.tasks.get(sessionId)?.placeholders.get(moduleKey);
  }

  /**
   * Returns true if the placeholder has been cancelled (the user
   * clicked 停止). The dispatch layer checks this before applying
   * a late `output:gen-ai:chat:message` text delta to the
   * cancelled bubble — so a stop click paints "⏹ 已停止" and
   * late SSE chunks don't overwrite the footnote.
   */
  isPlaceholderCancelled(sessionId: string, moduleKey: ModuleKey): boolean {
    return this.getPlaceholder(sessionId, moduleKey)?.cancelled ?? false;
  }

  // ── React subscription ─────────────────────────────────────────

  /**
   * Subscribe a React component to changes in a task. The listener
   * is invoked synchronously on every `register` /
   * `setPlaceholder` / `completePlaceholder` / `markPlaceholderCancelled`
   * / `abort` / `finish` call. Returns the unsubscribe function.
   *
   * Usage:
   * ```ts
   * useEffect(() => {
   *   if (!activeSessionId) return;
   *   return chatTaskRegistry.subscribe(activeSessionId, () => {
   *     forceUpdate();
   *   });
   * }, [activeSessionId]);
   * ```
   */
  subscribe(sessionId: string, listener: () => void): () => void {
    const entry = this.tasks.get(sessionId);
    if (!entry) {
      // Subscribe to a not-yet-existent task — return a noop.
      // The listener will not fire until the task is registered,
      // and components handle "no task registered" via
      // `isProcessing() === false` on their first render.
      return () => {};
    }
    entry.subscribers.add(listener);
    return () => {
      const e = this.tasks.get(sessionId);
      e?.subscribers.delete(listener);
    };
  }

  /**
   * ponytail: global subscribe — fires for EVERY lifecycle change
   * (register / setPlaceholder / completePlaceholder /
   * markPlaceholderCancelled / abort / finish). Used by surfaces
   * that need to reflect the running set of sessions as a whole
   * (e.g. RightPanel's session list badges — it must know when
   * ANY session flips isProcessing without mounting a hook for
   * each one).
   *
   * Returns the unsubscribe function. The listener is invoked
   * synchronously inside every notify call, so wrap your
   * callback in `queueMicrotask` if the body must not run while
   * the registry is mid-mutation.
   */
  subscribeAll(listener: () => void): () => void {
    this.globalSubscribers.add(listener);
    return () => {
      this.globalSubscribers.delete(listener);
    };
  }

  // ── Test / dev helpers ─────────────────────────────────────────

  /** Wipe every entry. Only intended for test teardown. */
  __resetForTests(): void {
    this.tasks.clear();
    this.globalSubscribers.clear();
  }

  /** All known session ids — for the badge in the sidebar. */
  activeSessionIds(): string[] {
    return Array.from(this.tasks.keys());
  }

  private notify(sessionId: string): void {
    const entry = this.tasks.get(sessionId);
    if (!entry) return;
    for (const cb of entry.subscribers) {
      try { cb(); } catch (err) {
        console.error('[chatTaskRegistry] subscriber error:', err);
      }
    }
    // ponytail: also fan-out to global subscribers (e.g.
    // RightPanel's session-list badge). Errors here are isolated
    // so one bad subscriber can't block the others.
    for (const cb of this.globalSubscribers) {
      try { cb(); } catch (err) {
        console.error('[chatTaskRegistry] global subscriber error:', err);
      }
    }
  }
}

/**
 * Process-wide singleton. Components import this directly; tests
 * construct their own `new ChatTaskRegistry()` to avoid leakage.
 */
export const chatTaskRegistry = new ChatTaskRegistry();
