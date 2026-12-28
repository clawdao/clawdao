/**
 * fileWatcherBridge — listens to Rust-side filesystem events and tracks
 * new files as artifacts in the active session.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出 file watcher 监听 +
 * startFileWatcher / stopFileWatcher）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * v1.0.x (post-2026-08-26): FileManager 看板模式（scratch/review/final/archived
 * 四列）已删除，原本「自动在 scratch/ 创建 symlink」的副作用一并删掉 —— 没有
 * 看板消费这些 symlink，留着只是死 IO + 写垃圾数据。
 *
 * On `file:watcher:created`:
 *  - Skip directories
 *  - Resolve sessionId from the active Session
 *  - Extract agent hint from path (`agents/<id>/` or `sessions/<id>/`)
 *  - Add the file as an artifact (visible in artifact provenance)
 */
import { invoke } from '../tauri';
import { listen } from '@/services/tauri';
import { store } from '../../store';
import { addArtifact } from '../../store/slices/artifact.slice';
import { addSessionArtifactFiles } from '../../store/sessionSlice';
import type { RouterContext } from './types';

const SLOTS = {
  FILE_WATCHER: 'file-watcher',
} as const;

function extractAgentId(path: string, rootPath: string): string {
  // ⭐ v1.0.39：Rust watcher 已统一发 `/`，但存量事件 / 其他上游仍可能是 `\`
  //   （Windows）⇒ 两边都归一再切，否则 `agents\<id>\x.md` 只有 1 段 ⇒ 'unknown'。
  const normalize = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const pathParts = normalize(path)
    .replace(normalize(rootPath), '')
    .split('/')
    .filter(Boolean);
  if (pathParts.length >= 2 && pathParts[0] === 'agents') {
    return pathParts[1];
  }
  if (pathParts.length >= 2 && pathParts[0] === 'sessions') {
    return pathParts[2] || 'unknown';
  }
  return 'unknown';
}

/**
 * Start listening for `file:watcher:created` events from Rust.
 */
export async function startFileWatcherListener(context: RouterContext): Promise<void> {
  try {
    const unlisten = await listen<{ path: string; is_dir: boolean }>('file:watcher:created', (ev) => {
      const { path, is_dir } = ev.payload;
      if (is_dir) return;

      const state = store.getState() as {
        session: { activeSessionId: string | null };
        file: { scopes: { space: { rootPath: string } } };
      };
      const sessionId = state.session.activeSessionId || undefined;
      const rootPath = state.file.scopes.space.rootPath;

      const agentId = extractAgentId(path, rootPath);
      store.dispatch(addArtifact({
        path,
        agentId,
        agentName: agentId.charAt(0).toUpperCase() + agentId.slice(1),
        sessionId,
        detectedAt: new Date().toISOString(),
        source: 'watcher',
        status: 'active',
      }));

      if (sessionId) {
        store.dispatch(addSessionArtifactFiles({ sessionId, paths: [path] }));
      }
    });
    context.unlisten.set(SLOTS.FILE_WATCHER, unlisten);
  } catch (e) {
    console.warn('[AgentRouter:fileWatcher] Failed to listen to file watcher events:', e);
  }
}

export async function startFileWatcher(rootPath: string): Promise<void> {
  try {
    await invoke('start_file_watcher', { rootPath });
    console.log('[AgentRouter:fileWatcher] File watcher started on:', rootPath);
  } catch (e) {
    console.warn('[AgentRouter:fileWatcher] Failed to start file watcher:', e);
  }
}

export async function stopFileWatcher(): Promise<void> {
  try {
    await invoke('stop_file_watcher');
    console.log('[AgentRouter:fileWatcher] File watcher stopped');
  } catch (e) {
    console.warn('[AgentRouter:fileWatcher] Failed to stop file watcher:', e);
  }
}
