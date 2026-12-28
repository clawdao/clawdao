/**
 * store/chatSessionPersistence.ts — v1.0.33 / fix-35
 *
 * 「发消息就卡死」的真根因不在渲染，在**持久化的调度方式**：
 *
 * 现场（2026-10-27，安装版 `net.clawdao` 的 WKWebView LocalStorage）：
 *   - `clawdao.chatSession.sessions.v1` = 3,599,202 字节（UTF-16）；
 *   - localStorage sqlite 已 5.2 MB（配额 ~5 MB），WAL **51 MB**；
 *   - `store/index.ts` 的老逻辑是：**只要任一会话有 execSteps，就在每次
 *     dispatch 的订阅回调里同步写整包**（当年为了「execSteps 不能丢」）。
 *
 * ⇒ 一个 CEO 回合会派发几十上百个 Redux action（tool_call / tool_result /
 *   agentEvents 镜像 / token 计数 …），每一个都触发 1.8 MB `JSON.stringify`
 *   + 3.6 MB `localStorage.setItem` ⇒ 主线程被占满 ⇒ 用户点击任何按钮都
 *   长时间无响应；会话越老、步骤越多，越容易卡（「运行一段时间就卡」）。
 *
 * 这里做两件事：
 *   ① **脏检查（identity gate）**：Redux/Immer 在切片未变时返回**同一个对象**，
 *      所以「本次 dispatch 有没有动 chatSession」可以用一次引用比较判定。
 *      CEO 回合只写 ceoChat / agentEvents ⇒ 整个回合零次序列化。
 *   ② **防抖合并**：真有变化时也只在静默 300 ms 后写一次（尾部写），
 *      并在 `pagehide` / `beforeunload` / `visibilitychange(hidden)` 时
 *      立即 flush ⇒ 刷新/关窗不丢尾部数据。
 *
 * ⚠️ 为什么不是「把 debounce 调大就行」：老 bug 020 的教训是「1 s 防抖 +
 *   重载 ⇒ execSteps 全丢」，所以必须有 flush 兜底；单靠调大窗口只是把
 *   数据丢失风险换成了卡顿。
 *
 * 纯调度逻辑（不 import store / 不 import slice），所以可以单测。
 */

/** 尾部写窗口：够小，让「刚跑完一步就刷新」也能落在磁盘上。 */
export const CHAT_SESSION_PERSIST_DEBOUNCE_MS = 300;

export interface ChatSessionPersistSchedulerOptions<TState> {
  /** 读当前切片（未挂载时返回 undefined）。 */
  getState: () => TState | undefined;
  /** 真正落盘（生产 = `persistChatSession`）。 */
  persist: (state: TState) => void;
  debounceMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

export interface ChatSessionPersistSchedulerStats {
  /** `notify` 被调用的次数（= store 订阅回调次数）。 */
  notified: number;
  /** 因为切片引用未变而跳过的次数（脏检查的收益，测试会断言它）。 */
  skipped: number;
  /** 决定「需要写」并排进防抖的次数。 */
  scheduled: number;
  /** 真正调用 persist 的次数。 */
  writes: number;
}

export interface ChatSessionPersistScheduler<TState> {
  /** store.subscribe 的回调体：只做脏检查 + 排期，绝不同步写盘。 */
  notify: () => void;
  /** 立即写掉挂起的变更（pagehide / beforeunload / 手动 flush）。 */
  flush: () => void;
  /** 组件/测试卸载时清定时器。 */
  dispose: () => void;
  stats: () => ChatSessionPersistSchedulerStats;
}

export function createChatSessionPersistScheduler<TState>(
  opts: ChatSessionPersistSchedulerOptions<TState>,
): ChatSessionPersistScheduler<TState> {
  const debounceMs = opts.debounceMs ?? CHAT_SESSION_PERSIST_DEBOUNCE_MS;
  const setTimeoutFn = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = opts.clearTimeoutFn ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  /** 上一次「决定要写」的那个切片对象（引用比较用）。 */
  let lastScheduled: TState | undefined;
  let timer: unknown = null;
  let pending = false;
  let disposed = false;

  const counters: ChatSessionPersistSchedulerStats = {
    notified: 0,
    skipped: 0,
    scheduled: 0,
    writes: 0,
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeoutFn(timer);
      timer = null;
    }
  };

  const flush = () => {
    cancel();
    if (!pending) return;
    pending = false;
    const state = opts.getState();
    if (!state) return;
    counters.writes += 1;
    opts.persist(state);
  };

  const notify = () => {
    if (disposed) return;
    counters.notified += 1;
    const state = opts.getState();
    if (!state) return;
    // ⭐ 脏检查：切片没变就直接返回 —— 这是「CEO 回合零写盘」的那一行。
    if (state === lastScheduled) {
      counters.skipped += 1;
      return;
    }
    lastScheduled = state;
    pending = true;
    counters.scheduled += 1;
    cancel();
    timer = setTimeoutFn(() => {
      timer = null;
      flush();
    }, debounceMs);
  };

  const dispose = () => {
    disposed = true;
    pending = false;
    cancel();
  };

  return { notify, flush, dispose, stats: () => ({ ...counters }) };
}
