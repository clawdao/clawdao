/**
 * services/appVersion.ts —— **应用版本号的唯一读法**（v1.0.33 fix-28）。
 *
 * ## 为什么单独一个模块（而不是在 App.tsx 里直接 invoke）
 *
 * 2026-10-24 用户实测：点「关于」⇒ 「当前版本」永远是 **0.0.0**、
 * 「最新版本」永远停在「获取中…」、**检测更新从来没跑过**。
 *
 * ⭐ 根因不是「更新器坏了」，而是**版本号读不到** + **更新检查被版本号挡住**：
 *
 * ```
 * App mount
 *   └─ invoke('get_app_version')
 *        └─ 这条命令在 sidecar 里有实现 ⇒ 路由表把它改道到 gateway（HTTP）
 *             └─ 桌面端 mount 时 sidecar 往往**还没起来**（Rust 在 setup() 里 spawn）
 *                  └─ fetch 连不上 ⇒ 抛错 ⇒ 旧代码 catch 后**不重试、不回退**
 *                       └─ appVersion 永远 '0.0.0'
 *                            └─ 而更新检查的闸门是 `if (appVersion === '0.0.0') return;`
 *                                 ⇒ 「检测更新」永远不触发
 * ```
 *
 * ⇒ 结论：**版本号只能从「当前二进制」取**（Rust 的 `CARGO_PKG_VERSION`），
 *   它既不依赖 sidecar 起来没有，也不依赖 HTTP / 鉴权 / 令牌是否匹配。
 *
 * ## 口径
 *
 * | 形态 | 首选来源 | 含义 |
 * |---|---|---|
 * | **桌面端**（Tauri） | **原生 IPC** `get_app_version` | Rust `CARGO_PKG_VERSION` —— **用户实际安装的那个二进制**的版本（由 `scripts/sync-version.mjs` 与 `tauri.conf.json` 同版本） |
 * | **浏览器形态** | gateway 路由 `get_app_version` | sidecar 读**包根 `package.json`** 的 `version`（npm 包形态下就是 npm 包版本） |
 *
 * 桌面端**仍保留** gateway 兜底：万一原生 IPC 那条命令在极老的构建里不存在
 * （老于该命令引入的版本），至少还能从 sidecar 拿到一个值。
 *
 * ## ⭐ 哨兵值 `0.0.0` 一律当成「没读到」
 *
 * sidecar 的 `getAppVersion()` 在「找不到包根 `package.json`」时**返回 `'0.0.0'`**
 * （源码 `packages/clawdao/src/server/commands/host-info.ts`）⇒ 那是**失败**，
 * 不是版本号 ⇒ 本模块把它当失败处理，继续往下兜底 ⇒ 绝不让 `0.0.0`
 * 出现在「关于」弹窗里（用户看到的就是「版本信息缺失」）。
 */

import { invoke, invokeNative, isTauriMode } from './tauri';

/** 版本号的来源（用于日志 / 排障）。 */
export type AppVersionSource = 'native' | 'gateway';

export type AppVersionResult = {
  /** 读到的版本号；读不到就是 `null`（**不返回 `'0.0.0'`**）。 */
  version: string | null;
  /** 版本号来自哪条通道；`null` = 两条都没读到。 */
  source: AppVersionSource | null;
  /** 失败原因（人话，用于日志 / 弹窗 tooltip）。 */
  error: string | null;
};

/** sidecar 的「我读不到版本号」哨兵（**不是**一个真实版本）。 */
const UNKNOWN_VERSION = '0.0.0';

/**
 * 单条通道的超时。
 *
 * ⭐ 必须有：gateway 那条路要过 HTTP（可能连不上 / 令牌不匹配 / 挂起）
 * ⇒ 没有超时的话，「关于」弹窗会永远停在「获取中…」。
 */
export const APP_VERSION_FETCH_TIMEOUT_MS = 3000;

/**
 * 校验一个返回值「像不像版本号」。
 *
 * - 必须是字符串；
 * - 去掉空白后非空；
 * - 不能是哨兵 `'0.0.0'`（sidecar 读不到时的兜底值）；
 * - 形状宽松（允许 `1.0.33` / `1.0.33-rc1` / `1.0`），但**必须以数字开头**
 *   —— 这样 `{"webMode":true,...}` 这种哨兵对象 / 错误文本不会被当成版本号。
 */
export function isUsableVersion(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === UNKNOWN_VERSION) return false;
  return /^\d/.test(trimmed);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} 超时（${ms}ms）`)),
      ms,
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

/**
 * 读当前应用版本号。
 *
 * 桌面端：原生 IPC 优先（当前二进制的版本）→ 失败再走 gateway。
 * 浏览器端：只有 gateway 一条路。
 *
 * **永不抛错** —— 读不到就返回 `{version: null, error}` ⇒ 调用方负责展示。
 */
export async function fetchAppVersion(): Promise<AppVersionResult> {
  const errors: string[] = [];

  if (isTauriMode()) {
    try {
      const raw = await invokeNative<unknown>('get_app_version');
      if (isUsableVersion(raw)) {
        return { version: raw.trim(), source: 'native', error: null };
      }
      errors.push(
        `原生 IPC 返回的不是可用版本号（${JSON.stringify(raw)}）`,
      );
    } catch (e) {
      errors.push(`原生 IPC 失败：${describeError(e)}`);
    }
  }

  try {
    const raw = await withTimeout(
      invoke<unknown>('get_app_version'),
      APP_VERSION_FETCH_TIMEOUT_MS,
      '读取版本号',
    );
    if (isUsableVersion(raw)) {
      return { version: raw.trim(), source: 'gateway', error: null };
    }
    errors.push(`gateway 返回的不是可用版本号（${JSON.stringify(raw)}）`);
  } catch (e) {
    errors.push(`gateway 失败：${describeError(e)}`);
  }

  return {
    version: null,
    source: null,
    error: errors.join('；') || '未知原因',
  };
}

/**
 * ⭐ 读当前应用版本号 —— **进程级缓存**版（多处组件要同一个值）。
 *
 * ## 为什么加这一层
 *
 * 「应用版本」在 web 侧有多个消费方（关于面板、应用卡的「需 ClawDao ≥ x」判定、
 * 更新检查……）。每个消费方各调一次 `fetchAppVersion()` ⇒
 * 每个都发一轮原生 IPC / HTTP ⇒ 卡片一多就是 N 次往返。
 *
 * ⇒ 这里缓存**成功读到**的版本号（一次会话内应用版本不会变）；
 *   读失败**不缓存** ⇒ 下次调用会重试（别把一次偶发失败缓存成「永久 0.0.0」）。
 *
 * @returns 版本号；读不到 ⇒ `null`（调用方自己决定怎么表现，**别**当成 0.0.0）。
 */
let cachedVersion: string | null = null;
let inflight: Promise<string | null> | null = null;

export function getAppVersionOnce(): Promise<string | null> {
  if (cachedVersion) return Promise.resolve(cachedVersion);
  if (!inflight) {
    inflight = fetchAppVersion()
      .then((result) => {
        if (result.version && isUsableVersion(result.version)) {
          cachedVersion = result.version.trim();
          return cachedVersion;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** 测试用：清掉缓存（别让上一条用例的结果影响下一条）。 */
export function resetAppVersionCache(): void {
  cachedVersion = null;
  inflight = null;
}
