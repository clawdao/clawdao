/**
 * `crash-notice-host.test.tsx` —— v1.0.34 / plan 083 · W3 通知条守卫。
 *
 * ⭐ 守卫的是**用户可见的行为**（plan 083 §3 A2 / A5 / B2 / G-2），
 *   不是「函数返回了什么」：
 *   · G-2  ⇒ 通知条**出现**且**可关闭**
 *   · A2   ⇒ 同一崩溃连发 20 次 ⇒ **只弹 1 条**（落盘不去重，弹窗去重）
 *   · A5   ⇒ 详情抽屉展示的内容 **==** 上报体（逐字相同 ⇒ 所见即所报）
 *   · B2   ⇒ 通知条**不抢层级**（z-index 低于决策点底座 9900）
 *
 * ⚠️ **不 mock 整个 tauri 模块**：只 mock `invoke` 这一个出口
 *   （plan 082 / AGENTS.md Δ317 的教训：守卫量的是**生产路径**）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import CrashNoticeHost from '../CrashNoticeHost';
import { showCrashNotice, CRASH_NOTICE_ZINDEX } from '../../../services/telemetry/crashNotice';
import { buildCrashBundle, type CrashBundle } from '../../../services/telemetry/crashBundle';
import {
  _setCrashReportPathForTests,
  buildCrashReportJson,
  reportCrash,
} from '../../../services/telemetry/crashReporter';

const invokeMock = vi.fn(async (_cmd: string, _args?: unknown) => ({ status: 200, body: '{}' }));

vi.mock('../../../services/tauri', () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
  invokeNative: vi.fn(async () => '1.0.34'),
}));

function makeBundle(overrides: Partial<CrashBundle> = {}): CrashBundle {
  return {
    ...buildCrashBundle({
      signal: 'E1',
      app: { version: '1.0.34', platform: 'darwin', arch: 'arm64', isDev: false, gatewayPort: 5291 },
      error: { name: 'TypeError', message: 'boom', stack: '\n    at Foo (a.ts:1:1)' },
    }),
    ...overrides,
  };
}

describe('plan 083 · W3 崩溃通知条', () => {
  beforeEach(() => {
    invokeMock.mockClear();
  });

  afterEach(() => {
    cleanup();
    _setCrashReportPathForTests(null);
  });

  it('G-2 通知条出现（且带信号编号）', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    const notice = screen.getByTestId('crash-notice');
    expect(notice).toBeTruthy();
    expect(notice.getAttribute('data-signal')).toBe('E1');
    expect(notice.textContent).toContain('界面渲染崩溃');
  });

  it('G-2b 通知条**可关闭**（点 × 后消失）', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    expect(screen.getByTestId('crash-notice')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('关闭通知'));
    expect(screen.queryByTestId('crash-notice')).toBeNull();
  });

  it('A2 同一崩溃连发 20 次 ⇒ 只弹 **1** 条', () => {
    render(<CrashNoticeHost />);
    act(() => {
      for (let i = 0; i < 20; i += 1) showCrashNotice(makeBundle());
    });
    expect(screen.getAllByTestId('crash-notice')).toHaveLength(1);
  });

  it('A5 详情抽屉展示的内容 **逐字等于** 上报体', async () => {
    // ⭐ 端点待 ddn-hub 确认（plan 083 §5 P-2）⇒ 这里用测试槽位顶上，
    //   才能测到**完整发送链路**（抽屉里的 == 发出去的）。
    _setCrashReportPathForTests('/api/v1/client/crash');
    const bundle = makeBundle();
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(bundle);
    });
    fireEvent.click(screen.getByText('查看详情'));
    const pre = screen.getByTestId('crash-detail-json');
    expect(pre.textContent).toBe(buildCrashReportJson(bundle));

    // ⭐ 真的点「发送」⇒ 上报体必须与抽屉里的 JSON 是同一份。
    fireEvent.click(screen.getAllByText('发送给 ClawDao 团队')[0]!);
    await act(async () => { await Promise.resolve(); });
    const call = invokeMock.mock.calls.find((c) => c[0] === 'proxy_http_request');
    expect(call).toBeTruthy();
    const req = (call![1] as { req: { bodyJson: unknown } }).req;
    expect(req.bodyJson).toEqual(JSON.parse(buildCrashReportJson(bundle)));
  });

  it('A5b 端点**未配置**时不发任何数据（如实返回「未配置」）', async () => {
    const bundle = makeBundle();
    const result = await reportCrash(bundle);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('端点未配置');
    // ⭐ 一条请求都没发出去。
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'proxy_http_request')).toHaveLength(0);
  });

  it('B2 通知条**不抢层级**（低于决策点底座 9900）', () => {
    expect(CRASH_NOTICE_ZINDEX).toBeLessThan(9900);
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    const region = screen.getByRole('region', { name: '崩溃通知' });
    expect(Number(region.style.zIndex)).toBe(CRASH_NOTICE_ZINDEX);
  });

  it('B2b 通知条在**右上角**（不压底部输入框）', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    const region = screen.getByRole('region', { name: '崩溃通知' });
    expect(region.className).toContain('top-4');
    expect(region.className).toContain('right-4');
    expect(region.className).not.toContain('bottom-');
  });
});

/**
 * ⭐ v1.0.34 / plan 091 —— 上报端点**未就绪**时的行为守卫。
 *
 * ## 病根
 *
 * 旧实现里「发送给 ClawDao 团队」按钮**永远存在**，而端点未配置时
 * `reportCrash()` **必然**返回「端点未配置」⇒ 用户点一下必然看到一条红色报错
 * （用户 2026-11-05 的截图就是这条），而且报错文案里还带着
 * 内部工程编号「plan 083 §5 P-2 待 ddn-hub 确认」。
 *
 * ⇒ 守卫两件事：
 *   ① 端点未就绪 ⇒ **不出现**那个必然失败的按钮，改给一条**今天就能用**的路；
 *   ② 用户可见文案**不含**任何内部工程编号。
 */
