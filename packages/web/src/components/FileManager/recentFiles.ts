/**
 * Recently opened files in Space — powers the Quick Switcher's default list
 * (Obsidian-style "recent files"). Persisted to localStorage so it survives
 * app restarts.
 */

const STORAGE_KEY = 'clawdao:space:recent-files';
const MAX_RECENT = 20;

export interface RecentFile {
  name: string;
  path: string;
  is_dir: boolean;
  extension: string | null;
  openedAt: number;
}

export function getRecentFiles(): RecentFile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentFile[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((f) => f && typeof f.path === 'string')
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export function recordRecentFile(file: {
  name: string;
  path: string;
  is_dir?: boolean;
  extension?: string | null;
}): RecentFile[] {
  const entry: RecentFile = {
    name: file.name,
    path: file.path,
    is_dir: !!file.is_dir,
    extension: file.extension ?? null,
    openedAt: Date.now(),
  };
  const next = [entry, ...getRecentFiles().filter((f) => f.path !== entry.path)].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // best-effort persistence
  }
  return next;
}
