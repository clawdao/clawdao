/**
 * components/onboarding/LLMRequiredModal — first-run LLM setup modal.
 *
 * Pins the two-path UX from the request: 登录/注册领 100 万 Token (推荐)
 * and 自带 API Key (复用 ApiProviderConfigForm). The provider form is
 * mocked so the test stays decoupled from Redux / i18n wiring.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../model-management/ApiProviderConfigForm', () => ({
  ApiProviderConfigForm: ({ defaultSelectedProviderId }: { defaultSelectedProviderId?: string }) => (
    <div data-testid="provider-form">providerId:{defaultSelectedProviderId}</div>
  ),
}));

import LLMRequiredModal from '../LLMRequiredModal';

function setup(overrides: Partial<React.ComponentProps<typeof LLMRequiredModal>> = {}) {
  const props = {
    open: true,
    onClose: vi.fn(),
    onLogin: vi.fn(),
    onOpenDocs: vi.fn(),
    onConfigured: vi.fn(),
    onOpenGuide: vi.fn(),
    ...overrides,
  };
  render(<LLMRequiredModal {...props} />);
  return props;
}

describe('LLMRequiredModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers the 100 万 Token login path and the BYO-key path', () => {
    setup();
    expect(screen.getByText('登录 / 注册，领取 100 万 Token')).toBeInTheDocument();
    expect(screen.getByText('首次注册赠送 100 万 Token')).toBeInTheDocument();
    expect(screen.getByText('使用自己的 API Key')).toBeInTheDocument();
  });

  it('triggers onLogin when the recommended card is clicked', () => {
    const props = setup();
    fireEvent.click(screen.getByText('登录 / 注册'));
    expect(props.onLogin).toHaveBeenCalledTimes(1);
  });

  it('swaps to the embedded provider form on 立即配置', () => {
    setup();
    expect(screen.queryByTestId('provider-form')).toBeNull();
    fireEvent.click(screen.getByText('立即配置'));
    expect(screen.getByTestId('provider-form')).toHaveTextContent('providerId:openai');
  });

  it('exposes the docs and step-by-step guide entry points', () => {
    const props = setup();
    fireEvent.click(screen.getByText('查看配置文档'));
    fireEvent.click(screen.getByText('查看分步引导'));
    expect(props.onOpenDocs).toHaveBeenCalled();
    expect(props.onOpenGuide).toHaveBeenCalledTimes(1);
  });

  it('does not render content when closed', () => {
    setup({ open: false });
    expect(screen.queryByText('登录 / 注册，领取 100 万 Token')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// v1.0.32 / plan 065 Δ29 — the 429 (rate-limited) modal.
//
// Asserted through the RENDERED output rather than by exporting
// GATEWAY_NOTICES: what matters is the sentence the user reads, and a
// rendered assertion fails if the markup stops showing it at all.
// ─────────────────────────────────────────────────────────────────────────
describe('LLMRequiredModal — rate-limited (Δ29)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('says "slow down", never "out of quota"', () => {
    setup({ reason: 'rate-limited' });
    expect(screen.getByText('发得太快啦，歇一下就好')).toBeInTheDocument();
    // These three are all TRUE for other reasons and all FALSE here.
    // A throttle costs the user nothing and breaks nothing.
    expect(screen.queryByText(/额度已用完|算力用完|额度不足/)).toBeNull();
    expect(screen.queryByText(/暂未开放|不在.*范围/)).toBeNull();
    expect(screen.queryByText(/平台侧|暂时不可用/)).toBeNull();
  });

  it('reassures that neither the settings nor the balance is the problem', () => {
    setup({ reason: 'rate-limited' });
    expect(screen.getByText(/你的设置和算力都没有问题/)).toBeInTheDocument();
  });

  it('primary action is "知道了" — there is nothing to configure', () => {
    // The failure mode this guards: reusing another reason's CTA, e.g.
    // 「查看官方可用模型」 or 「立即配置」, which would send the user to
    // fix a configuration that is already correct.
    setup({ reason: 'rate-limited' });
    expect(screen.getByText('知道了')).toBeInTheDocument();
    expect(screen.queryByText('查看官方可用模型')).toBeNull();
  });

  it('closing is wired — the throttle needs no further action', () => {
    const props = setup({ reason: 'rate-limited' });
    fireEvent.click(screen.getByText('知道了'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    // Deliberately NOT onConfigured: nothing was configured.
    expect(props.onConfigured).not.toHaveBeenCalled();
  });

  it('the primary button closes instead of re-opening the login flow', () => {
    // balance-exhausted / model-not-allowed route their primary button to
    // onLogin (buying more quota genuinely needs a purchase). A throttle
    // does not: re-entering the login card would be a dead end, since the
    // user is already logged in and has money.
    const props = setup({ reason: 'rate-limited' });
    fireEvent.click(screen.getByText('知道了'));
    expect(props.onLogin).not.toHaveBeenCalled();
  });

  it('still offers the BYO-key path as an escape hatch', () => {
    // Waiting is the only *fix* for a throttle, but a user who needs to work
    // right now still has one. This is offered as an alternative, never as
    // the primary action (asserted above).
    setup({ reason: 'rate-limited' });
    expect(screen.getByText('改用自己的 API Key')).toBeInTheDocument();
  });
});
