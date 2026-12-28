/**
 * Tauri updater service.
 *
 * The actual manifest lookup, download and install run in Rust via
 * `commands::updater` (see `apps/desktop/src-tauri/src/commands/updater.rs`).
 * This module is a thin TypeScript wrapper that:
 *
 *   1. Exposes a clean async API for the React side
 *      (`checkForAppUpdate`, `downloadAppUpdate`, `installAppUpdate`,
 *      `getUpdateSettings`, `setUpdateSettings`).
 *
 *   2. Listens to the progress / done / error events emitted by Rust
 *      and broadcasts them to whoever calls `onUpdateEvent`.
 *
 * The frontend used to hand-roll an HTTP `fetch` against a custom
 * `/api/update` endpoint and then `window.open()` the download URL —
 * a half-baked flow that didn't actually update anything. The Rust
 * commands drive the full Tauri updater plugin, which downloads +
 * verifies + stages the bundle on disk and only takes effect after
 * the user explicitly triggers `installAppUpdate` (which exits the
 * process so the staged install can run).
 */
import { invoke } from './tauri';
import { listen, type UnlistenFn } from '@/services/tauri';
import { safeUnlisten } from './tauriUnlisten';

// ── DTOs ──────────────────────────────────────────────────────────────

export type AppUpdateInfo = {
  available: boolean;
  /**
   * ⭐ 2026-11-03 —— 「更新服务器**连不上**」。
   *
   * 这**不是错误**：换域名 / 传产物是服务端的事，用户无能为力 ⇒
   * 前端应当安静地显示「暂时无法检查更新」，**不弹错误框、不打断用户**。
   *
   * Rust 侧为什么这么判：插件（tauri-plugin-updater 2.10.1）虽然会按顺序
   * 遍历所有 endpoint，但只把**传输层**错误记进 `last_error`，HTTP 非 2xx
   * （404/403）不记错 ⇒ 「一个端点不可达 + 另一个端点可达但没有新版本」
   * 最终仍会抛出前者的网络错误 ⇒ 降级必须发生在**我们自己这一层**。
   */
  unavailable?: boolean;
  version?: string;
  notes?: string;
  /** RFC 3339 timestamp from the manifest's `pub_date` (ISO 8601). */
  pubDate?: string;
};

/**
 * Coarse error category returned by `check_app_update`. The dialog
 * uses this to pick the i18n key and decide whether to surface a
 * retry button. `message` is the original error string for the
 * detail view / console.
 */
export type UpdateErrorKind =
  | 'network'
  | 'http'
  | 'badManifest'
  | 'targetMissing'
  | 'badPubkey'
  | 'signature'
  | 'other';

export type UpdateCheckError = {
  kind: UpdateErrorKind;
  message: string;
};

export type UpdateProgress = {
  bytesDownloaded: number;
  contentLength?: number;
  percent: number;
};

/**
 * ⭐ v1.0.37 / plan 161 §2.2 —— **更新通道**。
 *
 * - `stable`（默认）：只推非预发布版本；
 * - `beta`：额外能推预发布版本（用户主动加入测试）。
 */
export type UpdateChannel = 'stable' | 'beta';

export type UpdateSettings = {
  /** Periodic background check on startup + every 12h. Default `true`. */
  autoCheck: boolean;
  /**
   * When `true`, a newly-detected version starts downloading in the
   * background — the user is notified via a red-dot badge + spinner
   * overlay on the account avatar in the sidebar. Clicking the badge
   * opens the update dialog; "Restart now" picks up the staged bundle.
   *
   * Default `false` — the user opts in via Settings → Update.
   * `false` still surfaces a passive badge for the new version, but
   * the actual download only starts when the user clicks "Download"
   * inside the dialog.
   */
  autoDownload: boolean;
  /**
   * A version the user explicitly skipped from the dialog ("Skip this
   * version"). When the manifest's version equals this, we treat it
   * as up-to-date and never auto-pop the dialog. Default `null`.
   */
  skippedVersion?: string | null;
  /**
   * ⭐ v1.0.37 / plan 161 —— **更新通道**（稳定 / 测试）。
   *
   * ⚠️ Rust 侧用 `#[serde(default)]` 兜底 ⇒ 旧 store 文件（没有这个字段）
   *   反序列化出来就是 `stable` ⇒ 这里**必须**给同样的默认值。
   */
  channel: UpdateChannel;
};

export type UpdateEvent =
  | { type: 'progress'; payload: UpdateProgress }
  | { type: 'downloaded'; payload: { version: string } }
  | { type: 'error'; payload: { message: string } };

