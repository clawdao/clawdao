/**
 * hooks/useBoundAppForDock.ts — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Resolves the "currently bound app" for the App Right Dock, given
 * a route. The boss stage binds the active CEO session's project;
 * the session panel binds the active session's project; the
 * session panel also recognises a `draftProjectId` (a new
 * conversation that hasn't been materialised yet). When nothing
 * is bound, the dock's "当前应用" tab shows the exact empty-state
 * copy from plan §5.1.2.
 *
 * 2026-09-10 W2: replaces the W1 inline `selectActiveCeoSession`
 * + `selectProjectById` chain that lived inside main-stage's
 * legacy `openFolderMode` callback. That callback polluted the
 * global file-scope state (ADR-039 §C3); this hook is read-only
 * and never touches the file slice.
 *
 * 2026-09-10 hotfix-3: both `route: 'stage'` and `route: 'sessions'`
 * now fall back to `state.project.activeProjectId` (the very
 * thing `<ProjectDirSelector />` / `<CreateProjectMenu />` drives
 * via `setActiveProject`). Without this fallback the dock was
 * decoupled from the ChatInput's app chip: picking an app in the
 * chip updated `activeProjectId` but the dock kept showing the
 * empty state, because the dock only read session/draft. The
 * chat-input chip is the single source of truth for app
 * selection; the dock is its visual surface. Resolution order:
 *
 *   route: 'stage'     → ceoSession.projectId  → activeProjectId
 *   route: 'sessions'  → sessionProjectId      → draftProjectId
 *                                          → activeProjectId
 *
 * Hotfix-4 (2026-09-10) — `route: 'stage'` got the same fallback
 * after the user pointed out the boss stage was still empty: the
 * CEO session usually has no `projectId` (CEO is a separate
 * dimension from the user's app), so the stage path also needs
 * the chip as a tie-breaker. Session-level bindings (CEO /
 * active session / draft) still win over the chip, so a CEO
 * session that has explicitly bound a project keeps that
 * binding even when the chip is on something else.
 *
 * 2026-10-01 — 老板台 dock 对「已锁定的旧 CEO 会话」恒显空态
 * 「当前没有选择应用文件夹」。根因：本 hook 当时只按 `projectId`
 * 查项目，而 v1.0.30 起 CEO 会话落盘写的是 `projectPath`
 * （`sessions/ceo/session-projects.json`），同一个 path 在磁盘上
 * 甚至挂着两个不同 UUID（localStorage 项目列表一清就重新生成）。
 * 于是输入框 chip（`ceo-chat` 里 path 优先）能显示应用名，dock 却
 * 判定「没绑定」。现在两条链统一走 `resolveBoundProject`
 * （path 优先 → id 兜底），见 services/project/resolveBoundProject.ts。
 * 同时把原先分支内条件调用 `useAppSelector` 的写法拉平成固定
 * hook 顺序（Rules of Hooks）。
 */
import { useAppSelector } from '../store/hooks';
import { selectActiveCeoSession } from '../store/slices/ceoChat.slice';
import {
  findProjectById,
  resolveBoundProject,
} from '../services/project/resolveBoundProject';
import type { Project } from '../apps/project/types';

export interface BoundApp {
  /** The bound project, or `null` if no app is in scope. */
  project: Project | null;
  /** Human-readable label for the dock header. */
  label: string;
  /**
   * Where the binding came from. `null` when nothing is bound.
   * The dock's empty-state copy is the same across sources
   * (plan §5.1.2), but we keep this for future telemetry /
   * "why is nothing bound" diagnostics.
   */
  source: 'ceo-session' | 'session-panel' | 'draft' | 'active-project' | null;
}

/**
 * `state.project.projects` 缺失时的稳定兜底引用。必须是模块级常量 ——
 * 每次 render 新建 `[]` 会让 `useSelector` 引用比较失败并刷警告。
 */
const EMPTY_PROJECTS: Project[] = [];

