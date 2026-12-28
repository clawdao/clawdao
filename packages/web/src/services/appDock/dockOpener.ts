/**
 * services/appDock/dockOpener.ts — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Single entry point for "user wants to view this in the right
 * dock". Called by:
 *   - `ProductLink` (URL / absolute path inside chat messages)
 *   - `ProjectCard` 「主页」 button (entryUrl)
 *   - future "Reveal in dock" / "Open URL in dock" actions
 *
 * Pipeline:
 *   target -> classify (url | path) -> resolveOwner (current-app |
 *   space | system-fallback) -> ensureTab + requestOpen
 *
 * 2026-09-10 — W1 最小可交付：骨架 + URL/绝对路径分类 +
 * current-app/space 归属判断（用项目绑定 + 空间 root 静态查询）；
 * 终端/浏览器 tab 在 W2/W4 接入。系统 fallback（toast 确认）
 * 留到 W4 浏览器迁移时一并接入，目前未命中归属时
 * 静默 dispatch pendingOpen 让目标 tab 兜底展示。
 */
import { invoke } from '@/services/tauri';
import {
  DOCK_TAB_IDS,
  addTab,
  requestOpen,
  setOpen,
  setWidth,
  type AppDockState,
  type DockTabKind,
} from '../../store/slices/appDock.slice';
import { store } from '../../store';

/* ------------------------------------------------------------------ */
/* Public types                                                       */
/* ------------------------------------------------------------------ */

export type ProductTarget =
  | { kind: 'url'; url: string }
  | { kind: 'path'; absolutePath: string };

export type Owner = 'current-app' | 'space' | 'unknown';

export interface ClassifiedTarget {
  /** Original target. */
  raw: ProductTarget;
  /** Resolved Dock tab kind. */
  owner: Owner;
  /** PendingOpen payload (null only when target is invalid). */
  pending:
    | { url: string; reveal?: 'preview' | 'reveal-in-tree' }
    | { absolutePath: string; reveal?: 'preview' | 'reveal-in-tree' }
    | null;
}

/* ------------------------------------------------------------------ */
/* Classifiers                                                        */
/* ------------------------------------------------------------------ */