/**
 * The dialog state machine. Owned by App.tsx; passed into
 * `AppUpdateDialog` for rendering. Transitions:
 *
 *   idle ──check()──▶ checking ──success──▶ upToDate | available | skipped
 *                              └─failure──▶ error
 *   available ──download()──▶ downloading ──progress──▶ downloading
 *                                          ├─done─────▶ downloaded
 *                                          └─error────▶ error
 *   downloaded ──install()──▶ (process exits, new version launches)
 *
 * `skipped` is a soft upToDate — the user clicked "Skip this version"
 * for the version the manifest reported, so the dialog auto-dismisses
 * and the about row is shown as up-to-date until a NEWER version
 * appears.
 */
export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'upToDate' }
  /**
   * ⭐ 2026-11-03 —— 「更新服务器暂时连不上」。
   *
   * **刻意与 `error` 分开**：网络不可达不是错误（用户无能为力）⇒
   * 不弹错误框、不出错误 toast、不画红点，只在「最新版本」那一行安静地
   * 写「暂时无法检查更新」。真正的错误（清单格式坏 / 签名不对 / 平台缺失）
   * 仍然走 `error`。
   */
  | { state: 'unavailable'; message?: string }
  /**
   * ⭐ v1.0.37 / plan 161 —— **控制面说「这台设备现在不用更新」**。
   *
   * ⚠️ **刻意与 `upToDate` 分开**（但**界面文案相同**）：
   *   · 状态机要能区分「查过了、确实最新」与「控制面裁决这台设备不该更新」
   *     （灰度未命中 / 官网还没发版）；
   *   · 但**对用户不暴露灰度**（plan 161 §5.4）⇒ 菜单与「关于」里仍然显示
   *     「已是最新版本」。
   */
  | { state: 'gated' }
  | { state: 'skipped'; version: string }
  | { state: 'available'; version: string; notes?: string; pubDate?: string }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; kind: UpdateErrorKind; message: string };

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = {
  autoCheck: true,
  autoDownload: false,
  skippedVersion: null,
  channel: 'stable',
};

/** Background check cadence. Matches the comment in `UpdateSettings.autoCheck`. */
export const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12h

// ── Commands ──────────────────────────────────────────────────────────

/**
 * 查一次更新。
 *
 * ⭐ v1.0.37 / plan 161 —— `manifestUrl` = **控制面给的 per-version 清单 URL**
 *   （可空）：
 *   · 给了 ⇒ Rust 先查它（这就是「灰度命中」的那份清单）；
 *     清单 404 / 传输失败 ⇒ Rust **自动回落**到配置端点（根清单）。
 *   · 不给 ⇒ 直接查根清单（= 上次全量推广的稳定版本）。
 */
export async function checkForAppUpdate(manifestUrl?: string): Promise<AppUpdateInfo> {
  return invoke<AppUpdateInfo>('check_app_update', { manifestUrl: manifestUrl ?? null });
}

/**
 * 一次更新检查结果的**归类**。
 *
 * - `unavailable` —— 「更新服务器连不上」。**不是错误**（用户无能为力）。
 * - `error`       —— 连上了但内容不对（清单坏 / 签名不对 / 平台缺失…）。
 * - `ok`          —— 正常拿到了一份清单。
 */
export type UpdateCheckClassification =
  | { outcome: 'unavailable'; message?: string }
  | { outcome: 'error'; error: UpdateCheckError }
  | { outcome: 'ok'; info: AppUpdateInfo };

/**
 * 把一次检查结果归成三选一。
 *
 * ⭐⭐ 为什么必须抽成函数（2026-11-03 真机反馈）：
 *   用户批注「链接的网络不可访问，不应该弹出错误，提示不可用即可」。
 *
 *   而「网络不可达」在实现里有**两条**来源路径：
 *   ① Rust 把传输层失败**降级**成 `Ok(info.unavailable = true)`
 *      （新路径，因为 tauri-plugin-updater 只把传输层错误记进 `last_error`，
 *        而 HTTP 非 2xx 不记错 ⇒ 降级必须发生在我们这一层）；
 *   ② 仍然以 `Err(kind = 'network')` 抛回（老版本后端 / 其它调用路径）。
 *
 *   ⇒ 两条路径**必须归到同一个判定**里。写成两处内联判据的话，
 *     迟早只改一处 ⇒ 又一次「同一份真相源被漏掉一处」（fix-38 的教训）。
 */