/**
 * Resolve the bound app for the given route.
 *
 *  - `route: 'stage'`     → the active CEO session's binding
 *                           (projectPath 优先 → projectId，见
 *                           `resolveBoundProject`), fall back to
 *                           `state.project.activeProjectId` (the
 *                           ChatInput's `<ProjectDirSelector />`
 *                           source of truth)
 *  - `route: 'sessions'`  → the active session's `projectId`,
 *                           fall back to `draftProjectId` when the
 *                           active session is null but a draft
 *                           project is set, then fall back to
 *                           `state.project.activeProjectId`
 *
 * 绑定解析不到项目（应用已从列表里删掉）时，本级返回 `null` 并把机会
 * 让给下一级 fallback，而不是硬造一个 Project —— 空态文案由
 * `CurrentAppEmpty` 统一负责。
 */
export function useBoundAppForDock(route: 'stage' | 'sessions'): BoundApp {
  const ceoSession = useAppSelector(selectActiveCeoSession);
  // 同一个 `projects` 数组引用喂给下面的纯函数查表（Immer 保证 slice
  // 没变时引用不变），避免 `useSelector` 返回新数组导致的
  // "Selector returned a different result" 警告。
  const projects = useAppSelector(
    (s: { project?: { projects?: Project[] } }) => s.project?.projects ?? EMPTY_PROJECTS,
  );
  // Lowest-priority fallback shared by both routes: the
  // ChatInput chip's source of truth. Picking an app in the
  // chip dispatches `setActiveProject(id)`; reading it here
  // is what makes the dock surface the file tree the moment
  // the user clicks the chip — without it, the chip updated
  // `activeProjectId` but the dock kept showing the empty
  // state.
  const activeProjectId = useAppSelector(
    (s: { project?: { activeProjectId: string | null } }) =>
      s.project?.activeProjectId ?? null,
  );

  // `sessionSlice` doesn't export a `selectActiveSession`, so we
  // inline the lookup. (The session panel never reaches into
  // this hook from a hot path, so the cost is negligible.)
  const sessionProjectId = useAppSelector(
    (s: { session: { activeSessionId: string | null; sessions: Array<{ id: string; projectId: string | null }> } }) => {
      const id = s.session?.activeSessionId ?? null;
      if (!id) return null;
      return s.session.sessions.find((sess) => sess.id === id)?.projectId ?? null;
    },
  );
  const draftProjectId = useAppSelector(
    (s: { session: { draftProjectId: string | null } }) => s.session?.draftProjectId ?? null,
  );

  const chipProject = findProjectById(projects, activeProjectId);

  if (route === 'stage') {
    // CEO 会话绑定：path 优先（磁盘真身），id 兜底。
    const ceoProject = resolveBoundProject(projects, {
      projectId: ceoSession?.projectId ?? null,
      projectPath: ceoSession?.projectPath ?? null,
    });
    if (ceoProject) {
      return { project: ceoProject, label: ceoProject.name ?? ceoProject.path ?? '', source: 'ceo-session' };
    }
    return {
      project: chipProject,
      label: chipProject?.name ?? chipProject?.path ?? '',
      source: chipProject ? 'active-project' : null,
    };
  }

  // route === 'sessions'
  // v1.0.29-pi plan 23 stage 0 起，`Session.projectId` 本身就是从
  // Tauri Store 的 `sessionProjects`（sessionId → path）按 path 反查
  // 项目列表灌进来的，所以这一侧 id 已经是 path 真值，直接按 id 查即可。
  const sessionProject = findProjectById(projects, sessionProjectId);
  if (sessionProject) {
    return { project: sessionProject, label: sessionProject.name ?? sessionProject.path ?? '', source: 'session-panel' };
  }
  const draftProject = findProjectById(projects, draftProjectId);
  if (draftProject) {
    return { project: draftProject, label: draftProject.name ?? draftProject.path ?? '', source: 'draft' };
  }
  return {
    project: chipProject,
    label: chipProject?.name ?? chipProject?.path ?? '',
    source: chipProject ? 'active-project' : null,
  };
}
