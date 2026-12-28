/**
 * services/__tests__/fsScope.test.ts — v1.0.30 收尾
 *
 * 钉住「目录一换就补一次 scope、同一个目录不重复发 invoke、失败可重试」
 * 三件事。前两条是性能（拖拽 / 切 tab 会频繁触发），第三条关系到
 * 补 scope 失败后会不会永久卡死在这条链路上。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../tauri', () => ({ invoke }));

import { allowFsScope, allowFsScopeForPaths, parentDir, useFsScope } from '../fsScope';

beforeEach(() => {
  invoke.mockClear();
  invoke.mockImplementation(async () => null);
});

describe('parentDir', () => {
  it('handles both separators and keeps the root intact', () => {
    expect(parentDir('/a/b/c.png')).toBe('/a/b');
    expect(parentDir('C:\\a\\b\\c.png')).toBe('C:\\a\\b');
    expect(parentDir('/solo')).toBe('/solo');
  });
});

describe('allowFsScope', () => {
  it('invokes the command with the path, deduped per directory', async () => {
    await allowFsScope('/Users/me/proj');
    await allowFsScope('/Users/me/proj/'); // 结尾斜杠归一化后是同一个
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('allow_fs_scope_directory', { path: '/Users/me/proj' });
  });

  it('re-arms after a failure so a later attempt can succeed', async () => {
    invoke.mockRejectedValueOnce(new Error('boom'));
    await allowFsScope('/Users/me/flaky');
    expect(invoke).toHaveBeenCalledTimes(1);

    invoke.mockImplementation(async () => null);
    await allowFsScope('/Users/me/flaky');
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('never throws — a missing scope must not break the caller', async () => {
    invoke.mockRejectedValue(new Error('no such command'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(allowFsScope('/Users/me/other')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ignores empty input', async () => {
    await allowFsScope(null);
    await allowFsScope(undefined);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('allowFsScopeForPaths', () => {
  it('dedupes a batch before dispatching', async () => {
    await allowFsScopeForPaths(['/a', '/a/', '/b', null, undefined]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe('useFsScope', () => {
  it('is a thin wrapper over allowFsScope on mount / path change', async () => {
    const { renderHook } = await import('@testing-library/react');
    const { rerender } = renderHook(({ path }: { path: string | null }) => useFsScope(path), {
      initialProps: { path: '/Users/me/p1' as string | null },
    });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('allow_fs_scope_directory', { path: '/Users/me/p1' }));

    rerender({ path: '/Users/me/p2' });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('allow_fs_scope_directory', { path: '/Users/me/p2' }));

    rerender({ path: null });
    // null 不该再发 invoke
    const before = invoke.mock.calls.length;
    await new Promise((r) => setTimeout(r, 10));
    expect(invoke.mock.calls.length).toBe(before);
  });
});
