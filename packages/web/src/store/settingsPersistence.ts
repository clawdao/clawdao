/**
 * store/settingsPersistence.ts —— **系统设置落盘的唯一调度处**
 * （v1.0.37 / plan 150）。
 *
 * ── 为什么需要这个模块 ────────────────────────────────────────────────────
 *
 * 现场（2026-11-25，用户图 4）：「设置页**没有保存按钮**，离开再回来就恢复了」。
 * 本机 `store.bin` 实测：`app_settings.voice` = `{}`、`permissions` / `taskExecution` /
 * `embeddedRuntimes` 全是**默认值** ⇒ 用户在这些页面改过的东西**从未进过磁盘**。
 *
 * 根因：`settingsSlice.ts` 的 `updateSettings` **只改 redux**。
 * 落盘只有 `persistSettings` thunk（→ `saveSettings()`），
 * 而全仓**只有 2 个组件**调它（`FilePreviewPrefsSection` / `AppearanceTab`）。
 *
 * ⇒ 「每个设置页各自记得调 `saveSettings`」这个约定**必然漏** —— 实测漏了 15 处。
 *   `FilePreviewPrefsSection.tsx:15` 的注释自己就写着：
 *   「只 dispatch `updateSettings` 是不够的：它只改 redux，重启就丢」。
 *
 * ⇒ 本模块把落盘收敛成**一个机制**：谁改了设置都会落盘，页面自己不用记。
 *   （coding-standards §10 单一机制：同一条规矩只保留一份真值。）
 *
 * ── 调度三件套（与 `store/chatSessionPersistence.ts` 同构）────────────────
 *
 *   ① **脏检查**：settings 切片没动 ⇒ 一次序列化都不做
 *      （Redux/Immer 在切片未变时返回**同一个对象** ⇒ 一次引用比较即可）。
 *   ② **300ms 尾部防抖**：逐字输入（语言框 / 唤醒词框 / 滑块）期间只排期，
 *      停下来才写一次 ⇒ **每敲一个字重写整个 store.bin** 的问题不存在。
 *   ③ **立即 flush**：`pagehide` / `beforeunload` / 页面隐藏时立刻落盘
 *      ⇒ 用户改完马上关窗也不丢（bug 020 的老教训：只防抖不 flush ⇒ 尾部数据全丢）。
 *
 * 纯调度逻辑（**不 import store / 不 import slice**）⇒ 可单测。
 */

/** 尾部写窗口：与聊天会话落盘一致（够小，改完立刻关窗也能落盘）。 */
export const SETTINGS_PERSIST_DEBOUNCE_MS = 300;

export interface SettingsPersistSchedulerOptions<TState> {
  /** 读当前**合并后**的设置对象（未加载完时返回 undefined）。 */
  getState: () => TState | undefined;
  /** 真正落盘（生产 = `saveSettings`）。 */
  persist: (state: TState) => void;
  /** 落盘成功后回调（「已保存」提示用）。 */
  onSaved?: (state: TState) => void;
  debounceMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

export interface SettingsPersistSchedulerStats {
  /** `notify` 被调用的次数（= store 订阅回调次数）。 */
  notified: number;
  /** 因为设置对象引用未变而跳过的次数。 */
  skipped: number;
  /** 决定「需要写」并排进防抖的次数。 */
  scheduled: number;
  /** 真正调用 persist 的次数。 */
  writes: number;
}

export interface SettingsPersistScheduler<TState> {
  /** store.subscribe 的回调体：只做脏检查 + 排期，绝不同步写盘。 */
  notify: () => void;
  /** 立即写掉挂起的变更（pagehide / beforeunload / 手动 flush）。 */
  flush: () => void;
  /** 组件/测试卸载时清定时器。 */
  dispose: () => void;
  stats: () => SettingsPersistSchedulerStats;
}

export function createSettingsPersistScheduler<TState>(
  opts: SettingsPersistSchedulerOptions<TState>,
): SettingsPersistScheduler<TState> {
  const debounceMs = opts.debounceMs ?? SETTINGS_PERSIST_DEBOUNCE_MS;
  const setTimeoutFn = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = opts.clearTimeoutFn ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  /** 上一次「决定要写」的那个设置对象（引用比较用）。 */
  let lastScheduled: TState | undefined;
  let timer: unknown = null;
  let pending = false;
  let disposed = false;

  const counters: SettingsPersistSchedulerStats = {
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
    opts.onSaved?.(state);
  };

  const notify = () => {
    if (disposed) return;
    counters.notified += 1;
    const state = opts.getState();
    if (!state) return;
    // ⭐ 脏检查：设置对象没变 ⇒ 直接返回（其它切片的 dispatch 不触发写盘）。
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

/* ------------------------------------------------------------ 多窗口守卫 */

/**
 * 这个窗口**是不是**该负责把设置落盘？
 *
 * ⭐ 浮窗（`/overlay`）是**独立 webview ⇒ 独立 JS 上下文 ⇒ 独立 Redux store**
 *   ⇒ 它的 `settings` 是**浮窗启动时**读到的快照，不是主窗口的当前值。
 *   ⇒ 浮窗一旦落盘，就会把主窗口刚改的新设置**覆盖回磁盘**。
 *
 * ⇒ 只有**主窗口**落盘。浮窗里改设置 ⇒ 走 IPC 让主窗口写（当前浮窗只改
 *   `autoTTS` 这类开关，见 §6 单列项）。
 */
export function isSettingsWriterWindow(pathname: string): boolean {
  return pathname !== '/overlay';
}

/* -------------------------------------------------- 「已保存」提示的事件 */

/** 「已保存」事件的订阅者。 */
export type SettingsSavedListener = (at: number) => void;

const savedListeners = new Set<SettingsSavedListener>();

/** 订阅「已保存」事件（返回取消订阅函数）。 */
export function onSettingsSaved(listener: SettingsSavedListener): () => void {
  savedListeners.add(listener);
  return () => {
    savedListeners.delete(listener);
  };
}

/** 广播「已保存」。 */
export function emitSettingsSaved(): void {
  const at = Date.now();
  for (const listener of savedListeners) {
    try {
      listener(at);
    } catch {
      /* 一个订阅者炸了不能影响其它订阅者 */
    }
  }
}
