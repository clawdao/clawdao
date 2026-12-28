/**
 * services/bus/__tests__/memorySearchBridge.test.ts — 2026-11-30 记忆/梦境审计修复
 *
 * 钉住桌面端对 `memory-search-request` 的应答契约：
 *   1. 缺 query ⇒ 回填 ok:false（sidecar 如实告诉 LLM）
 *   2. 正常路径 ⇒ FTS 命中 + 梦境候选一起回填进 `data`（JSON 字符串，
 *      因为回填路由白名单只收 string 字段）
 *   3. type/scope 过滤生效
 *   4. 存储抛错 ⇒ ok:false 带原因（不外抛）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchWithAuth = vi.hoisted(() => vi.fn(async () => ({ ok: true, status: 200 })));
const ftsSearch = vi.hoisted(() => vi.fn(async () => []));
const searchDreamCandidates = vi.hoisted(() => vi.fn(async () => []));

vi.mock('../../http/gatewayService', () => ({ fetchWithAuth }));
vi.mock('../../memory/storage', () => ({
  memoryStorage: { ftsSearch },
}));
vi.mock('../../memory/retrieval', () => ({ searchDreamCandidates }));

import { handleMemorySearchRequest } from '../memorySearchBridge';

const MEM = {
  id: 'mem-1',
  type: 'fact',
  scope: 'global',
  content: 'OpenScreen 竖屏录屏配置配方',
  confidence: 0.9,
  importanceScore: 0.6,
  createdAt: '2026-11-30T00:00:00Z',
};

beforeEach(() => {
  fetchWithAuth.mockClear();
  ftsSearch.mockClear().mockResolvedValue([MEM]);
  searchDreamCandidates.mockClear().mockResolvedValue([
    { candidate: { text: '梦境候选行', durability: 'likely_durable', memoryId: null }, matchedTokens: 2, diaryDate: '2026-11-30' },
  ]);
});

/** 取最后一次回填给 sidecar 的 result。 */
function lastSubmitted(): any {
  const calls = fetchWithAuth.mock.calls;
  const body = calls[calls.length - 1]?.[1]?.body;
  return body ? JSON.parse(body).result : undefined;
}

describe('memorySearchBridge', () => {
  it('缺 callId ⇒ 静默不回填', async () => {
    await handleMemorySearchRequest({ callId: '', query: 'x' });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it('缺 query ⇒ 回填 ok:false', async () => {
    await handleMemorySearchRequest({ callId: 'c1', query: '  ' });
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('query');
  });

  it('正常路径：FTS + 梦境候选一起进 data（JSON 字符串）', async () => {
    await handleMemorySearchRequest({ callId: 'c2', query: 'OpenScreen 配方', limit: 5 });
    expect(ftsSearch).toHaveBeenCalledWith('OpenScreen 配方', 20);
    expect(searchDreamCandidates).toHaveBeenCalledWith('OpenScreen 配方', 5);
    const res = lastSubmitted();
    expect(res.ok).toBe(true);
    expect(typeof res.data).toBe('string');
    const parsed = JSON.parse(res.data);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].content).toContain('OpenScreen');
    expect(parsed.dreams).toHaveLength(1);
    expect(parsed.dreams[0].durability).toBe('likely_durable');
  });

  it('type/scope 过滤生效', async () => {
    ftsSearch.mockResolvedValue([
      MEM,
      { ...MEM, id: 'mem-2', type: 'preference', scope: 'agent' },
    ]);
    await handleMemorySearchRequest({ callId: 'c3', query: 'x', type: 'preference', scope: 'agent' });
    const parsed = JSON.parse(lastSubmitted().data);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].id).toBe('mem-2');
  });

  it('存储抛错 ⇒ ok:false 带原因，不外抛', async () => {
    ftsSearch.mockRejectedValue(new Error('db locked'));
    await expect(
      handleMemorySearchRequest({ callId: 'c4', query: 'x' }),
    ).resolves.toBeUndefined();
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('db locked');
  });

  it('梦境候选失败 ⇒ 静默降级（主检索照常回填）', async () => {
    searchDreamCandidates.mockRejectedValue(new Error('diary read failed'));
    await handleMemorySearchRequest({ callId: 'c5', query: 'x' });
    const res = lastSubmitted();
    expect(res.ok).toBe(true);
    const parsed = JSON.parse(res.data);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.dreams).toEqual([]);
  });
});
