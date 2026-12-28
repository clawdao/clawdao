/**
 * `app/__tests__/windowNavigation.test.ts` — v1.0.36 / plan 144
 *
 * 守「窗口级导航监听**卸载得干净**」这条不变量。
 *
 * ── 曾经的 bug（plan 144 取证） ────────────────────────────────────────────
 *
 * `App.tsx` 里原本就地注册五个窗口监听，卸载时写成：
 *
 * ```ts
 * window.addEventListener('clawdao-navigate-apps', () => setActiveView('apps'));
 * window.removeEventListener('clawdao-navigate-apps', () => setActiveView('apps')); // ← 新函数
 * ```
 *
 * `removeEventListener` 按**函数引用**匹配 ⇒ 传新函数 ⇒ **移除没发生**
 * ⇒ 加上 effect 每次渲染都重跑（依赖里有非 memo 的普通函数）
 * ⇒ 监听**随渲染次数线性堆积** ⇒ 派发一次事件触发 N 次。
 *
 * ⚠️ 这种 bug 不报错，只是越来越慢 ⇒ 必须用**行为级**判据守，不能只靠读源码。
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { registerWindowNavigation } from '../windowNavigation';
import { NAVIGATE_TO_SESSIONS_EVENT } from '../../services/space/spaceAiDispatch';
import { stripSourceComments as stripComments } from '../../test-utils/stripSourceComments';

const noop = () => undefined;

/** 造一套最小可用的 options。 */
const makeOptions = (setActiveView = vi.fn()) => ({
  setActiveView,
  onOpenApp: noop,
  onNavigateToEmployees: noop,
});

describe('plan 144 · 窗口导航监听的注册 / 卸载', () => {
  it('卸载后，事件**不再**触发 handler（removeEventListener 真摘干净了）', () => {
    const setActiveView = vi.fn();
    const cleanup = registerWindowNavigation(makeOptions(setActiveView));

    cleanup();
    window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'));

    expect(setActiveView, '卸载后不该再被触发').not.toHaveBeenCalled();
  });

  it('⚠️ 回归护栏：反复「注册 → 卸载」N 次，监听**不累积**', () => {
    // 这条正是老 bug 的判据：老写法（removeEventListener 传新函数）下
    // 每一次「注册 → 卸载」都会**留下一条**监听 ⇒ 派发一次会被触发 N 次。
    // 修好后：卸载干净 ⇒ 残留 0 条 ⇒ 派发一次触发 0 次。
    const setActiveView = vi.fn();
    for (let i = 0; i < 5; i += 1) {
      registerWindowNavigation(makeOptions(setActiveView))();
    }

    window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'));

    expect(setActiveView, '反复注册/卸载后不该残留任何监听').toHaveBeenCalledTimes(0);
  });

  it('注册期间：派发一次只触发一次（不会重复触发）', () => {
    const setActiveView = vi.fn();
    const cleanup = registerWindowNavigation(makeOptions(setActiveView));

    window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'));

    expect(setActiveView).toHaveBeenCalledTimes(1);
    expect(setActiveView).toHaveBeenCalledWith('apps');
    cleanup();
  });

  it('注册期间：三个导航事件各自切到对应视图', () => {
    const setActiveView = vi.fn();
    const cleanup = registerWindowNavigation(makeOptions(setActiveView));

    window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'));
    window.dispatchEvent(new CustomEvent('clawdao-open-browser'));
    window.dispatchEvent(new CustomEvent('clawdao-navigate-stage'));

    expect(setActiveView.mock.calls).toEqual([['apps'], ['stage'], ['stage']]);
    cleanup();
  });

  it('「打开应用」与「跳到员工页」两个带 detail 的事件也照常透传', () => {
    const onOpenApp = vi.fn();
    const onNavigateToEmployees = vi.fn();
    const cleanup = registerWindowNavigation({
      setActiveView: noop,
      onOpenApp,
      onNavigateToEmployees,
    });

    window.dispatchEvent(new CustomEvent('clawdao-open-app', { detail: { url: 'x' } }));
    window.dispatchEvent(new CustomEvent('navigate-to-employees', { detail: { subView: 'org' } }));

    expect(onOpenApp).toHaveBeenCalledTimes(1);
    expect(onNavigateToEmployees).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('⭐ v1.0.38：整理面板跳「员工」Tab（真机：只写输入框不切视图 ⇒ 用户以为点了没反应）', () => {
    const setActiveView = vi.fn();
    const cleanup = registerWindowNavigation(makeOptions(setActiveView));

    window.dispatchEvent(new CustomEvent(NAVIGATE_TO_SESSIONS_EVENT));

    expect(setActiveView.mock.calls).toEqual([['sessions']]);
    cleanup();

    // 卸载后不该再被触发
    window.dispatchEvent(new CustomEvent(NAVIGATE_TO_SESSIONS_EVENT));
    expect(setActiveView).toHaveBeenCalledTimes(1);
  });

  it('防退化：`App.tsx` 不许再就地注册窗口导航监听（必须走 `registerWindowNavigation`）', () => {
    const src = readFileSync(path.resolve(__dirname, '../../App.tsx'), 'utf8');
    // ⚠️ 读源码的守卫必须先剥注释（否则注释里的示例会被当成真调用）。
    const code = stripComments(src);

    expect(
      /window\.addEventListener\(\s*'clawdao-/.test(code),
      'App.tsx 又就地注册了 clawdao-* 监听 ⇒ 必须走 registerWindowNavigation，'
      + '否则容易重蹈「removeEventListener 传新函数 ⇒ 移除无效」的覆辙。',
    ).toBe(false);
    expect(
      /window\.addEventListener\(\s*'navigate-to-employees'/.test(code),
      'App.tsx 又就地注册了 navigate-to-employees 监听 ⇒ 必须走 registerWindowNavigation。',
    ).toBe(false);
    expect(code).toContain('registerWindowNavigation');
  });
});
