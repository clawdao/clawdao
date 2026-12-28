/**
 * resolveSessionCwd — single source of truth for a session's working dir.
 *
 * Priority:
 *   1. the session's own bound project path (if provided via sessionCwd)
 *   2. sessionId → look up session.projectId from Redux state (catches
 *      recently-materialised sessions before React hook recalculates)
 *   3. an explicit projectId (e.g. draftProjectId from sidebar `+`)
 *   4. the globally-active project (Redux project.activeProjectId → path)
 *   5. no project → getDefaultWorkspace() (the knowledge-base workspace)
 *
 * v1.0.29-pi plan 23 stage 5+ — opts overload. The calling site passes
 * `sessionId` so newly-created sessions whose `projects` entry hasn't
 * propagated through the React hook yet still resolve to the right dir.
 */
import { findProjectByPath, normalizeProjectPath } from './resolveBoundProject';

export async function resolveSessionCwd(opts?: {
  sessionCwd?: string;
  sessionId?: string;
  projectId?: string;
}): Promise<string> {
  // ① session's own bound project path (from useSessionMeta projects map)
  if (opts?.sessionCwd && opts.sessionCwd.trim()) return opts.sessionCwd;

  try {
    const { store } = await import('../../store');
    const state = store.getState() as {
      session?: {
        sessions?: Array<{ id: string; projectId: string | null; projectPath?: string | null }>;
      };
      // 2026-09-16 — CEO 会话住在 ceoChat.sessions（不在 state.session 里）。
      // 不查这个的话，CEO 会话只能落到 ④ activeProjectId —— 一旦用户切了
      // 别处的应用（或还没绑定），沙箱根就指错，写入审批会误拒。
      // v1.0.30 收尾 — CEO 会话还带 projectPath（磁盘真身，优先于 UUID）。
      ceoChat?: {
        sessions?: Array<{ id: string; projectId?: string | null; projectPath?: string | null }>;
      };
      project?: {
        activeProjectId: string | null;
        projects: Array<{ id: string; path: string }>;
      };
    };

    // ② sessionId → look up session's own projectId from Redux
    if (opts?.sessionId) {
      const session =
        state.session?.sessions?.find((s) => s.id === opts.sessionId) ??
        state.ceoChat?.sessions?.find((s) => s.id === opts.sessionId);
      if (session) {
        // v1.0.30 收尾 — path 优先。CEO 会话落盘时同时写 projectId 和
        // projectPath（`sessions/ceo/session-projects.json`），而 projectId
        // 是 localStorage 项目列表的 UUID：清缓存 / 去重 / 旧迁移都会让它
        // 失效，于是「按 id 查」直接落空、cwd 静默指到别处（默认工作区）。
        // 同一个 path 在磁盘上甚至同时挂着两个不同 UUID —— 现场证据。
        // 解析规则统一见 services/project/resolveBoundProject.ts。
        const byId = session.projectId
          ? state.project?.projects?.find((p) => p.id === session.projectId)
          : undefined;
        if (byId?.path) return byId.path;
        const byPath = findProjectByPath(state.project?.projects, session.projectPath);
        if (byPath?.path) return byPath.path;
        // ⭐⭐⭐ v1.0.36 / plan 136 —— **磁盘真身**兜底。
        //
        //   旧口径：列表里没有 ⇒ 一路回落 ④ activeProjectId ⇒ **旧会话的 cwd
        //   静默指到「当前应用」**（用户 2026-11-20 实测：`openmotion` 的旧会话
        //   显示成当前应用目录；沙箱根 / @ 提及根 / 附件落盘也跟着指错）。
        //
        //   而 `projectPath` 恰恰是**不依赖项目列表**的那个真身
        //   （`sessions/ceo/session-projects.json`，383/395 条都有）⇒
        //   列表没命中时用它自己，**绝不指到别的应用**。
        //
        //   ⚠️ 口径变更已单独登记（plan 136 §2.4）：原先「两者都解析不到 ⇒ 落
        //   默认工作区」，现在细分为「**有 path ⇒ 用 path**；**没 path ⇒ 才落
        //   默认工作区**」。
        const diskPath = (session.projectPath ?? '').trim();
        if (diskPath) return normalizeProjectPath(diskPath);
      }
    }

    // ③ explicit projectId (e.g. draftProjectId from sidebar)
    if (opts?.projectId) {
      const p = state.project?.projects?.find((x) => x.id === opts.projectId);
      if (p?.path) return p.path;
    }

    // ④ globally-active project
    const activeId = state.project?.activeProjectId;
    if (activeId) {
      const p = state.project?.projects?.find((x) => x.id === activeId);
      if (p?.path) return p.path;
    }
  } catch {
    /* Redux unavailable — fall through to default workspace */
  }

  // ⑤ fallback to default workspace
  const { getDefaultWorkspace } = await import('../memory/workspace');
  return getDefaultWorkspace();
}