export function classifyUpdateCheck(
  result: { ok: true; info: AppUpdateInfo } | { ok: false; error: UpdateCheckError },
): UpdateCheckClassification {
  // ⚠️⚠️ 必须是 `=== true` **显式比较**，不能写 `if (result.ok)`。
  //
  //   本仓 tsconfig 是 `"strict": false` ⇒ `strictNullChecks` 关闭 ⇒
  //   TypeScript 在这种配置下**不做**基于真值的判别式收窄
  //   （`true` / `false` 被宽化成 `boolean`，就不再是单元类型了）
  //   ⇒ 写成 `if (result.ok)` 时，`result` 在 else 分支仍是整个联合
  //   ⇒ `result.error` 报 TS2339。
  //
  //   显式 `===` 比较走的是「等值收窄」，与 strictNullChecks 无关 ⇒ 有效。
  if (result.ok === true) {
    return result.info.unavailable
      ? { outcome: 'unavailable' }
      : { outcome: 'ok', info: result.info };
  }
  return result.error.kind === 'network'
    ? { outcome: 'unavailable', message: result.error.message }
    : { outcome: 'error', error: result.error };
}

/**
 * Variant of `checkForAppUpdate` that returns a typed `UpdateCheckError`
 * on failure (instead of throwing a generic `string`). The dialog
 * prefers this so the i18n key can be selected from `error.kind`.
 *
 * Tauri 2.x's IPC has shifted formats across releases:
 *   - On some builds, a `Result<T, E>` rejection is the serialized
 *     struct itself (`{ kind, message }`).
 *   - On others, it's an `Error` whose `.message` is the
 *     `serde_json` string of the struct, or just the Rust `Display`
 *     output (Debug-style for plain structs without a `Display` impl).
 *   - On older builds, the rejection is a bare string.
 *
 * We try every plausible shape before falling back to `kind: 'other'`
 * with whatever text we could extract, and we log the raw `e` so the
 * devtools console always carries the actual payload.
 */
export async function checkForAppUpdateSafe(manifestUrl?: string): Promise<
  { ok: true; info: AppUpdateInfo } | { ok: false; error: UpdateCheckError }
> {
  try {
    const info = await checkForAppUpdate(manifestUrl);
    return { ok: true, info };
  } catch (e: any) {
    // Always log the raw rejection — when users hit "no details" in the
    // UI, this line is the first place to look in devtools.
    // eslint-disable-next-line no-console
    console.error('[Update] Raw check_app_update rejection:', e, {
      type: typeof e,
      isError: e instanceof Error,
      keys: e && typeof e === 'object' ? Object.keys(e) : null,
    });

    const error = extractUpdateError(e);
    return { ok: false, error };
  }
}

/**
 * Pull `{ kind, message }` out of an arbitrary Tauri rejection. Tries
 * (in order): the object-as-struct path, the JSON-string-inside-Error
 * path, the bare string path. Always returns a usable
 * `UpdateCheckError` so the UI never has to handle a missing field.
 */
function extractUpdateError(e: unknown): UpdateCheckError {
  // Path 1: rejection is the struct itself (newer Tauri 2.x).
  if (e && typeof e === 'object' && 'kind' in e && 'message' in e) {
    const obj = e as { kind: unknown; message: unknown };
    const kind = isUpdateErrorKind(obj.kind) ? obj.kind : 'other';
    const message = typeof obj.message === 'string' ? obj.message : String(obj.message ?? '');
    return { kind, message };
  }

  // Path 2: rejection is an Error whose .message is JSON or plain text.
  const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  if (text) {
    const parsed = tryParseUpdateErrorJson(text);
    if (parsed) return parsed;
    return { kind: 'other', message: text };
  }

  // Path 3: nothing usable — return a clearly-empty error so the UI
  // can decide whether to show "（无详细信息）" rather than a misleading
  // duplicate of the toast title.
  return { kind: 'other', message: '' };
}

function tryParseUpdateErrorJson(text: string): UpdateCheckError | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && 'message' in parsed) {
      const kind = isUpdateErrorKind(parsed.kind) ? parsed.kind : 'other';
      const message = typeof parsed.message === 'string'
        ? parsed.message
        : String(parsed.message ?? '');
      return { kind, message };
    }
    if (typeof parsed === 'string' && parsed.length > 0) {
      return { kind: 'other', message: parsed };
    }
  } catch {
    // not JSON — fall through
  }
  return null;
}

function isUpdateErrorKind(v: unknown): v is UpdateErrorKind {
  return v === 'network'
    || v === 'http'
    || v === 'badManifest'
    || v === 'targetMissing'
    || v === 'badPubkey'
    || v === 'signature'
    || v === 'other';
}

/**
 * 下载并暂存这次更新。
 *
 * ⭐⭐⭐ v1.0.39 / plan 192 §8 —— `manifestUrl` 必须是**检查时用的那一份**
 * （灰度命中的 per-version 清单 / 不给 = 根清单）。
 *
 *   不传的后果（2026-12-14 真机）：Rust 那边重新查**配置里的根清单**
 *   （= 上次全量推广的版本）⇒ 灰度设备「查得到 1.0.39、下载却报
 *   `no update available`」⇒ 弹窗永远停在「下载中 0%」。
 *   ⇒ 这个参数是**必须**的链路，不是可选优化；接线由
 *   `services/__tests__/updatePolicyFlow.test.ts` 的守卫盯着。
 */