const URL_RE = /^(https?:\/\/[^\s<>"']+)$/i;

/** Strip surrounding angle brackets / quotes / markdown wrappers
 *  that may have leaked in from agent text. */
function normalize(raw: string): string {
  let s = raw.trim();
  // <https://...> or </abs/path>
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim();
  // "https://..." or '/abs/path'
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** Pure classification: does this look like a URL, an absolute
 *  path, or neither? Used by `ProductLink` to decide whether to
 *  render a clickable link at all. */
export function classifyProductTarget(raw: string): ProductTarget | null {
  const s = normalize(raw);
  if (!s) return null;
  if (URL_RE.test(s)) return { kind: 'url', url: s };
  // Absolute path: starts with `/` (Unix) or a drive letter
  // (Windows: `C:\` / `C:/`). Excludes protocol-relative (`//x`).
  if (/^\/[^\/\s]/.test(s) || /^[A-Za-z]:[\\/]/.test(s)) {
    return { kind: 'path', absolutePath: s };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Path ownership                                                     */
/* ------------------------------------------------------------------ */

function isSubPath(child: string, parent: string): boolean {
  if (!child || !parent) return false;
  // Normalize trailing slashes for cross-platform robustness.
  const c = child.replace(/[\\/]+$/, '');
  const p = parent.replace(/[\\/]+$/, '');
  if (c === p) return true;
  const sep = c.includes('\\') ? '\\' : '/';
  return c.startsWith(p + sep);
}

/**
 * Resolve which Dock tab "owns" an absolute path.
 * Order: current-app (boss or session) -> space root -> unknown.
 *
 * The `route` argument tells the helper which app to bind to
 * (`'stage'` for boss page, `'sessions'` for session panel). Each
 * route keeps its own bound app via `useBoundAppForDock` (W2).
 */
export interface ResolveOwnerInput {
  target: ProductTarget;
  currentAppPath: string | null;
  spaceRootPath: string | null;
}

export function resolveOwner({
  target,
  currentAppPath,
  spaceRootPath,
}: ResolveOwnerInput): Owner {
  if (target.kind !== 'path') return 'unknown';
  const p = target.absolutePath;
  if (currentAppPath && isSubPath(p, currentAppPath)) return 'current-app';
  if (spaceRootPath && isSubPath(p, spaceRootPath)) return 'space';
  return 'unknown';
}

/* ------------------------------------------------------------------ */
/* Tauri command bridge — canonical path                              */
/* ------------------------------------------------------------------ */

// v1.0.35+（用户批注 2026-09-16）：点文件时把 dock 扩到「标准页」宽度，
// 让 FileManager 的图片预览不再被挤成窄条。1024 是常见桌面布局的「内容列」上限，
// 比旧 MAX 720 宽但不至于霸屏（用户可继续手拖到全屏）。
const EXPAND_TO_WIDTH = 1024;

interface ResolveCanonicalPathResult {
  absolutePath: string;
  exists: boolean;
  isDir: boolean | null;
}

/** Best-effort canonicalize via Tauri. Falls back to the input
 *  string if the command is unavailable (e.g. tests). */
export async function tryCanonicalize(p: string): Promise<{
  exists: boolean;
  isDir: boolean | null;
}> {
  try {
    const res = await invoke<ResolveCanonicalPathResult>('resolve_canonical_path', { path: p });
    return { exists: !!res?.exists, isDir: res?.isDir ?? null };
  } catch {
    return { exists: true, isDir: null };
  }
}

/* ------------------------------------------------------------------ */
/* Relative-path fallback（2026-11-23 用户报告「点产物没响应」）        */
/* ------------------------------------------------------------------ */

/**
 * SessionArtifactPill 的 artifactId 来自 toolCalls 派生，可能是**相对路径**
 * （如 `outputs/cover/prompt.txt`）—— `classifyProductTarget` 只认绝对路径，
 * 相对路径直接返回 null ⇒ `openProductTarget` 什么都不 dispatch ⇒
 * 点击产物毫无响应。
 *
 * 这里补一个窄规则的回退解析：依次用 currentAppPath / spaceRootPath
 * 拼绝对不会路径，用 `tryCanonicalize` 验证存在性；都不存在时退回
 * 第一个 base 的拼接（dock 至少能导航到父目录，树是活的）。
 * 明显不像路径的文本（含空白 / 引号 / 其他 scheme）一律拒绝，维持旧行为。
 */
export function looksLikeRelativePath(raw: string): boolean {
  const t = normalize(raw);
  if (!t || URL_RE.test(t)) return false;
  // 绝对路径走主分类（unix `/`、windows `C:\`）
  if (t.startsWith('/') || /^[A-Za-z]:[\\/]/.test(t)) return false;
  // 其他 scheme（`file:`, `mailto:`, `VS-Code:` …）不当代路径
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(t)) return false;
  // 含空白 / 引号 / 插值符号的拒绝 —— 不猜
  if (/[\s<>"'`$]/.test(t)) return false;
  // 必须像路径：含分隔符，或带扩展名（`report.md` 这类单段相对路径）
  return /[\\/]/.test(t) || /\.[A-Za-z0-9]{1,8}$/.test(t);
}

function joinRelative(base: string, rel: string): string {
  const b = base.replace(/[\\/]+$/, '');
  // 剥掉开头的 `./` 段；`../` 保留（交给后端 canonicalize 解析）
  const r = rel.replace(/^(?:\.[\\/])+/, '');
  return `${b}/${r}`;
}

async function resolveRelativeArtifactPath(
  raw: string,
  deps: OpenProductTargetDeps,
): Promise<string | null> {
  const rel = normalize(raw);
  if (!looksLikeRelativePath(rel)) return null;
  const bases = [deps.currentAppPath, deps.spaceRootPath].filter(
    (b): b is string => typeof b === 'string' && b.length > 0,
  );
  if (bases.length === 0) return null;
  const joined = bases.map((b) => joinRelative(b, rel));
  for (const p of joined) {
    const { exists } = await tryCanonicalize(p);
    if (exists) return p;
  }
  return joined[0];
}

/* ------------------------------------------------------------------ */
/* Public API — openProductTarget                                     */
/* ------------------------------------------------------------------ */

export interface OpenProductTargetDeps {
  /** Current app path bound to the active route; null if none. */
  currentAppPath: string | null;
  /** Space root path; null if not set. */
  spaceRootPath: string | null;
  /** store.dispatch; the helper dispatches addTab + requestOpen. */
  dispatch: (action: unknown) => void;
}

/**
 * Single entry point for "user wants to view this in the dock".
 * Idempotent and safe to call from anywhere. Does not throw.
 */
export async function openProductTarget(
  raw: string,
  deps: OpenProductTargetDeps,
): Promise<ClassifiedTarget> {
  let target = classifyProductTarget(raw);
  if (!target) {
    // 相对路径回退：产物 chip 的 artifactId 常是相对路径
    // （toolCalls 派生），不解析就「点击无响应」。
    const abs = await resolveRelativeArtifactPath(raw, deps);
    if (abs) target = { kind: 'path', absolutePath: abs };
  }
  if (!target) {
    return { raw: { kind: 'url', url: raw }, owner: 'unknown', pending: null };
  }

  const owner = resolveOwner({
    target,
    currentAppPath: deps.currentAppPath,
    spaceRootPath: deps.spaceRootPath,
  });

  let pending: ClassifiedTarget['pending'] = null;
  let tabKind: DockTabKind | null = null;

  if (target.kind === 'url') {
    tabKind = 'browser';
    pending = { url: target.url };
  } else {
    // Path: canonicalize for the path that gets stored in
    // pendingOpen. The owning tab is determined by `owner`.
    const canon = await tryCanonicalize(target.absolutePath);
    if (canon.exists === false) {
      // Path doesn't exist; still route to its best guess so the
      // user sees a clear "not found" state inside the file tab.
    }
    // 目录不塞预览（预览面板只认文件），走树定位（导航进目录）。
    const isDir = canon.isDir === true;
    const fileReveal: 'preview' | 'reveal-in-tree' = isDir ? 'reveal-in-tree' : 'preview';
    if (owner === 'current-app') {
      tabKind = 'current-app';
      pending = { absolutePath: target.absolutePath, reveal: fileReveal };
    } else if (owner === 'space') {
      tabKind = 'space';
      pending = { absolutePath: target.absolutePath, reveal: fileReveal };
    } else {
      // System fallback — not implemented in W1. Drop into the
      // space tab as a generic viewer; the space tab will show a
      // "not in scope" empty state in W2. (W4 will upgrade this
      // to a toast with "open in system file manager" confirmation.)
      tabKind = 'space';
      pending = { absolutePath: target.absolutePath, reveal: 'reveal-in-tree' };
    }
  }

  if (tabKind) {
    deps.dispatch(addTab({ kind: tabKind }));
    if (pending) deps.dispatch(requestOpen(pending));
    // v1.0.35+（用户批注 2026-09-16）：点文件 → 自动展开 dock 到「标准页」宽度，
    // 解决 dock 460px 时图片/预览被挤成窄条的反馈。已有的更宽 width 不动
    // （用户手动拖到全屏后再点别的文件，不要自动收窄回去）。
    deps.dispatch(setOpen(true));
    const currentWidth = (store.getState() as { appDock?: { width?: number } }).appDock?.width ?? 0;
    if (currentWidth < EXPAND_TO_WIDTH) {
      deps.dispatch(setWidth(EXPAND_TO_WIDTH));
    }
  }

  return { raw: target, owner, pending };
}

/* ------------------------------------------------------------------ */
/* Convenience hook for the dock's auto-expand behavior               */
/* ------------------------------------------------------------------ */

/**
 * When the dock is closed but `pendingOpen` is set elsewhere
 * (e.g. ProjectCard 「主页」 fires from the boss header which
 * lives outside the dock), the dock should expand automatically.
 * This helper centralizes the policy: caller is the `+` menu and
 * `setOpen(true)` button — they only need to dispatch setOpen;
 * the dock's own mount effect picks up `pendingOpen` and
 * focuses the target tab.
 */
export function ensureDockOpen(state: AppDockState): boolean {
  return state.open;
}

/** Build a payload for `requestOpen` directly from a URL. Used by
 *  ProjectCard 「主页」 so it can ship its click through the
 *  same pipeline as `ProductLink` (R15 §13.6). */
export function buildBrowserOpenPayload(url: string): {
  url: string;
} {
  return { url };
}

/** Tab id from a DockTabKind — convenience for callers that have
 *  the kind but not the id. */
export function tabIdForKind(kind: DockTabKind): string {
  return DOCK_TAB_IDS[kind];
}
