/**
 * dockOpener.test.ts — Plan fix-01 (v1.0.29) · ADR-039 · R15
 *
 * Pure-function tests for the dock-opener pipeline. We avoid
 * invoking Tauri (no `resolve_canonical_path` round-trip) and
 * exercise only the classification + ownership logic, which is
 * where most of the R15 contracts live.
 *
 * 2026-11-23 — 追加「相对路径回退」回归锁：SessionArtifactPill 的
 * artifactId 可能是相对路径（`outputs/cover/prompt.txt`），旧版
 * openProductTarget 直接 return null ⇒ 点击产物无响应（用户报告）。
 */
import { describe, expect, test, vi } from 'vitest';
import {
  buildBrowserOpenPayload,
  classifyProductTarget,
  looksLikeRelativePath,
  openProductTarget,
  resolveOwner,
  tabIdForKind,
} from './dockOpener';

describe('classifyProductTarget', () => {
  test('recognises http(s) URLs', () => {
    expect(classifyProductTarget('https://example.com')).toEqual({
      kind: 'url',
      url: 'https://example.com',
    });
    expect(classifyProductTarget('http://localhost:5173/')).toEqual({
      kind: 'url',
      url: 'http://localhost:5173/',
    });
  });

  test('recognises angle-bracketed URLs as emitted by agents', () => {
    expect(classifyProductTarget('<https://example.com/report>')).toEqual({
      kind: 'url',
      url: 'https://example.com/report',
    });
  });

  test('recognises quoted URLs', () => {
    expect(classifyProductTarget('"https://example.com"')).toEqual({
      kind: 'url',
      url: 'https://example.com',
    });
  });

  test('recognises absolute Unix paths', () => {
    expect(classifyProductTarget('/Users/me/app/src/index.ts')).toEqual({
      kind: 'path',
      absolutePath: '/Users/me/app/src/index.ts',
    });
  });

  test('recognises absolute Windows paths', () => {
    expect(classifyProductTarget('C:\\Users\\me\\app\\src\\index.ts')).toEqual({
      kind: 'path',
      absolutePath: 'C:\\Users\\me\\app\\src\\index.ts',
    });
    expect(classifyProductTarget('D:/data/report.html')).toEqual({
      kind: 'path',
      absolutePath: 'D:/data/report.html',
    });
  });

  test('rejects relative paths', () => {
    expect(classifyProductTarget('src/index.ts')).toBeNull();
    expect(classifyProductTarget('./foo')).toBeNull();
  });

  test('rejects non-URL non-path text', () => {
    expect(classifyProductTarget('hello world')).toBeNull();
    expect(classifyProductTarget('foo bar')).toBeNull();
  });

  test('rejects empty / whitespace input', () => {
    expect(classifyProductTarget('')).toBeNull();
    expect(classifyProductTarget('   ')).toBeNull();
  });
});

describe('resolveOwner', () => {
  test('returns current-app when path is inside the app', () => {
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/Users/me/app/src/x.ts' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: '/Users/me/space',
      }),
    ).toBe('current-app');
  });

  test('returns space when path is inside the space but not the app', () => {
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/Users/me/space/note.md' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: '/Users/me/space',
      }),
    ).toBe('space');
  });

  test('returns current-app when path equals app root', () => {
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/Users/me/app' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: null,
      }),
    ).toBe('current-app');
  });

  test('returns unknown when path matches neither', () => {
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/tmp/random.txt' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: '/Users/me/space',
      }),
    ).toBe('unknown');
  });

  test('returns unknown for URLs regardless of roots', () => {
    expect(
      resolveOwner({
        target: { kind: 'url', url: 'https://example.com' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: '/Users/me/space',
      }),
    ).toBe('unknown');
  });

  test('handles missing roots (null)', () => {
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/Users/me/app/x' },
        currentAppPath: null,
        spaceRootPath: null,
      }),
    ).toBe('unknown');
  });

  test('does not match sibling that shares a prefix', () => {
    // /Users/me/app2 is NOT inside /Users/me/app despite the
    // string prefix. Trailing-separator handling must reject.
    expect(
      resolveOwner({
        target: { kind: 'path', absolutePath: '/Users/me/app2/x' },
        currentAppPath: '/Users/me/app',
        spaceRootPath: null,
      }),
    ).toBe('unknown');
  });
});

