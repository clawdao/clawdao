/**
 * `selectFilteredEntriesFor` —— 文件列表的唯一读取入口（从 `file.slice.ts` 拆出，
 * v1.0.33 / fix-51 加多标签页后 slice 撞 800 行硬门槛；行为未改）。
 *
 * 保持原文档里的教训：这个 selector 必须**按 scope 参数化**读取，不能读
 * `state.file.activeScope` —— 两个 FileManager 同时挂载时（老板页「文件夹」
 * 预览 + 右栏「当前应用」），谁最后挂载谁就决定了**两棵树**显示什么。
 */
import type { RootState } from '../index';
import type { FileScope, FsEntry, FsEntryWithProvenance } from './file.slice';

/**
 * Scope-parameterised entry list — the ONLY supported way to read
 * the file list.
 *
 * 2026-09-10 — this used to be `selectFilteredEntries(state)`,
 * reading `state.file.scopes[state.file.activeScope]`. That made
 * the *visible* list depend on a global which every mounted
 * `FileManager` overwrites in a mount effect (`setActiveScope`),
 * instead of on the `scope` prop the rendering `FileManager` was
 * given. With two `FileManager`s alive at once — the boss page's
 * 「文件夹」 preview panel (`space`) and the App Right Dock's
 * 「当前应用」 tab (`current-app`) — the last one to mount owned
 * what BOTH trees displayed. Every "刷新/新建/删除点了没反应"
 * report came from this: the reducer wrote the right slot while
 * the tree read the other one, so the fix on the dispatch side
 * (`loadDirectory({ scope })`) stayed invisible. Scope is an
 * explicit argument now, so reader and writer cannot disagree.
 *
 * `selectFileState` is the legacy flat projection still used by
 * `ProductLink`; `FileManager` children must not use it.
 */
export const selectFilteredEntriesFor =
  (scope: FileScope) =>
  (state: RootState): FsEntryWithProvenance[] => {
  // 2026-09-10 hotfix-9: after the W2 scope split
  // (`state.file.scopes[scope].entries` instead of
  // `state.file.entries`), this selector had to stop
  // destructuring `entries` from `state.file` directly —
  // that is `undefined` now, and `filtered.map(...)` on it
  // threw "undefined is not an object (evaluating
  // 'filtered.map')" the moment a FileList actually mounted.
  // Sort/filter/search settings remain root-level on purpose —
  // see `FileState` JSDoc.
  const s = state.file.scopes[scope];
  const entries = s.entries;
  const { sortBy, sortOrder, filterType, searchQuery } = state.file;
  const artifactState = state.artifact;

  let filtered = entries;

  // Filter by type
  if (filterType) {
    filtered = filtered.filter((e: FsEntry) => {
      if (e.is_dir) return true;
      const ext = e.extension?.toLowerCase() || '';
      switch (filterType) {
        case 'document':
          return ['md', 'txt', 'pdf', 'doc', 'docx', 'rtf'].includes(ext);
        case 'code':
          return ['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'hpp', 'rb', 'php', 'swift', 'kt', 'scala', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'json', 'xml', 'html', 'css', 'scss', 'less', 'sql'].includes(ext);
        case 'image':
          return ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp'].includes(ext);
        case 'data':
          return ['json', 'yaml', 'yml', 'csv', 'xml', 'toml', 'ini', 'cfg'].includes(ext);
        default:
          return true;
      }
    });
  }

  // Filter by search query
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    filtered = filtered.filter((e: FsEntry) => e.name.toLowerCase().includes(q));
  }

  // Build artifact provenance map
  const artifactMap = new Map<string, { agentId: string; agentName: string; sessionId?: string; sessionTitle?: string; detectedAt: string; source: string }>();
  for (const a of artifactState.entries) {
    artifactMap.set(a.path, {
      agentId: a.agentId,
      agentName: a.agentName,
      sessionId: a.sessionId,
      sessionTitle: a.sessionTitle,
      detectedAt: a.detectedAt,
      source: a.source,
    });
  }

  // Merge provenance into entries
  const withProvenance: FsEntryWithProvenance[] = filtered.map((entry: FsEntry) => {
    const artifact = artifactMap.get(entry.path);
    if (artifact) {
      return {
        ...entry,
        sourceAgent: artifact.agentId,
        sourceAgentName: artifact.agentName,
        sourceSessionId: artifact.sessionId,
        sourceSessionTitle: artifact.sessionTitle,
        sourceDetectedAt: artifact.detectedAt,
        sourceType: artifact.source,
      };
    }
    return entry;
  });

  // Apply provenance filters
  let result = withProvenance;
  if (artifactState.selectedAgentFilter) {
    result = result.filter((e) => e.sourceAgent === artifactState.selectedAgentFilter);
  }
  if (artifactState.selectedSessionFilter) {
    result = result.filter((e) => e.sourceSessionId === artifactState.selectedSessionFilter);
  }

  // Sort
  const sorted = [...result];
  const dirs = sorted.filter((e) => e.is_dir);
  const files = sorted.filter((e) => !e.is_dir);

  const sortFn = (a: FsEntryWithProvenance, b: FsEntryWithProvenance) => {
    const dir = sortOrder === 'asc' ? 1 : -1;
    switch (sortBy) {
      case 'name':
        return dir * a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      case 'date':
        return dir * a.modified_at.localeCompare(b.modified_at);
      case 'size':
        return dir * (a.size - b.size);
      case 'type':
        return dir * ((a.extension || '').localeCompare(b.extension || ''));
      case 'source-agent':
        return dir * ((a.sourceAgentName || '').localeCompare(b.sourceAgentName || ''));
      default:
        return 0;
    }
  };

  dirs.sort(sortFn);
  files.sort(sortFn);

  return [...dirs, ...files];
};
