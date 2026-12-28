/**
 * plan 196 P1-5 —— `LLMRequiredModal` 的「去续费」必须直达**购买页**。
 *
 * ── 原来是什么 ────────────────────────────────────────────────────────────
 * 余额为 0 时那张卡的动作用的是 `openUserCenter`（「续费入口在用户中心」）：
 * 用户要先打开用户中心，再点「续期」，而那个按钮此前跳的是**官网首页**
 * —— 首页上没有任何可买的东西。⇒ 两跳之后仍然买不到。
 *
 * ── 现在 ──────────────────────────────────────────────────────────────────
 * 「去续费」直接打开购买页，URL 与用户中心「续期」**同一个实现**
 * （`getDdnHubPurchaseUrl` ⇒ `<admin 基址>/pricing`，默认页签=充值算力）。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../services/imChannel/port', () => ({
  openExternal: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../model-management/ApiProviderConfigForm', () => ({
  ApiProviderConfigForm: () => <div data-testid="provider-form" />,
}));

import { openExternal } from '../../../services/imChannel/port';
import { getDdnHubPurchaseUrl } from '../../../services/ddnHubConfig';
import LLMRequiredModal from '../LLMRequiredModal';

function setup(overrides: Partial<React.ComponentProps<typeof LLMRequiredModal>> = {}) {
  const props = {
    open: true,
    onClose: vi.fn(),
    onLogin: vi.fn(),
    onOpenDocs: vi.fn(),
    onConfigured: vi.fn(),
    onOpenGuide: vi.fn(),
    onOpenUserCenter: vi.fn(),
    loggedIn: true,
    gatewayAvailable: 0,
    gatewayEnabled: true,
    ...overrides,
  };
  render(<LLMRequiredModal {...props} />);
  return props;
}

describe('plan 196 P1-5 · 「去续费」直达购买页', () => {
  beforeEach(() => vi.clearAllMocks());

  it('余额为 0 ⇒ 点「去续费」打开购买页，且**不**再绕用户中心', () => {
    const props = setup();

    fireEvent.click(screen.getByText('去续费'));

    expect(openExternal).toHaveBeenCalledWith(getDdnHubPurchaseUrl());
    expect(getDdnHubPurchaseUrl().endsWith('/pricing')).toBe(true);
    expect(props.onOpenUserCenter, '不该再把人送去用户中心绕一圈').not.toHaveBeenCalled();
  });

  it('余额为 0 时按钮**不**因缺少 onOpenUserCenter 而禁用（购买页不依赖它）', () => {
    setup({ onOpenUserCenter: undefined });
    const btn = screen.getByText('去续费').closest('button');
    expect(btn).not.toBeDisabled();
  });
});
