/**
 * `browseQueue` —— **服务端 `canHost` 必须原样透传到 `FeedbackIssue`**（与被测文件同目录）。
 *
 * ⚠️ 为什么要单独钉这一层：渲染判据在 `IssueTable`，但字段如果在**取数映射**里被吞掉
 *   （`false` 变 `undefined` / `null` 变 `false`），界面的三态契约就整段失效 ——
 *   而且**不会报错**，只会悄悄回到旧行为。
 *
 * | 服务端给的 | 透传后 | 界面含义 |
 * |---|---|---|
 * | `false` | `false` | 隐藏托管框，显示「已完成」 |
 * | `true` | `true` | 照旧 |
 * | 缺失 / `null` | `undefined` | **保持现状**（不猜） |
 *
 * @module features/feedback/browseQueue.canHost.test
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));

const accountFetch = vi.fn();
vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  accountBridgeService: { handleAuthFailure: () => {} },
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://limschain.com',
}));

vi.mock('@/services/clientIdentity', () => ({
  getClientId: () => Promise.resolve('cid-1'),
}));

import type { IssueSummary, PublicIssueItem } from '@/services/issues/issueClient';
import { toMineIssue, toReadOnlyIssue } from './browseQueue';

beforeEach(() => {
  invoke.mockReset();
  accountFetch.mockReset();
});

/** 服务端「我的反馈」列表里的一条（`IssueSummary` 形状）。 */
function makeSummary(overrides: Partial<IssueSummary> = {}): IssueSummary {
  return {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'new',
    priority: 2,
    title: '标题',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  } as IssueSummary;
}

describe('⭐⭐ toMineIssue —— canHost 原样透传', () => {
  it('服务端 false ⇒ 客户端仍是 false（**不是** undefined）', () => {
    expect(toMineIssue(makeSummary({ canHost: false })).canHost).toBe(false);
  });

  it('服务端 true ⇒ 客户端仍是 true', () => {
    expect(toMineIssue(makeSummary({ canHost: true })).canHost).toBe(true);
  });

  it('服务端没给 ⇒ undefined（保持现状，客户端不猜）', () => {
    const item = makeSummary();
    expect(item.canHost).toBeUndefined();
    expect(toMineIssue(item).canHost).toBeUndefined();
  });

  it('服务端 null ⇒ undefined（**不得**变成 false）', () => {
    expect(toMineIssue(makeSummary({ canHost: null })).canHost).toBeUndefined();
  });

  it('⭐ 不许在映射里编造：不给 canHost 就**不许**凭 status 推断', () => {
    const issue = toMineIssue(makeSummary({ status: 'done' }));
    expect(issue.canHost).toBeUndefined();
  });
});

describe('⭐ toReadOnlyIssue —— 公开只读不给判据（保持 undefined）', () => {
  it('公开列表没有 canHost ⇒ 客户端不编造', () => {
    const item = {
      publicNo: 'CL-9',
      type: 'bug',
      status: 'done',
      priority: 1,
      title: '标题',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    } as PublicIssueItem;

    expect(toReadOnlyIssue(item).canHost).toBeUndefined();
  });
});
