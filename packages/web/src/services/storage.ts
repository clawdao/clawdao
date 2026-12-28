/**
 * services/storage — v1.0.25-pi Plan 28 Stage 4 (v1.0.31-pi rename)
 *
 * Single source of truth for the ClawDao user data + system config
 * roots, in the renderer.
 *
 *   ~/ClawDao/                       (default user data; or $CLAWDAO_HOME)
 *   ├── sessions/                    # Pi session JSONL files
 *   │   ├── ceo.jsonl
 *   │   ├── employee-<id>.jsonl
 *   │   └── external/opencode.jsonl
 *   ├── memories/                    # 长期记忆 (IndexedDB in renderer; JSONL sync — Phase 4)
 *   ├── knowledge/                   # 知识库 RAG 索引
 *   ├── skills/                      # CEO self-evolution 写入的 SKILL.md
 *   ├── voices/                      # 工具产物（音频）
 *   ├── videos/                      # 工具产物（视频）
 *   └── images/                      # 工具产物（图像）
 *
 *   ~/.clawdao/                      (default system config; not env-overridable)
 *   ├── auth.json                    # 0600 凭据
 *   ├── models-store.json            # Tauri Store mirror
 *   ├── providers.json               # provider config
 *   ├── agent-server.token           # 0600 runtime token
 *   ├── runtimes/                    # 第三方 agent 运行时（如 opencode 等）
 *   └── logs/                        # 系统日志
 *
 * Renderer-safe: this module runs in the WebView (Tauri renderer).
 * We delegate base-path resolution to the Rust side via the
 * `get_clawdao_home` / `get_clawdao_config_home` Tauri commands
 * (see `core/paths.rs`) so the frontend, Rust bootstrap, and sidecar
 * all agree on the same roots — no duplicated env-handling logic per
 * layer.
 *
 * The Tauri `ensure_directory` Rust command does NOT expand `~` —
 * pass it an already-resolved absolute path.
 */

import { join } from '@tauri-apps/api/path';
import { CEO_SESSION_KEY, LEGACY_CEO_SESSION_KEY } from './pi/ceoSessionKey';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一来源。
import { LEGACY_EMPLOYEE_PREFIX } from './session/sessionIdentity';

let _base: string | null = null;
let _configBase: string | null = null;

/**
 * Returns the ClawDao user data root, resolved by the Rust side.
 * Falls back to `$HOME/ClawDao` if Tauri is unavailable (e.g. unit
 * tests with the Tauri runtime mocked out).
 */
async function resolveBase(): Promise<string> {
  if (_base) return _base;
  try {
    const { invoke } = await import('@/services/tauri');
    const resolved = await invoke<string>('get_clawdao_home');
    // ⭐⭐⭐ v1.0.33 fix-16 —— **只接受字符串**。
    //
    // 实测（2026-10-23 用户反馈）：浏览器形态下这条命令在 gateway 侧
    // 回 501 ⇒ invoke 返回了一个**对象**（内部控制流哨兵）⇒ 它被当成
    // 「用户数据根目录」缓存进 `_base` ⇒ 之后所有拼路径的地方都在拿
    // 一个对象当路径用（其中一个直接渲染 ⇒ React error #31）。
    //
    // ⇒ 形状不对就当「没解析出来」⇒ 走下面的兜底分支（抛错 / 测试缝）。
    if (typeof resolved !== 'string' || resolved.length === 0) {
      throw new Error(`get_clawdao_home returned a non-string value (${typeof resolved})`);
    }
    _base = resolved;
  } catch {
    // Test seam: the Tauri runtime isn't available; the test
    // sets `_baseForTest` directly. See `_resetBaseForTest`.
    if (_base) return _base;
    throw new Error(
      'ClawDao user data root is unavailable: get_clawdao_home failed and no test override is set',
    );
  }
  return _base;
}

/**
 * Returns the ClawDao system config root (`~/.clawdao/`), resolved
 * by the Rust side. Same test seam as [`resolveBase`].
 *
 * Frontend should almost never need this — credentials, log files,
 * and runtime downloads are read/written server-side. The renderer
 * mostly uses the path for display in the Settings panel.
 */
async function resolveConfigBase(): Promise<string> {
  if (_configBase) return _configBase;
  try {
    const { invoke } = await import('@/services/tauri');
    const resolved = await invoke<string>('get_clawdao_config_home');
    // ⭐ v1.0.33 fix-16 —— 同上：**只接受字符串**（形状不对 ⇒ 当没解析出来）。
    if (typeof resolved !== 'string' || resolved.length === 0) {
      throw new Error(`get_clawdao_config_home returned a non-string value (${typeof resolved})`);
    }
    _configBase = resolved;
  } catch {
    if (_configBase) return _configBase;
    throw new Error(
      'ClawDao system config root is unavailable: get_clawdao_config_home failed and no test override is set',
    );
  }
  return _configBase;
}

