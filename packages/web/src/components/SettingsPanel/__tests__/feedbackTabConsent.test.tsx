/**
 * feedbackTabConsent.test.tsx —— 批注（2026-12-13 十八次）守卫
 *
 * 背景：首启协议确认只在**新用户**的初始化向导里出现；已经建过团队的老用户不会再进向导，
 * 所以他们需要一个「补一次同意」的入口 —— 放在 设置 →「隐私与数据」。
 *
 * 这个文件钉三件事：
 *   C1 没有有效同意时：页面顶部出现「同意并开启体验改进计划」的卡片（不能只有开关）。
 *   C2 点「同意并开启」⇒ 调 `telemetry_set_consent({ accepted: true })` 并刷新状态
 *      （这条命令会同时写 consentVersion 与两类开关，避免「开关开着却被门禁拦」）。
 *   C3 已经有有效同意时：不再展示这张卡片（不重复打扰）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => vi.fn());

vi.mock('../../../services/tauri', () => ({ invoke: invokeMock }));
vi.mock('../../../services/toast', () => ({ showAppToast: toastMock }));

import { FeedbackTab } from '../FeedbackTab';

const BASE_STATUS = {
  clientId: 'cid-1',
  alias: 'A1',
  hasToken: false,
  uxOptIn: false,
  crashOptIn: false,
  linked: false,
  consentVersion: 0,
  consentVersionRequired: 1,
  hasConsent: false,
  lastFlushAt: null,
  lastError: null,
};

function mockStatus(over: Partial<typeof BASE_STATUS>) {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'telemetry_status') return { ...BASE_STATUS, ...over };
    return {};
  });
}

beforeEach(() => {
  cleanup();
  invokeMock.mockReset();
  toastMock.mockReset();
});

describe('设置 → 隐私与数据：老用户「同意并开启」', () => {
  it('C1 未同意 ⇒ 顶部有同意卡片（带两份协议入口）', async () => {
    mockStatus({});
    render(<FeedbackTab />);

    const cta = await screen.findByTestId('telemetry-consent-cta');
    expect(cta.textContent).toContain('同意并开启体验改进计划');
    expect(screen.getByTestId('telemetry-consent-agree')).toBeTruthy();
    expect(screen.getByTestId('telemetry-consent-open-terms')).toBeTruthy();
    expect(screen.getByTestId('telemetry-consent-open-privacy')).toBeTruthy();
  });

  it('C2 点「同意并开启」⇒ 写 telemetry_set_consent({accepted:true}) 并刷新状态', async () => {
    mockStatus({});
    render(<FeedbackTab />);
    await screen.findByTestId('telemetry-consent-cta');

    fireEvent.click(screen.getByTestId('telemetry-consent-agree'));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('telemetry_set_consent', { accepted: true });
    });
    // 同意后会重新拉状态（一次初始 + 一次刷新）
    await waitFor(() => {
      const statusCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'telemetry_status');
      expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    });
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('已同意'));
  });

  it('C2b 同意失败 ⇒ 如实报错，不假装成功', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'telemetry_status') return { ...BASE_STATUS };
      if (cmd === 'telemetry_set_consent') throw new Error('sidecar 挂了');
      return {};
    });
    render(<FeedbackTab />);
    await screen.findByTestId('telemetry-consent-cta');

    fireEvent.click(screen.getByTestId('telemetry-consent-agree'));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('同意失败'), 'error');
    });
  });

  it('C3 已有有效同意 ⇒ 不再展示同意卡片', async () => {
    mockStatus({ hasConsent: true, consentVersion: 1, uxOptIn: true, crashOptIn: true });
    render(<FeedbackTab />);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('telemetry_status');
    });
    expect(screen.queryByTestId('telemetry-consent-cta')).toBeNull();
  });

  it('C3b 页面里的协议全文入口可打开《隐私政策》', async () => {
    mockStatus({ hasConsent: true, consentVersion: 1 });
    render(<FeedbackTab />);
    await screen.findByTestId('feedback-tab');

    fireEvent.click(await screen.findByTestId('telemetry-open-privacy'));
    expect(await screen.findByTestId('legal-doc-dialog-privacy')).toBeTruthy();
  });
});
