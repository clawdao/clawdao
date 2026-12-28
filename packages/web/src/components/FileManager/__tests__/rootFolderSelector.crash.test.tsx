/**
 * ⭐⭐⭐ **「空间」页白屏的崩溃点**守卫（v1.0.33 fix-16）。
 *
 * ## 用户实测症状
 *
 * 浏览器形态进「空间」页 ⇒ 整页白屏：
 * `Minified React error #31 … object with keys {__fallbackToNative, status, detail}`
 *
 * ## 这两条不变式守住**崩溃点本身**（不是上游）
 *
 * 1. ⭐ `getWorkspacePath()` **只接受字符串** ——
 *    拿到对象（gateway 的 501 哨兵）必须**抛错**，
 *    绝不能让它流进 redux 的 `rootPath`。
 * 2. ⭐ `RootFolderSelector` **只渲染字符串** ——
 *    即使 redux 里已经混进了对象（上游漏了），这里也**不许崩**，
 *    退化成显示「选择文件夹」。
 *
 * 上游（web 模式不吐哨兵 / sidecar 实现 get_clawdao_home）由
 * `webModeNoSentinel.test.ts` 与 `scripts/audit/web-command-coverage.mjs` 守着；
 * 这两条是**纵深防御**——三层里任何一层单独失守，都不会白屏。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const mockInvoke = vi.fn();

vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  // ⭐ plan 090：事件面收敛到 `@/services/tauri` ⇒ 这个 mock 也必须提供
  // `listen`（组件链会经过 `agentRouterService` 的顶层 `listen(...)`）。
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
  emitTo: vi.fn(() => Promise.resolve()),
}));

import fileReducer, { setRootPath } from '../../../store/slices/file.slice';
import { RootFolderSelector } from '../RootFolderSelector';

describe('「空间」页崩溃点守卫（v1.0.33 fix-16）', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  describe('① getWorkspacePath() 只接受字符串', () => {
    it('⭐⭐⭐ gateway 回了一个**对象**（501 哨兵）⇒ 必须抛错，不许把对象当路径', async () => {
      // 这就是 gateway 501 时 webInvoke 曾经吐出来的那个形状
      mockInvoke.mockResolvedValue({
        __fallbackToNative: true,
        status: 501,
        detail: 'not implemented',
      });

      const { getWorkspacePath } = await import('../../../services/workspace');

      await expect(getWorkspacePath()).rejects.toThrow(/non-string|workspace path/i);
    });

    it('⭐ 正常字符串 ⇒ 原样返回', async () => {
      mockInvoke.mockResolvedValue('C:\\Users\\devuser\\ClawDao');

      const { getWorkspacePath } = await import('../../../services/workspace');

      await expect(getWorkspacePath()).resolves.toBe('C:\\Users\\devuser\\ClawDao');
    });

    it('⭐ 空串 ⇒ 也算非法（宁可「没有工作区」，也不要一个坏路径）', async () => {
      mockInvoke.mockResolvedValue('');

      const { getWorkspacePath } = await import('../../../services/workspace');

      await expect(getWorkspacePath()).rejects.toThrow(/non-string|workspace path/i);
    });
  });

  describe('② RootFolderSelector 只渲染字符串', () => {
    function renderWithRootPath(rootPath: unknown) {
      const store = configureStore({
        reducer: { file: fileReducer } as never,
      });
      // 直接把 rootPath 塞成「对象」—— 模拟上游没守住时的最坏情况
      store.dispatch(setRootPath({ scope: 'space', path: rootPath as never }));
      return render(
        <Provider store={store}>
          <RootFolderSelector />
        </Provider>,
      );
    }

    it('⭐⭐⭐ rootPath 是**对象** ⇒ 不许崩，退化成「选择文件夹」', () => {
      const sentinel = { __fallbackToNative: true, status: 501, detail: 'x' };
      expect(() => renderWithRootPath(sentinel)).not.toThrow();
      expect(screen.getByText('选择文件夹')).toBeTruthy();
    });

    it('⭐ rootPath 是正常字符串 ⇒ 显示它', () => {
      renderWithRootPath('C:\\Users\\devuser\\ClawDao');
      expect(screen.getByText('C:\\Users\\devuser\\ClawDao')).toBeTruthy();
    });
  });
});
