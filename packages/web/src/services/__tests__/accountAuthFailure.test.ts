/**
 * accountAuthFailure —— 凭证失效提示的**唯一出口**（plan 141 · L0-2 / T6）。
 *
 * 钉的是「一次失效只提示一次」这个幂等闸门：一次 401 往往同时命中余额 /
 * 用量 / 模型列表 / 通知 / issue 等多个接口，每个调用点各弹一次 toast
 * ⇒ 用户被同一句话轰炸 N 次；但完全不提示又回到「点了没反应」。
 *
 * @module services/__tests__/accountAuthFailure
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const showAppToastMock = vi.fn();
vi.mock('../toast', () => ({ showAppToast: (...args: unknown[]) => showAppToastMock(...args) }));

import {
  notifyAccountAuthFailure,
  resetAccountAuthFailureNotice,
  isAccountAuthFailureNoticeShown,
} from '../accountAuthFailure';

describe('notifyAccountAuthFailure —— 一次性提示闸门', () => {
  beforeEach(() => {
    showAppToastMock.mockReset();
    resetAccountAuthFailureNotice();
  });

  it('第一次失效 ⇒ 弹 error toast，返回 true', () => {
    expect(notifyAccountAuthFailure()).toBe(true);
    expect(showAppToastMock).toHaveBeenCalledTimes(1);
    expect(showAppToastMock.mock.calls[0][1]).toBe('error');
    expect(showAppToastMock.mock.calls[0][0]).toMatch(/重新登录/);
  });

  it('⭐ 同一轮失效的后续调用 ⇒ 静默（不再弹第二个 toast）', () => {
    expect(notifyAccountAuthFailure()).toBe(true);
    expect(notifyAccountAuthFailure('余额 401')).toBe(false);
    expect(notifyAccountAuthFailure('通知 401')).toBe(false);
    // 破坏：去掉幂等闸门 ⇒ 这里会有 3 次 toast，用户被轰炸。
    expect(showAppToastMock).toHaveBeenCalledTimes(1);
  });

  it('带原因 ⇒ 把原因拼进提示文案', () => {
    notifyAccountAuthFailure('凭证已过期');
    expect(showAppToastMock.mock.calls[0][0]).toContain('凭证已过期');
  });

  it('⭐ 会话重建后 reset ⇒ 下一轮失效还能提示（否则永远静默）', () => {
    notifyAccountAuthFailure();
    expect(isAccountAuthFailureNoticeShown()).toBe(true);

    // accountBridge.persistSession 在重新登录时调它。
    resetAccountAuthFailureNotice();
    expect(isAccountAuthFailureNoticeShown()).toBe(false);
    expect(notifyAccountAuthFailure()).toBe(true);
    expect(showAppToastMock).toHaveBeenCalledTimes(2);
  });
});
