/**
 * 项目本地持久化服务
 *
 * 使用 localStorage 持久化项目列表。
 * 后期可迁移到 SQLite（通过 Tauri invoke）。
 */

import type { Project, ProjectSummary } from '../types';
import { pathBasename } from '../../../utils/pathBasename';
import { normalizeDirectoryPath } from '../../../services/fs/pathUtils';

const PERSIST_KEY = 'clawdao.projects.v1';
const SUMMARY_KEY = 'clawdao.project-summaries.v1';
/** 删除墓碑：用户主动删过的项目 path，防止 useProjectSync 从旧 Tauri Store 复活它们。 */
const DELETED_KEY = 'clawdao.projects.deleted.v1';
/** v1.0.30 — self-heal marker: once we've repaired all
 *  `name === path` legacy entries, skip the loop on subsequent
 *  loads. (Loading the entire list every boot just to find
 *  nothing to fix is wasteful; the marker keeps the boot path
 *  cheap. The flip side: if a user manually re-introduces a
 *  bad entry (unlikely; the data layer writes the right name
 *  now), the self-heal will not retry. Acceptable trade-off —
 *  the display layer also handles bad names via
 *  `displayProjectName`, so the UI never breaks.) */
const SELF_HEAL_DONE_KEY = 'clawdao.projects.name-path-selfheal.v1';
/** Exported for tests; runtime callers should go through saveProjects / loadProjects. */
export { PERSIST_KEY };

/**
 * v1.0.30 — quota-safe setItem. macOS WebKit caps localStorage at
 * 5 MB per origin; once a heavy neighbor (e.g. a 5 MB CEO chat blob
 * from pre-plan-048-W6 sessions) fills the budget, every subsequent
 * setItem throws QuotaExceededError. Worse: the throw is *synchronous*
 * and the throw path can stall the main thread for several seconds in
 * some webview builds, which blocks React's setIsReady(1500ms) path
 * and triggers the splash 8s fallback.
 *
 * `saveProjects` here is the first setItem most apps do at boot — it
 * runs from the project slice's createProject / updateProject /
 * togglePin / etc. reducers and any of those will trip the quota. We
 * keep the existing try/catch (so the slice continues to work) but
 * add a throttle so a tight loop of dispatches only writes once per
 * 200ms, plus a "had-quota-error" flag that pauses writes for 30s
 * after a failure so we don't retry on every action.
 *
 * 30s cooldown matches the audit log / chat session behavior: better
 * to drop one persistence cycle than to block the renderer.
 */
const SAVE_THROTTLE_MS = 200;
const QUOTA_BACKOFF_MS = 30_000;
let _pendingSave: ReturnType<typeof setTimeout> | null = null;
let _lastSaveAt = 0;
let _quotaBackoffUntil = 0;

function writeNow(projects: Project[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(PERSIST_KEY, JSON.stringify(projects));
  } catch (e) {
    if (isQuotaError(e)) {
      // v1.0.30 — cooldowns subsequent writes so the user can keep
      // using the app while we wait for the boot-time ceoChat
      // auto-archive to free the budget. Without this, every
      // togglePin / setActiveProject dispatch retries the failing
      // setItem and the splash 8s fallback never recovers.
      _quotaBackoffUntil = Date.now() + QUOTA_BACKOFF_MS;
      console.warn(
        '[projectStore] localStorage quota exceeded; pausing saves for ' +
          `${QUOTA_BACKOFF_MS / 1000}s. ` +
          'If this persists, open DevTools → Application → Local Storage ' +
          'and run `localStorage.removeItem("clawdao.ceoChat.sessions.v1")` ' +
          'to drop the legacy CEO chat blob.',
      );
    } else {
      console.error('[projectStore] Failed to save projects:', e);
    }
  }
}

function isQuotaError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const name = (e as { name?: string }).name;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    return true;
  }
  // WebKit on macOS sometimes throws a plain DOMException with the
  // quota message in `.message`. Match on common phrasings.
  const msg = (e as { message?: string }).message ?? '';
  return /quota/i.test(msg) || /exceed/i.test(msg);
}

