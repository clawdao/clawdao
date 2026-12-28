/**
 * spaceOrganize 服务守卫 —— plan 166 W2-3（L1 规则层的渲染进程出口）。
 *
 * 守三件事：
 * 1. **返回值必须校验**（React #31 的教训）：坏形状抛错，不把 `undefined` 塞进 state；
 * 2. **参数键逐个显式写出**（命令参数契约守卫靠静态调用点对账）；
 * 3. **前端不许自己判成稿** —— `maturity` / `skippedFinal` 原样透传（唯一实现是 sidecar 的
 *    `deriveSpaceMaturity`）。
 *
 * ⭐ §4.26：旧「忽略列表」机制已删除 —— 决定（保留 / 移入垃圾箱）统一记在
 *    `tidyDecisions.ts`（文件状态机唯一持久层），由 tidyDecisions.test.ts 守。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('../../tauri', () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));

import {
  scanOrganizeSuggestions,
  SPACE_ORGANIZE_REASON_LABELS,
  SPACE_ORGANIZE_REASONS,
  type SpaceOrganizeScanResult,
} from '../spaceOrganize';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

function okResult(over: Partial<SpaceOrganizeScanResult> = {}): unknown {
  return {
    rootPath: '/ws/demo',
    indexedFiles: 3,
    candidates: [
      {
        filePath: 'blank.md',
        reasons: ['empty'],
        duplicateOf: null,
        size: 0,
        mtimeMs: 1,
        rating: null,
        maturity: 'draft',
        suggestion: 'trash',
      },
    ],
    ruleCounts: { 'rated-useless': 0, 'temp-artifact': 0, empty: 1, duplicate: 0, 'stale-orphan': 0 },
    skippedFinal: 2,
    skippedUseful: 1,
    truncated: false,
    truncatedBy: null,
    staleDays: 180,
    maxCandidates: 200,
    modelCalls: 0,
    ...over,
  };
}

beforeEach(() => {
  mockInvoke.mockReset();
  localStorage.clear();
});

describe('scanOrganizeSuggestions', () => {
  it('把 sidecar 的结果如实映射出来（成稿数 / 模型调用数不重算、不写死）', async () => {
    mockInvoke.mockResolvedValue(okResult());
    const res = await scanOrganizeSuggestions();
    expect(res.skippedFinal).toBe(2);
    expect(res.skippedUseful).toBe(1);
    expect(res.modelCalls).toBe(0);
    expect(res.staleDays).toBe(180);
    expect(res.maxCandidates).toBe(200);
    expect(res.candidates[0]!.filePath).toBe('blank.md');
    expect(res.candidates[0]!.reasons).toEqual(['empty']);
    expect(res.candidates[0]!.suggestion).toBe('trash');
  });

  it('⭐ 参数键逐个显式传给 sidecar（不传也照传 undefined ⇒ sidecar 走默认值）', async () => {
    mockInvoke.mockResolvedValue(okResult());
    await scanOrganizeSuggestions();
    expect(mockInvoke).toHaveBeenCalledWith('space_organize_scan', {
      staleDays: undefined,
      maxCandidates: undefined,
    });
    // ⭐ 必须**逐个显式写出**：sidecar 的命令参数契约守卫把含展开（`{ ...x }`）的
    //   调用点归为 opaqueSites **跳过**严格对账 ⇒ 写成展开 = 契约没人管。
    //   只用 toHaveBeenCalledWith 断言不出来（`{}` 与 `{a: undefined}` 在 toEqual 语义下相等），
    //   所以这里直接查**键集合**。
    const arg = mockInvoke.mock.calls[0]![1] as Record<string, unknown>;
    expect(Object.keys(arg).sort()).toEqual(['maxCandidates', 'staleDays']);

    mockInvoke.mockClear();
    await scanOrganizeSuggestions({ staleDays: 30, maxCandidates: 10 });
    expect(mockInvoke).toHaveBeenCalledWith('space_organize_scan', {
      staleDays: 30,
      maxCandidates: 10,
    });
  });

  it('坏形状一律抛**可读**错误（不是把 undefined 塞进 state，也不是抛 TypeError）', async () => {
    // ⭐ 每条都钉住**自己的**错误文案 —— 只断言「会抛」的话，去掉校验让
    //   `'nope'.map(...)` 抛 TypeError 也能混过去（变异验证抓到过）。
    const cases: Array<[unknown, RegExp]> = [
      [null, /non-object value/],
      ['x', /non-object value/],
      [{ ...(okResult() as object), candidates: 'nope' }, /invalid candidates field/],
      [{ ...(okResult() as object), candidates: [null] }, /non-object candidate/],
      [{ ...(okResult() as object), candidates: [{ filePath: 'a.md' }] }, /invalid reasons field/],
      [
        { ...(okResult() as object), candidates: [{ filePath: 'a.md', reasons: ['nope'] }] },
        /unknown reason/,
      ],
      [
        { ...(okResult() as object), candidates: [{ filePath: 'a.md', reasons: [], maturity: 'x' }] },
        /invalid maturity/,
      ],
    ];
    for (const [raw, re] of cases) {
      mockInvoke.mockResolvedValue(raw);
      await expect(scanOrganizeSuggestions()).rejects.toThrow(re);
    }
  });

  it('ruleCounts 缺字段 ⇒ 补 0（不让面板显示 NaN）', async () => {
    mockInvoke.mockResolvedValue({ ...(okResult() as object), ruleCounts: undefined });
    const res = await scanOrganizeSuggestions();
    for (const r of SPACE_ORGANIZE_REASONS) expect(res.ruleCounts[r]).toBe(0);
  });

  it('每条规则都有中文说明（面板不许自己拼文案）', () => {
    for (const r of SPACE_ORGANIZE_REASONS) {
      expect(SPACE_ORGANIZE_REASON_LABELS[r]).toBeTruthy();
    }
  });

  it('⭐ 源码守卫：前端不许自己判成稿，也不许绕过唯一出口直接 invoke', () => {
    const src = stripSourceComments(
      readFileSync(resolve(__dirname, '..', 'spaceOrganize.ts'), 'utf-8'),
    );
    expect(src).not.toMatch(/maturity\s*===\s*'final'/);
    expect(src).not.toMatch(/rating\s*===\s*'final'/);
    // 唯一出口就是本模块的 scanOrganizeSuggestions（面板不许自己 invoke）
    expect(src).toContain("'space_organize_scan'");
    // ⭐ §4.26：旧「忽略列表」机制已被 tidyDecisions（文件状态机）取代，不许复活
    expect(src).not.toContain('ignoreOrganizePath');
    expect(src).not.toContain('organizeIgnored');
  });
});