/** ClawDao user data root (default `~/ClawDao`, overridable via `CLAWDAO_HOME`). */
export async function getStorageRoot(): Promise<string> {
  return await resolveBase();
}

/** ClawDao system config root (`~/.clawdao/`). Not env-overridable. */
export async function getConfigRoot(): Promise<string> {
  return await resolveConfigBase();
}

/** `~/ClawDao/sessions` */
export async function getSessionsDir(): Promise<string> {
  return join(await getStorageRoot(), 'sessions');
}

/** `~/ClawDao/sessions/external` */
export async function getExternalSessionsDir(): Promise<string> {
  return join(await getSessionsDir(), 'external');
}

/** `~/ClawDao/memories` */
export async function getMemoriesDir(): Promise<string> {
  return join(await getStorageRoot(), 'memories');
}

/** `~/ClawDao/knowledge` */
export async function getKnowledgeDir(): Promise<string> {
  return join(await getStorageRoot(), 'knowledge');
}

/**
 * `~/ClawDao/skills` (alias of services/pi/toolPolicy.ts#resolveSkillsDir).
 *
 * Plan 28: previously aliased as `getWorkspaceDir()` returning
 * `~/.clawdao/workspace`. That function is removed — the workspace
 * concept is now the **base** itself, and tool artifacts (voices /
 * videos / images) live directly under the base. Use
 * `services/workspace.ts#getVoicesDir` etc. for those.
 */
export async function getSkillsDir(): Promise<string> {
  return join(await getStorageRoot(), 'skills');
}

/**
 * Compute the JSONL session file path for a given session key.
 *
 *   ceo      → ~/ClawDao/sessions/ceo.jsonl
 *   emp:<id> → ~/ClawDao/sessions/employee-<id>.jsonl
 *   ext:foo  → ~/ClawDao/sessions/external/foo.jsonl
 */
export async function getSessionFilePath(sessionKey: string): Promise<string> {
  // Plan 053 §3.1: CEO is just an Employee with id `ceo`. The legacy
  // `LEGACY_CEO_SESSION_KEY` (alias `'ceo'`) is kept as a one-shot
  // read-only fallback so pre-053 sessions can be migrated lazily.
  if (sessionKey === CEO_SESSION_KEY) {
    return join(await getSessionsDir(), 'employee-ceo.jsonl');
  }
  if (sessionKey === LEGACY_CEO_SESSION_KEY || sessionKey === 'ceo') {
    return join(await getSessionsDir(), 'ceo.jsonl');
  }
  // ⭐ v1.0.32 / plan 070 W3 —— 解析收拢到 sessionIdentity（前端唯一来源）。
  if (sessionKey.startsWith(LEGACY_EMPLOYEE_PREFIX)) {
    const id = sessionKey.slice(LEGACY_EMPLOYEE_PREFIX.length);
    return join(await getSessionsDir(), `employee-${id}.jsonl`);
  }
  if (sessionKey.startsWith('ext:')) {
    const name = sessionKey.slice(4);
    return join(await getExternalSessionsDir(), `${name}.jsonl`);
  }
  // Default: treat the key as a filename-safe identifier.
  return join(await getSessionsDir(), `${sessionKey}.jsonl`);
}

/**
 * Create all storage sub-directories if they don't already exist.
 *
 * Called once at app startup (renderer). Idempotent — Tauri
 * `ensure_directory` is `create_dir_all` so partial layouts are
 * filled in safely.
 */
export async function ensureStorageDirs(): Promise<void> {
  const { invoke } = await import('@/services/tauri');
  const dirs = [
    await getSessionsDir(),
    await getExternalSessionsDir(),
    await getMemoriesDir(),
    await getKnowledgeDir(),
    await getSkillsDir(),
  ];
  for (const d of dirs) {
    try {
      await invoke('ensure_directory', { path: d });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Don't throw — failing to create the dir is logged but
      // doesn't block app startup. The next Tauri write will
      // surface the real problem with a clearer error.
      console.warn(`[storage] ensure_directory failed for ${d}:`, message);
    }
  }
}

/** Test seam: override the resolved user-data base. */
export function _setBaseForTest(base: string): void {
  _base = base;
}

/** Test seam: reset the cached user-data base. */
export function _resetBaseForTest(): void {
  _base = null;
}

/** Test seam: override the resolved system-config base. */
export function _setConfigBaseForTest(base: string): void {
  _configBase = base;
}

/** Test seam: reset the cached system-config base. */
export function _resetConfigBaseForTest(): void {
  _configBase = null;
}