/**
 * 从 localStorage 读取项目列表
 *
 * v1.0.30 — one-time self-heal for Windows migration damage.
 * Pre-fix `useProjectSync.ts` persisted the full path as the
 * `name` (because the old `split('/').pop()` pattern returned
 * the whole `C:\a\b\c` string on backslash paths). For users
 * on Windows with v1.0.x → v1.0.30, every project now has
 * `name === path`. We rewrite the stored name to the basename
 * of the path on first load, mark the heal as done, and the
 * rest of the app (which already uses `displayProjectName`
 * with its own fallback) keeps working even if the heal
 * marker is cleared.
 */
export function loadProjects(): Project[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const fixed = parsed.map(validateProject);
    selfHealNamePathIfNeeded(fixed);
    return fixed;
  } catch (e) {
    console.warn('[projectStore] Failed to load projects:', e);
    return [];
  }
}

/**
 * Walk the loaded project list and rewrite any `name` that is
 * either equal to `path` or looks like an absolute filesystem
 * path (Windows drive / UNC / POSIX root). Re-derives the
 * basename from the path, then re-saves the whole list and
 * sets the `SELF_HEAL_DONE_KEY` marker so subsequent loads
 * are no-ops.
 *
 * Pure local: no network, no Tauri. Idempotent — re-running
 * over already-healed data is a no-op (no entry will match).
 */
function selfHealNamePathIfNeeded(projects: Project[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (localStorage.getItem(SELF_HEAL_DONE_KEY) === '1') return;

    let dirty = false;
    for (const p of projects) {
      const name = (p.name ?? '').trim();
      const path = (p.path ?? '').trim();
      if (!path) continue;
      const looksLikePath =
        name === path ||
        name.startsWith('/') ||
        /^[A-Za-z]:[\\/]/.test(name) ||
        name.startsWith('\\\\');
      if (!looksLikePath) continue;
      const fixed = pathBasename(path);
      if (fixed && fixed !== name) {
        p.name = fixed;
        dirty = true;
      }
    }
    if (dirty) {
      saveProjects(projects);
      console.info(
        `[projectStore] v1.0.30 self-heal: rewrote ${projects.length} project name(s) from path → basename. ` +
          `This is a one-time migration for the pre-fix Windows behavior.`,
      );
    }
    // Mark regardless of dirty — we only want to run the loop
    // once, even if there was nothing to fix (so a future bug
    // that *introduces* bad data isn't silently healed and
    // would surface in the display layer's `displayProjectName`
    // fallback instead).
    localStorage.setItem(SELF_HEAL_DONE_KEY, '1');
  } catch (e) {
    console.warn('[projectStore] self-heal failed (non-fatal):', e);
  }
}

/**
 * 保存项目列表到 localStorage
 *
 * v1.0.30 — quota-safe + throttled. See `writeNow` / `isQuotaError`
 * for the full rationale. Briefly: macOS WebKit caps localStorage
 * at 5 MB, and a legacy CEO chat blob from pre-plan-048-W6 users
 * can fill the entire budget. Throttling the write to one per 200ms
 * keeps bursty reducer chains (e.g. a bulk `setProjects` after a
 * sync) from stalling the main thread; the 30s quota cooldown
 * prevents a tight error-then-retry loop after a QuotaExceededError.
 */
export function saveProjects(projects: Project[]): void {
  if (typeof localStorage === 'undefined') return;

  // Quota cooldown — silently drop. The next successful save (after
  // the boot-time ceoChat auto-archive frees the budget) will reset
  // the cooldown implicitly when `writeNow` succeeds.
  if (Date.now() < _quotaBackoffUntil) return;

  // Burst throttle — if a batch of reducers all dispatched within
  // 200ms (typical after a project sync), collapse them to a single
  // write. The trailing call wins.
  const now = Date.now();
  const elapsed = now - _lastSaveAt;
  if (elapsed < SAVE_THROTTLE_MS) {
    if (_pendingSave) clearTimeout(_pendingSave);
    _pendingSave = setTimeout(() => {
      _pendingSave = null;
      _lastSaveAt = Date.now();
      writeNow(projects);
    }, SAVE_THROTTLE_MS - elapsed);
    return;
  }

  _lastSaveAt = now;
  writeNow(projects);
}

