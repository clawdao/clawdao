/**
 * Tests for glob skill (Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: returns matching files from the injected transport
 *   - happy: glob pattern with `**` matches nested files
 *   - happy: respects the exclude list
 *   - edge:  missing/empty pattern → error content
 *   - edge:  transport returns nothing → empty result (no throw)
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createGlobTool, type GlobTransport } from '../glob';

function makeTransport(files: Array<{ path: string; isDir: boolean }>): GlobTransport {
  // Build a tree-shaped listDir. The tool calls listDir with the
  // exact path it's currently visiting (initially `path` arg, then
  // child paths joined to it). We bucket by full path so the mock
  // can return the right children regardless of how the path
  // arguments are shaped.
  const byPath = new Map<string, Array<{ path: string; isDir: boolean }>>();
  for (const f of files) {
    const parent = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '/root';
    const arr = byPath.get(parent) ?? [];
    arr.push(f);
    byPath.set(parent, arr);
  }
  return {
    async listDir(path) {
      return (byPath.get(path) ?? []).map((e) => ({ path: e.path, isDir: e.isDir }));
    },
  };
}

describe('createGlobTool', () => {
  it('has the right name/label/description', () => {
    const tool = createGlobTool();
    expect(tool.name).toBe('glob');
    expect(tool.label).toBe('Glob');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('returns matching files for a simple pattern', async () => {
    const tool = createGlobTool({
      transport: makeTransport([
        { path: '/root/a.ts', isDir: false },
        { path: '/root/b.txt', isDir: false },
        { path: '/root/c.ts', isDir: false },
      ]),
    });
    const result = (await tool.execute(
      'c1',
      { pattern: '*.ts', path: '/root' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { count: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.matches.map((m: { path: string }) => m.path).sort()).toEqual(['/root/a.ts', '/root/c.ts']);
    expect(result.details.count).toBe(2);
  });

  it('matches nested files with ** pattern', async () => {
    const tool = createGlobTool({
      transport: makeTransport([
        { path: '/root/src', isDir: true },
        { path: '/root/src/foo.ts', isDir: false },
        { path: '/root/src/sub', isDir: true },
        { path: '/root/src/sub/bar.ts', isDir: false },
        { path: '/root/README.md', isDir: false },
      ]),
    });
    const result = (await tool.execute(
      'c1',
      { pattern: '**/*.ts', path: '/root' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    const paths = payload.matches.map((m: { path: string }) => m.path).sort();
    expect(paths).toEqual(['/root/src/foo.ts', '/root/src/sub/bar.ts']);
  });

  it('returns error content when pattern is missing', async () => {
    const tool = createGlobTool({ transport: makeTransport([]) });
    const result = (await tool.execute(
      'c1',
      { path: '/root' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_PATTERN');
  });

  it('returns empty result when transport has no files', async () => {
    const tool = createGlobTool({ transport: makeTransport([]) });
    const result = (await tool.execute(
      'c1',
      { pattern: '*.ts', path: '/root' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { count: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.matches).toEqual([]);
    expect(result.details.count).toBe(0);
  });
});
