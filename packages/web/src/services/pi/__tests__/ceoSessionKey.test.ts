/**
 * ceoSessionKey.test.ts — v1.0.30 运行稳定性回归锁。
 *
 * 根因 6（见 docs/solutions/runtime-stability-sse-bus.md）：一度有人
 * 「去掉冗余的 ceo- 前缀」，把 FE id `ceo-<ts>-<n>` 映射成
 * `clawdao:ceo:<ts>-<n>`，于是 sidecar 去读
 * `sessions/ceo/<ts>-<n>.jsonl` —— 磁盘上并不存在（真值是
 * `ceo-<ts>-<n>.jsonl`）。结果 setSessionProject / fetchTokenUsage /
 * fetchSessionContextWindow / hydrateSession 全部 404，WKWebView 刷
 * `network connection was lost`。
 *
 * 本文件把「保留 ceo- 前缀 = 双前缀 key」这条真值钉死，任何想再剥
 * 前缀的改动都会在这里红。
 */
import { describe, expect, it } from 'vitest';
import {
  CEO_SESSION_KEY,
  LEGACY_CEO_SESSION_KEY,
  isCeoSessionId,
  toCeoSessionKey,
} from '../ceoSessionKey';

describe('toCeoSessionKey — 归一化到磁盘真值', () => {
  it('FE id（ceo-<ts>-<n>）→ 双前缀 clawdao:ceo:ceo-<ts>-<n>（保留 ceo-）', () => {
    expect(toCeoSessionKey('ceo-1789821010676-6')).toBe(
      'clawdao:ceo:ceo-1789821010676-6',
    );
  });

  it('裸 <ts>-<n> → 补回 ceo- 前缀（假定调用方丢了前缀）', () => {
    expect(toCeoSessionKey('1788787906157-1')).toBe('clawdao:ceo:ceo-1788787906157-1');
  });

  it('sidecar employeeId 形态 ceo:<ts>-<n> → ceo-<ts>-<n>', () => {
    expect(toCeoSessionKey('ceo:1788787906157-1')).toBe(
      'clawdao:ceo:ceo-1788787906157-1',
    );
  });

  it('已是规范双前缀 → 幂等原样返回', () => {
    const key = 'clawdao:ceo:ceo-1789821010676-6';
    expect(toCeoSessionKey(key)).toBe(key);
    expect(toCeoSessionKey(toCeoSessionKey(key))).toBe(key);
  });

  it('全局 CEO key 两种历史形态都原样返回', () => {
    expect(toCeoSessionKey(CEO_SESSION_KEY)).toBe(CEO_SESSION_KEY);
    expect(toCeoSessionKey(LEGACY_CEO_SESSION_KEY)).toBe(LEGACY_CEO_SESSION_KEY);
  });

  it('空串 → 空串（不造出半截 key）', () => {
    expect(toCeoSessionKey('')).toBe('');
  });

  it('绝不产出单前缀 clawdao:ceo:<ts>-<n>（那会 404）', () => {
    // 反例守卫：把括号里的真值钉死，防止「剥前缀」回归。
    expect(toCeoSessionKey('ceo-1789821010676-6')).not.toBe(
      'clawdao:ceo:1789821010676-6',
    );
  });
});

describe('isCeoSessionId — 共享面板判定', () => {
  it('识别 CEO 的各种形态', () => {
    expect(isCeoSessionId('ceo-1789821010676-6')).toBe(true);
    expect(isCeoSessionId('clawdao:ceo:ceo-1-1')).toBe(true);
    expect(isCeoSessionId('ceo:1-1')).toBe(true);
    expect(isCeoSessionId(CEO_SESSION_KEY)).toBe(true);
    expect(isCeoSessionId(LEGACY_CEO_SESSION_KEY)).toBe(true);
  });

  it('不误判普通员工 / 空值', () => {
    expect(isCeoSessionId('clawdao:employee:alice')).toBe(false);
    // 注意：`clawdao:employee:ceo` 是 CEO 全局 key（CEO_SESSION_KEY），
    // 所以它 **是** CEO —— 这里用真值锁住，别误以为它是普通员工。
    expect(isCeoSessionId('clawdao:employee:ceo')).toBe(true);
    expect(isCeoSessionId('')).toBe(false);
    expect(isCeoSessionId(null)).toBe(false);
    expect(isCeoSessionId(undefined)).toBe(false);
  });
});
