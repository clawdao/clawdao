/**
 * `components/account/__tests__/AccountClientIdRow.test.tsx` —— 账号菜单底部的 CID 行
 * （v1.0.37 / plan 161 §7.6）。
 *
 * ## 钉的是「用户拍板的那几条」
 *
 * ① **只**有「CID + 值 + 复制」⇒ **不许**出现解释性文案
 *    （「灰度白名单按它定向」那种是运营侧概念，对普通用户没意义）。
 * ② 值**等宽字体 + 超长省略**。
 * ③ 复制走**现成的**剪贴板封装（`writeClipboard`）⇒ 复制成功给轻提示。
 * ④ 读不到 CID ⇒ 显示「—」且复制按钮禁用。
 *
 * @module components/account/__tests__/AccountClientIdRow
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
}));

const writeClipboard = vi.fn();
vi.mock('@/features/contextMenu/editOps', () => ({
  writeClipboard: (...args: unknown[]) => writeClipboard(...args),
}));

let clientId: string | null = '11111111-1111-4111-8111-111111111111';
vi.mock('@/services/clientIdentity', () => ({
  getClientId: async () => clientId,
}));

const toasts: Array<{ message: string; kind: string }> = [];
vi.mock('@/services/toast', () => ({
  showAppToast: (message: string, kind: 'info' | 'error' = 'info') => {
    toasts.push({ message, kind });
  },
}));

import { AccountClientIdRow } from '../AccountClientIdRow';

describe('AccountClientIdRow —— 账号菜单底部的 CID 行', () => {
  beforeEach(() => {
    writeClipboard.mockReset();
    toasts.length = 0;
    clientId = '11111111-1111-4111-8111-111111111111';
  });

  it('⭐ 显示 CID 与它的值（等宽字体）', async () => {
    render(<AccountClientIdRow />);
    await waitFor(() => {
      expect(screen.getByText('11111111-1111-4111-8111-111111111111')).toBeTruthy();
    });
    const value = screen.getByText('11111111-1111-4111-8111-111111111111');
    expect(value.className).toContain('font-mono');
    expect(value.className).toContain('truncate');
  });

  it('⭐ ⛔ 不出现解释性文案（只有 CID / 值 / 复制）', async () => {
    render(<AccountClientIdRow />);
    await waitFor(() => expect(screen.getByTestId('account-menu-client-id')).toBeTruthy());
    const row = screen.getByTestId('account-menu-client-id');
    expect(row.textContent).toContain('account.cidLabel');
    expect(row.textContent).not.toContain('灰度');
    expect(row.textContent).not.toContain('白名单');
  });

  it('⭐ 复制 ⇒ 走现成的剪贴板封装 + 给轻提示', async () => {
    writeClipboard.mockResolvedValue(true);
    render(<AccountClientIdRow />);
    await waitFor(() => expect(screen.getByTestId('account-menu-client-id')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('account.cidCopy'));
    await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith(clientId));
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toEqual({ message: 'account.cidCopied', kind: 'info' });
  });

  it('⭐ 复制失败 ⇒ 给错误提示（不静默）', async () => {
    writeClipboard.mockResolvedValue(false);
    render(<AccountClientIdRow />);
    await waitFor(() => expect(screen.getByTestId('account-menu-client-id')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('account.cidCopy'));
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toEqual({ message: 'account.cidCopyFailed', kind: 'error' });
  });

  it('⭐ 读不到 CID ⇒ 显示「—」且复制按钮禁用', async () => {
    clientId = null;
    render(<AccountClientIdRow />);
    await waitFor(() => expect(screen.getByText('—')).toBeTruthy());
    expect((screen.getByLabelText('account.cidCopy') as HTMLButtonElement).disabled).toBe(true);
  });
});
