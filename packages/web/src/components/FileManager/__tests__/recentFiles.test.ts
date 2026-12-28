import { beforeEach, describe, expect, it } from 'vitest';
import { getRecentFiles, recordRecentFile } from '../recentFiles';

describe('recentFiles', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts empty', () => {
    expect(getRecentFiles()).toEqual([]);
  });

  it('records a file and returns it newest-first', () => {
    recordRecentFile({ name: 'a.md', path: 'docs/a.md' });
    recordRecentFile({ name: 'b.md', path: 'docs/b.md' });
    const recent = getRecentFiles();
    expect(recent.map((f) => f.path)).toEqual(['docs/b.md', 'docs/a.md']);
  });

  it('dedupes by path and bumps to the top', () => {
    recordRecentFile({ name: 'a.md', path: 'docs/a.md' });
    recordRecentFile({ name: 'b.md', path: 'docs/b.md' });
    recordRecentFile({ name: 'a.md', path: 'docs/a.md' });
    const recent = getRecentFiles();
    expect(recent.map((f) => f.path)).toEqual(['docs/a.md', 'docs/b.md']);
    expect(recent).toHaveLength(2);
  });

  it('caps the list at 20 entries', () => {
    for (let i = 0; i < 25; i++) {
      recordRecentFile({ name: `f${i}.md`, path: `dir/f${i}.md` });
    }
    expect(getRecentFiles()).toHaveLength(20);
  });
});