describe('buildBrowserOpenPayload', () => {
  test('wraps the URL in the pendingOpen shape', () => {
    expect(buildBrowserOpenPayload('https://example.com')).toEqual({
      url: 'https://example.com',
    });
  });
});

describe('tabIdForKind', () => {
  test('returns the canonical id for each kind', () => {
    expect(tabIdForKind('current-app')).toBe('current-app');
    expect(tabIdForKind('space')).toBe('space');
    expect(tabIdForKind('browser')).toBe('browser');
  });
});

describe('looksLikeRelativePath', () => {
  test('accepts typical artifact paths', () => {
    expect(looksLikeRelativePath('outputs/cover/prompt.txt')).toBe(true);
    expect(looksLikeRelativePath('./foo/bar.md')).toBe(true);
    expect(looksLikeRelativePath('report.md')).toBe(true);
    expect(looksLikeRelativePath('a\\b\\c.png')).toBe(true);
  });

  test('rejects URLs / absolute paths / other schemes', () => {
    expect(looksLikeRelativePath('https://example.com/x')).toBe(false);
    expect(looksLikeRelativePath('/abs/path.txt')).toBe(false);
    expect(looksLikeRelativePath('C:\\abs\\path.txt')).toBe(false);
    expect(looksLikeRelativePath('file:///x/y')).toBe(false);
    expect(looksLikeRelativePath('mailto:a@b')).toBe(false);
  });

  test('rejects prose / bare words / suspicious text', () => {
    expect(looksLikeRelativePath('hello world')).toBe(false);
    expect(looksLikeRelativePath('chmod')).toBe(false);
    expect(looksLikeRelativePath('')).toBe(false);
    expect(looksLikeRelativePath('$OUT/x.md')).toBe(false);
    expect(looksLikeRelativePath('a "quoted" thing.md')).toBe(false);
  });
});

describe('openProductTarget — relative-path fallback（2026-11-23 回归锁）', () => {
  function makeDeps() {
    return {
      currentAppPath: '/Users/me/app',
      spaceRootPath: '/Users/me/space',
      dispatch: vi.fn(),
    };
  }

  test('相对产物路径 → 拼到 app root → owner=current-app → dispatch dock 打开', async () => {
    const deps = makeDeps();
    const res = await openProductTarget('outputs/cover/prompt.txt', deps);
    expect(res.raw).toEqual({
      kind: 'path',
      absolutePath: '/Users/me/app/outputs/cover/prompt.txt',
    });
    expect(res.owner).toBe('current-app');
    expect(res.pending).toEqual({
      absolutePath: '/Users/me/app/outputs/cover/prompt.txt',
      reveal: 'preview',
    });
    // addTab + requestOpen + setOpen + setWidth（dock 自动扩宽）——
    // 缺任何一步都可能表现为「点了没反应」
    expect(deps.dispatch).toHaveBeenCalledTimes(4);
  });

  test('app root 拼不中时退回 space root', async () => {
    const deps = makeDeps();
    // 测试环境 tryCanonicalize 恒 exists:true ⇒ 命中第一个 base（app）。
    // 这里把 currentAppPath 置空，验证退到 space。
    const res = await openProductTarget('notes/todo.md', {
      currentAppPath: null,
      spaceRootPath: '/Users/me/space',
      dispatch: deps.dispatch,
    });
    expect(res.raw).toEqual({
      kind: 'path',
      absolutePath: '/Users/me/space/notes/todo.md',
    });
    expect(res.owner).toBe('space');
  });

  test('两个 root 都缺 → 维持旧行为（pending=null，不 dispatch）', async () => {
    const deps = makeDeps();
    const res = await openProductTarget('outputs/x.txt', {
      currentAppPath: null,
      spaceRootPath: null,
      dispatch: deps.dispatch,
    });
    expect(res.pending).toBeNull();
    expect(deps.dispatch).not.toHaveBeenCalled();
  });

  test('明显不是路径的文本维持旧行为', async () => {
    const deps = makeDeps();
    const res = await openProductTarget('hello world', deps);
    expect(res.pending).toBeNull();
    expect(deps.dispatch).not.toHaveBeenCalled();
  });
});