/**
 * 读取项目统计摘要
 */
export function loadSummaries(): Record<string, ProjectSummary> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(SUMMARY_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * 保存项目统计摘要
 *
 * ponytail: 当前无调用方（点赞/下载/分享统计未接线，卡片恒显示 0）。
 * 保留 API 以备市场上线后接入；新增调用方前请先确认数据来源。
 */
export function saveSummaries(summaries: Record<string, ProjectSummary>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SUMMARY_KEY, JSON.stringify(summaries));
  } catch (e) {
    console.error('[projectStore] Failed to save summaries:', e);
  }
}

/**
 * 读取删除墓碑（已被用户主动删除、不应再复活的 path 集合）
 */
export function loadDeletedPaths(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(DELETED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    // ⭐ v1.0.33 fix-17 —— 墓碑也归一：墓碑是**按 path 字符串比对**的
    //   ⇒ 存量墓碑（混合串）与新建项目（归一后的串）对不上
    //   ⇒ 「删掉的应用」会被复活。
    return new Set(
      Array.isArray(parsed)
        ? parsed
            .filter((p) => typeof p === 'string')
            .map((p) => normalizeDirectoryPath(p))
        : [],
    );
  } catch {
    return new Set();
  }
}

function saveDeletedPaths(paths: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DELETED_KEY, JSON.stringify([...paths]));
  } catch (e) {
    console.error('[projectStore] Failed to save deleted paths:', e);
  }
}

/** 记录一条删除墓碑 */
export function addDeletedPath(path: string): void {
  if (!path) return;
  const paths = loadDeletedPaths();
  // ⭐ v1.0.33 fix-17 —— 写入前归一（与 `loadProjects` 同一口径）。
  paths.add(normalizeDirectoryPath(path));
  saveDeletedPaths(paths);
}

/** 移除墓碑（用户重新用同一文件夹建项目时调用，让它重新可用） */
export function removeDeletedPath(path: string): void {
  if (!path) return;
  const paths = loadDeletedPaths();
  if (paths.delete(path)) saveDeletedPaths(paths);
}

/**
 * 校验并修复 Project 对象
 */
function validateProject(raw: any): Project {
  return {
    id: String(raw.id || crypto.randomUUID()),
    name: String(raw.name || '未命名应用'),
    description: String(raw.description || ''),
    // ⭐ v1.0.33 fix-17 —— **存量数据的分隔符归一**。
    //   fix-17 之前硬拼 `'/'` ⇒ Windows 上 localStorage 里存的是混合串
    //   `C:\Users\devuser\ClawDao\projects/测试应用`（用户实测截图②）。
    //   ⇒ 读出来时归一（Windows 上两者指向同一个目录 ⇒ 零风险）。
    path: normalizeDirectoryPath(String(raw.path || '')),
    sourceType: validateSourceType(raw.sourceType),
    sourceUrl: raw.sourceUrl ? String(raw.sourceUrl) : undefined,
    coverPath: raw.coverPath ? String(raw.coverPath) : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    author: raw.author ? String(raw.author) : undefined,
    version: String(raw.version || '1.0.0'),
    createdAt: String(raw.createdAt || new Date().toISOString()),
    updatedAt: String(raw.updatedAt || new Date().toISOString()),
    pinned: Boolean(raw.pinned),
    status: raw.status === 'archived' ? 'archived' : 'active',
  };
}

function validateSourceType(raw: any): Project['sourceType'] {
  const valid: Project['sourceType'][] = ['local', 'git', 'downloaded', 'template'];
  return valid.includes(raw) ? raw : 'local';
}
