/**
 * fix-52 守卫 G4/G5/G6 —— 派工用哪个模型。
 *
 * 真机（2026-10-31）：员工设置 DeepSeek，实际仍请求 kimi ——
 *   ① 「跟随 CEO」在派工路**什么都不传** ⇒ sidecar 沿用会话历史模型；
 *   ② 库里存条目 id（`api-llm-…`）⇒ `resolvePinnedModel` 必然 miss。
 */
import { describe, expect, test, beforeEach } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDispatchModelPin } from '../extensions/dispatch-model-pin';
import { _resetAliasCacheForTests, resolveProviderRef } from '../model-ref';

describe('G5/G6 —— 派工模型三级解析', () => {
  test('① 目标员工显式配置优先于 CEO', () => {
    const pin = resolveDispatchModelPin({
      target: { modelProvider: 'deepseek', modelName: 'deepseek-flash' },
      ceo: { modelProvider: 'minimax-cn', modelName: 'MiniMax-M3.1-Flash' },
      sourceModel: { provider: 'x', id: 'y' },
    });
    expect(pin).toEqual({ provider: 'deepseek', model: 'deepseek-flash', source: 'employee' });
  });

  test('② 「跟随 CEO」= 用 CEO 当前模型（这是旧实现从没做到的事）', () => {
    const pin = resolveDispatchModelPin({
      target: { modelProvider: null, modelName: null },
      ceo: { modelProvider: 'deepseek', modelName: 'deepseek-flash' },
    });
    expect(pin).toEqual({ provider: 'deepseek', model: 'deepseek-flash', source: 'ceo' });
  });

  test('③ CEO 记录也空 ⇒ 用发起会话的实际模型（转派兜底）', () => {
    const pin = resolveDispatchModelPin({
      target: {},
      ceo: {},
      sourceModel: { provider: 'minimax-cn', id: 'MiniMax-M3' },
    });
    expect(pin).toEqual({ provider: 'minimax-cn', model: 'MiniMax-M3', source: 'source-session' });
  });

  test('④ 全都空 ⇒ null（调用方记可见告警，不猜）', () => {
    expect(resolveDispatchModelPin({ target: {}, ceo: {}, sourceModel: null })).toBeNull();
  });

  test('半吊子配置（只有引擎没模型）不算显式绑定', () => {
    const pin = resolveDispatchModelPin({
      target: { modelProvider: 'deepseek', modelName: null },
      ceo: { modelProvider: 'minimax-cn', modelName: 'm' },
    });
    expect(pin?.source).toBe('ceo');
  });
});

describe('G4 —— 历史条目 id → wire id（别名表，免数据迁移）', () => {
  let home = '';
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'clawdao-alias-'));
    _resetAliasCacheForTests();
  });

  function writeAliases(providers: Record<string, { entryIds: string[]; names: string[] }>) {
    writeFileSync(join(home, 'models.aliases.json'), JSON.stringify({ providers }), 'utf-8');
  }

  test('条目 id ⇒ provider id', () => {
    writeAliases({ deepseek: { entryIds: ['api-llm-deepseek-1792288322775'], names: ['DeepSeek'] } });
    expect(resolveProviderRef('api-llm-deepseek-1792288322775', home)).toBe('deepseek');
  });

  test('显示名（括号/空格差异）⇒ provider id', () => {
    writeAliases({ 'minimax-cn': { entryIds: [], names: ['MiniMax (CN)'] } });
    expect(resolveProviderRef('minimax(cn)', home)).toBe('minimax-cn');
    expect(resolveProviderRef('MiniMax (CN)', home)).toBe('minimax-cn');
  });

  test('认不出 ⇒ 原样返回（交给上层报错，不许猜）', () => {
    writeAliases({ deepseek: { entryIds: [], names: [] } });
    expect(resolveProviderRef('api-llm-unknown-1', home)).toBe('api-llm-unknown-1');
  });
});
