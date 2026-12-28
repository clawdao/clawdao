import { Store } from '@tauri-apps/plugin-store';
// ⭐ web 形态的存储后端选择（单一形态判据 = services/tauri 的 isWebMode）。
import { isWebMode } from './tauri';

export interface LocalStore {
  getItem<T>(key: string): Promise<T | null>;
  setItem<T>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * 桌面端的存储后端（`tauri-plugin-store` ⇒ `store.bin`）。
 *
 * ⚠️ **只在 Tauri runtime 里可用**：plugin-store 的每个操作都会走
 *   `@tauri-apps/api/core` 的 `invoke` ⇒ 而浏览器里 `window.__TAURI_INTERNALS__`
 *   是 undefined ⇒ 必抛 `Cannot read properties of undefined (reading 'invoke')`。
 */
class TauriLocalStore implements LocalStore {
  private instance: Store | null = null;

  constructor(private readonly fileName: string = 'store.bin') {}

  private async getStore(): Promise<Store> {
    if (!this.instance) this.instance = await Store.load(this.fileName);
    return this.instance;
  }

  async getItem<T>(key: string): Promise<T | null> {
    try {
      const store = await this.getStore();
      const value = await store.get<T>(key);
      return value ?? null;
    } catch (error) {
      console.error('Failed to get item from store:', error);
      return null;
    }
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    try {
      const store = await this.getStore();
      await store.set(key, value);
      await store.save();
    } catch (error) {
      // ⭐ 不 rethrow（2026-12-17 崩溃信号 E3）：落盘调用方多是 **fire-and-forget**
      //   （`store/index.ts` 的设置调度器 `void saveSettings(state)`、聊天会话落盘）
      //   ⇒ 抛出去没人接 ⇒ `unhandledrejection` ⇒ 崩溃采集。
      //   ⇒ 与 getItem / removeItem 一致：失败只降级 + 日志（丢一次持久化 ≠ 该打断调用链）。
      console.error('Failed to set item in store:', error);
    }
  }

  async removeItem(key: string): Promise<void> {
    try {
      const store = await this.getStore();
      await store.delete(key);
      await store.save();
    } catch (error) {
      console.error('Failed to remove item from store:', error);
    }
  }
}

/** web 形态（浏览器）的 localStorage 键前缀 —— 不与别的本地键打架。 */
export const WEB_STORE_PREFIX = 'clawdao:store:';

/**
 * ⭐⭐ **浏览器形态的存储后端**（2026-12-11，用户报「网页端永远登录不成功」）。
 *
 * ── 为什么必须有它 ────────────────────────────────────────────────────
 * 浏览器形态（访问 :5291 / Vite preview）**没有 Tauri 原生壳** ⇒
 * `tauri-plugin-store` 的每次调用都抛 `reading 'invoke'`（见上面类注释）。
 * 于是 `localStore.setItem` 永远抛错 ⇒ 两条后果：
 *   · `persistSession()`（账号会话的唯一写入点）写不进去 ⇒ 登录回调消费
 *     完成也**落不了盘** ⇒ 界面永远停在「未登录」；
 *   · 启动期那些 `setItem` 的 promise 拒绝 ⇒ 弹「未捕获异常 / Promise 拒绝」。
 *
 * ── 为什么放在这里（不在 accountBridge 里另开一条）──────────────────────
 * `localStore` 是「持久化」这条机制的**唯一实现位置**（ADR-045：凭证只有
 * 一处保管 —— 就是 `localStore` 里的 `auth_state.ddnHub`）。浏览器形态缺的
 * 只是**后端**，不是第二套存储：换后端 ⇒ 所有调用方（账号会话 / 设置 /
 * 会话元数据）一字不改地跟着通。
 *
 * ── 口径 ──────────────────────────────────────────────────────────────
 * · 键加前缀 `clawdao:store:`，避免与其它 localStorage 键（登录 state、
 *   UI 偏好）撞车；
 * · 值是 JSON（与 plugin-store 的语义一致）⇒ 读回来的类型与桌面端相同；
 * · 同源共享（同一浏览器的多个标签页看到同一份）—— 这正是 web 形态想要的。
 */
class WebLocalStore implements LocalStore {
  constructor(private readonly prefix: string = WEB_STORE_PREFIX) {}

  async getItem<T>(key: string): Promise<T | null> {
    try {
      const raw = window.localStorage.getItem(this.prefix + key);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch (error) {
      console.error('Failed to get item from web store:', error);
      return null;
    }
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    try {
      window.localStorage.setItem(this.prefix + key, JSON.stringify(value));
    } catch (error) {
      // ⭐ 不 rethrow（同上）：配额满 / 存储被禁 —— 只降级 + 日志，别打断调用链。
      console.error('Failed to set item in web store:', error);
    }
  }

  async removeItem(key: string): Promise<void> {
    try {
      window.localStorage.removeItem(this.prefix + key);
    } catch (error) {
      console.error('Failed to remove item from web store:', error);
    }
  }
}

/**
 * 当前形态该用哪个后端。
 *
 * ⚠️ **每次调用都重新判**（不缓存）：判据只有 `isWebMode()` 一处
 *   （`services/tauri`），它在测试里可被 `__CLAWDAO_FORCE_WEB_MODE__` 拨动
 *   ⇒ 缓存会把测试之间的形态串在一起。
 */
function pickBackend(tauri: LocalStore, web: LocalStore): LocalStore {
  // ⚠️ 本仓大量测试把 `services/tauri` **整体** mock 成只剩 `{ invoke }`
  //   ⇒ 访问 `isWebMode` 会抛（vitest 对 mock 缺失的导出直接抛错）
  //   ⇒ 按**桌面**后端处理（保持那些测试的原行为，别把它们全打挂）。
  let isWeb = false;
  try {
    isWeb = isWebMode();
  } catch {
    isWeb = false;
  }
  return isWeb ? web : tauri;
}

class LocalStoreService implements LocalStore {
  constructor(
    private readonly tauri: LocalStore,
    private readonly web: LocalStore,
  ) {}

  async getItem<T>(key: string): Promise<T | null> {
    return pickBackend(this.tauri, this.web).getItem<T>(key);
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    return pickBackend(this.tauri, this.web).setItem<T>(key, value);
  }

  async removeItem(key: string): Promise<void> {
    return pickBackend(this.tauri, this.web).removeItem(key);
  }
}

/**
 * 默认的持久化存储（`store.bin`）—— 设置 / 会话元数据 / 账号会话。
 */
export const localStore = new LocalStoreService(
  new TauriLocalStore('store.bin'),
  new WebLocalStore(WEB_STORE_PREFIX),
);

/**
 * ⭐ v0.1.41 —— 另开一份**同机制、不同文件**的存储。
 *
 * ── 为什么需要它 ───────────────────────────────────────────────
 * 附件草稿里是图片的 base64 data URL（**动辄几 MB**），而 `localStore`
 * (`store.bin`) 每次 `save()` 都整份重写 —— 把它撑到几 MB 会把「改一次设置」
 * 变成一次几 MB 的磁盘写入（启动时也要整份解析）。
 * ⇒ 大块的、与设置无关的数据各开一个文件，用的是**同一套后端与 web 回退**
 * （单一机制：不另写一份存储，只是把「文件」这个参数化）。
 *
 * @param fileName 桌面端的存储文件名（例：`attachment-drafts.bin`）
 */
export function createLocalStore(fileName: string): LocalStore {
  return new LocalStoreService(
    new TauriLocalStore(fileName),
    new WebLocalStore(`${WEB_STORE_PREFIX}${fileName}:`),
  );
}