describe('plan 091 · 崩溃上报端点未就绪', () => {
  const writeText = vi.fn(async () => {});

  beforeEach(() => {
    invokeMock.mockClear();
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (t: string) => writeText(t) },
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    _setCrashReportPathForTests(null);
  });

  it('G-1 端点未配置 ⇒ **不出现**「发送给 ClawDao 团队」按钮', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    expect(screen.queryByText('发送给 ClawDao 团队')).toBeNull();
    // ⭐ 取而代之给的是**可用**的那条路
    expect(screen.getAllByText('复制反馈内容').length).toBeGreaterThan(0);
  });

  it('G-2 端点未配置 ⇒ 点「复制反馈内容」把 JSON 复制到剪贴板，且**不发任何请求**', async () => {
    const bundle = makeBundle();
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(bundle);
    });
    await act(async () => {
      fireEvent.click(screen.getAllByText('复制反馈内容')[0]!);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toBe(buildCrashReportJson(bundle));
    // ⭐ 一条网络请求都没发（端点没配 ⇒ 不该有任何出站）
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'proxy_http_request')).toHaveLength(0);
  });

  it('G-3 端点未配置 ⇒ 详情抽屉里**同样**没有那个必然失败的按钮（两处共用一份动作区）', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    fireEvent.click(screen.getByText('查看详情'));
    expect(screen.queryByText('发送给 ClawDao 团队')).toBeNull();
    expect(screen.getAllByText('复制反馈内容').length).toBeGreaterThan(0);
  });

  it('G-4 用户可见文案**不含**内部工程编号', () => {
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    fireEvent.click(screen.getByText('查看详情'));
    const noticeText = screen.getByTestId('crash-notice').textContent ?? '';
    const drawerText = screen.getByTestId('crash-detail').textContent ?? '';
    for (const text of [noticeText, drawerText]) {
      expect(text).not.toMatch(/plan\s*0?\d+/i);
      expect(text).not.toContain('P-2');
      expect(text).not.toContain('ddn-hub');
    }
  });

  it('G-5 端点**已配置** ⇒ 「发送给 ClawDao 团队」照旧出现（能力不被阉割）', () => {
    _setCrashReportPathForTests('/api/v1/client/crash');
    render(<CrashNoticeHost />);
    act(() => {
      showCrashNotice(makeBundle());
    });
    expect(screen.getAllByText('发送给 ClawDao 团队').length).toBeGreaterThan(0);
    expect(screen.queryByText('复制反馈内容')).toBeNull();
  });
});
