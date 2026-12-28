/**
 * vitest setup file
 *
 * Loaded once per test run. Registers the
 * `@testing-library/jest-dom` matchers (toBeInTheDocument, etc.) so
 * component tests can use the standard jest-dom API.
 *
 * We import from the monorepo root's node_modules path because
 * `@testing-library/jest-dom`'s `/vitest` subpath expects to resolve
 * the `vitest` package at the install location. Workspace hoisting
 * puts vitest at the repo root.
 */

import * as matchers from '@testing-library/jest-dom/matchers';
import { expect, vi } from 'vitest';

expect.extend(matchers);

// Ponytail: Antd's Tabs / responsive observer calls window.matchMedia +
// ResizeObserver during passive effects; jsdom doesn't ship either.
// Tests that mount Tabs / Modal / Drawer would otherwise crash. The
// stubs are no-ops — enough to let Antd render without throwing.
if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  // ⭐ sigma（图谱渲染层 SpaceGraphCanvas）的模块**顶层**会读
  //   `WebGL2RenderingContext.UNSIGNED_BYTE` 等静态常量，jsdom 没有这些全局
  //   ⇒ 任何 import 链碰到它的测试文件都在加载期崩（ReferenceError）。
  //   这里垫一个最小壳：只为让 sigma 的模块加载通过 —— 组件在 jsdom 测试里
  //   整个被 mock 掉（见 space-graph-view.test.tsx），不会真的执行渲染。
  for (const name of ['WebGL2RenderingContext', 'WebGLRenderingContext'] as const) {
    if (typeof (globalThis as Record<string, unknown>)[name] === 'undefined') {
      (globalThis as Record<string, unknown>)[name] = new Proxy(class {}, {
        get: (target, prop) => (prop in target ? Reflect.get(target, prop) : 0),
      });
    }
  }
}
// Suppress noisy Antd deprecation warnings (e.g. `destroyOnClose`) during
// tests — they're not actionable from a unit test.
vi.spyOn(console, 'warn').mockImplementation(() => undefined);