export async function downloadAppUpdate(manifestUrl?: string): Promise<string> {
  return invoke<string>('download_app_update', { manifestUrl: manifestUrl ?? null });
}

export async function installAppUpdate(): Promise<void> {
  await invoke('install_app_update');
}

export async function getUpdateSettings(): Promise<UpdateSettings> {
  return invoke<UpdateSettings>('get_update_settings');
}

export async function setUpdateSettings(settings: UpdateSettings): Promise<void> {
  await invoke('set_update_settings', { settings });
}

// ── Event subscription ────────────────────────────────────────────────

/**
 * Subscribe to all update events. Returns an unsubscribe function.
 * Callers should treat this as a singleton (App.tsx wires it once at
 * mount and routes events to a state machine).
 *
 * The `app-update://error` event is emitted from Rust as a bare
 * `String` (`app.emit(name, &msg)`), NOT as a structured object. The
 * older TS type of `{ message: string }` made `payload.message` always
 * `undefined`, leaving the UI with a blank details panel. We accept
 * both shapes here so the handler always sees the actual error text.
 */
export async function onUpdateEvent(
  handler: (event: UpdateEvent) => void,
): Promise<UnlistenFn> {
  const unsubs: UnlistenFn[] = [];

  unsubs.push(
    await listen<UpdateProgress>('app-update://progress', (ev) => {
      handler({ type: 'progress', payload: ev.payload });
    }),
  );

  unsubs.push(
    await listen<{ version: string }>('app-update://downloaded', (ev) => {
      handler({ type: 'downloaded', payload: ev.payload });
    }),
  );

  unsubs.push(
    await listen<unknown>('app-update://error', (ev) => {
      // eslint-disable-next-line no-console
      console.error('[Update] Raw app-update://error event payload:', ev.payload, {
        type: typeof ev.payload,
        isError: ev.payload instanceof Error,
        keys: ev.payload && typeof ev.payload === 'object'
          ? Object.keys(ev.payload as object)
          : null,
      });
      const message = extractErrorEventMessage(ev.payload);
      handler({ type: 'error', payload: { message } });
    }),
  );

  return () => {
    for (const u of unsubs) {
      safeUnlisten(u);
    }
  };
}

/**
 * Coerce the `app-update://error` payload into a `string` message.
 * Rust emits a bare `String` so `payload` is typically a string, but
 * the listener type was historically `{ message: string }`, so we
 * also accept that shape and pull `.message` out for backward compat.
 * If the payload is neither, return an empty string and rely on the
 * UI to show "（无详细信息）".
 */
function extractErrorEventMessage(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  if (payload && typeof payload === 'object' && 'message' in payload) {
    const m = (payload as { message: unknown }).message;
    if (typeof m === 'string') return m;
    if (m != null) return String(m);
  }
  if (payload instanceof Error) return payload.message;
  return '';
}

// ── Helpers ───────────────────────────────────────────────────────────

/**
 * Pretty error message keyed by `UpdateErrorKind`. The detailed
 * `error.message` is still surfaced via the dialog's "show details"
 * affordance; this string is for the headline.
 */
export function describeUpdateError(kind: UpdateErrorKind): string {
  switch (kind) {
    case 'network':
      return '网络连接失败，请检查网络后重试';
    case 'http':
      return '更新服务器返回了非预期响应';
    case 'badManifest':
      return '更新清单格式无效（联系开发者）';
    case 'targetMissing':
      return '当前设备架构暂无更新（Intel Mac 用户需另发清单）';
    case 'badPubkey':
      return '应用内置的公钥缺失或损坏';
    case 'signature':
      return '更新签名校验失败（可能被篡改）';
    case 'other':
    default:
      // Intentionally distinct from `toastTitle` in the i18n locales
      // ("更新检查失败" / "Update check failed") so a caught-all
      // error doesn't render the toast with an identical title and
      // subtitle. The actual error string still gets concatenated
      // onto this headline by `formatUpdateErrorMessage` below.
      return '更新过程中遇到问题';
  }
}

/**
 * Build the user-facing error string surfaced in the silent-failure
 * toast and as the dialog's subtitle. Concatenates the kind-level
 * headline with the raw `message` (Rust's `e.to_string()` — usually
 * something like "error sending request: ...") so users see the
 * actual reason, not just a coarse category.
 *
 * Returns just the headline if `message` is empty so the subtitle
 * never carries a dangling `:` separator.
 */
export function formatUpdateErrorMessage(
  kind: UpdateErrorKind,
  message: string,
): string {
  const headline = describeUpdateError(kind);
  const trimmed = message?.trim();
  if (!trimmed) return headline;
  return `${headline}：${trimmed}`;
}
