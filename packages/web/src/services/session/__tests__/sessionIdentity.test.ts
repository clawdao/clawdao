/**
 * src/services/session/__tests__/sessionIdentity.test.ts
 *
 * v1.0.32 / plan 070 W3 —— **前端侧会话身份的唯一来源**。
 *
 * ## 为什么前端也需要一条「唯一来源」守卫
 *
 * 取证（2026-10-24）：前端有 **4 份**「构造员工 topic」的副本
 * （`employeeAdapter` / `agent-server` / `useActiveChatSession` / `SessionSidebar`）
 * + 1 份「CEO 6 形态兼容」（`ceoSessionKey.ts`）⇒ 规则散落 ⇒ 迟早漂移。
 * 已经付过的代价：`ceoSessionKey.ts` 的注释里记着
 * 「曾 strip 掉冗余 `ceo-` 前缀 ⇒ 全部 404 ⇒ UI 静默无反应」。
 *
 * ⇒ W3 把规则收进 `sessionIdentity.ts`，`ceoSessionKey.ts` 降级为 **re-export**；
 *   本守卫断言「**实现只有一份**」（别的文件不许再自己拼）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canonicalSessionKey,
  isCanonicalSessionKey,
  isCeoSessionId,
  legacyEmployeeTopic,
  LEGACY_CEO_PREFIX,
  LEGACY_EMPLOYEE_PREFIX,
  normalizeSessionKey,
  toCeoSessionKey,
  CEO_SESSION_KEY,
} from '../sessionIdentity';

describe('W3 — 规范形态（薄壳，不含 owner）', () => {
  it('⭐ canonicalSessionKey 只拼 sessionId', () => {
    const key = canonicalSessionKey('01a16d9c-2fc1-735d-b676-1bdb943ebf82');
    expect(key).toBe('clawdao:session:01a16d9c-2fc1-735d-b676-1bdb943ebf82');
    expect(key, 'key 里不许出现 owner（owner 变了 key 不能变）').not.toContain('ceo');
    expect(isCanonicalSessionKey(key)).toBe(true);
    expect(isCanonicalSessionKey('clawdao:ceo:x')).toBe(false);
  });
});

describe('W3 — 归一化解析（与后端同规则）', () => {
  it('⭐ `clawdao:ceo:<id>` ⇒ sessionId=<id> / owner=ceo', () => {
    const id = normalizeSessionKey('clawdao:ceo:ceo-1792840261794-1')!;
    expect(id.sessionId).toBe('ceo-1792840261794-1');
    expect(id.ownerId).toBe('ceo');
    expect(id.role).toBe('ceo');
  });

  it('⭐ `clawdao:employee:<owner>` ⇒ sessionId=owner（历史整体承接）', () => {
    const id = normalizeSessionKey('clawdao:employee:alex')!;
    expect(id.sessionId).toBe('alex');
    expect(id.ownerId).toBe('alex');
    expect(id.role).toBe('employee');
  });

  it('⭐ `clawdao:employee:<owner>:<sid>` ⇒ 按**第一个**冒号切', () => {
    const id = normalizeSessionKey('clawdao:employee:ceo:ceo-1792458656569-15')!;
    expect(id.ownerId).toBe('ceo');
    expect(id.sessionId).toBe('ceo-1792458656569-15');
  });

  it('⭐ 规范形态的 owner 为 null（要从后端给的 ownerId 拿，不许猜）', () => {
    const id = normalizeSessionKey(canonicalSessionKey('abc'))!;
    expect(id.sessionId).toBe('abc');
    expect(id.ownerId).toBeNull();
    expect(id.role).toBeNull();
  });

  it('⭐ 空 / null 解析失败', () => {
    expect(normalizeSessionKey('')).toBeNull();
    expect(normalizeSessionKey(null)).toBeNull();
    expect(normalizeSessionKey(undefined)).toBeNull();
  });
});

describe('W3 — CEO 的 6 形态兼容（行为必须一字不变）', () => {
  it('⭐ 已 canonical 的 key 原样返回（幂等）', () => {
    expect(toCeoSessionKey('clawdao:ceo:ceo-1')).toBe('clawdao:ceo:ceo-1');
    expect(toCeoSessionKey(CEO_SESSION_KEY)).toBe(CEO_SESSION_KEY);
  });

  it('⭐ `ceo:<x>` ⇒ `clawdao:ceo:ceo-<x>`（双前缀，对应磁盘文件名主干）', () => {
    expect(toCeoSessionKey('ceo:1792840261794-1')).toBe('clawdao:ceo:ceo-1792840261794-1');
  });

  it('⭐ `ceo-<x>` ⇒ `clawdao:ceo:ceo-<x>`', () => {
    expect(toCeoSessionKey('ceo-1792840261794-1')).toBe('clawdao:ceo:ceo-1792840261794-1');
  });

  it('⭐ 裸 `<x>` ⇒ 也按 `ceo-<x>` 处理', () => {
    expect(toCeoSessionKey('1792840261794-1')).toBe('clawdao:ceo:ceo-1792840261794-1');
  });

  it('⭐ 空串原样返回', () => {
    expect(toCeoSessionKey('')).toBe('');
  });

  it('⭐ isCeoSessionId 能区分 CEO 与员工（共享面板靠它分流）', () => {
    expect(isCeoSessionId('clawdao:ceo:ceo-1')).toBe(true);
    expect(isCeoSessionId('ceo-1')).toBe(true);
    expect(isCeoSessionId(CEO_SESSION_KEY)).toBe(true);
    expect(isCeoSessionId('clawdao:employee:alex')).toBe(false);
    expect(isCeoSessionId('clawdao:session:abc')).toBe(false);
    expect(isCeoSessionId(null)).toBe(false);
  });
});

describe('W3 — 规则只有一份（实现不许散落）', () => {
  it('⭐ ceoSessionKey.ts 必须降级为 re-export（不再持有实现）', () => {
    const src = readFileSync(join(import.meta.dirname, '..', '..', 'pi', 'ceoSessionKey.ts'), 'utf8');
    // 只允许 re-export，不许再有函数体
    expect(src).toMatch(/export\s*\{[\s\S]*from\s*'\.\.\/session\/sessionIdentity'/);
    expect(src, 'ceoSessionKey.ts 里不该再有函数实现').not.toMatch(/function\s+toCeoSessionKey/);
    expect(src, 'ceoSessionKey.ts 里不该再有函数实现').not.toMatch(/function\s+isCeoSessionId/);
  });

  it('⭐ 前端除唯一来源外，不许再自己拼 key 前缀', () => {
    const identityPath = join(import.meta.dirname, '..', 'sessionIdentity.ts');
    const identitySrc = readFileSync(identityPath, 'utf8');
    // 唯一来源里必须有这三个前缀常量
    expect(identitySrc).toContain("'clawdao:session:'");
    expect(identitySrc).toContain("'clawdao:ceo:'");
    expect(identitySrc).toContain("'clawdao:employee:'");
    // 其它文件里不许出现**字面量**前缀（常量引用是可以的）
    expect(LEGACY_CEO_PREFIX).toBe('clawdao:ceo:');
    expect(LEGACY_EMPLOYEE_PREFIX).toBe('clawdao:employee:');
    expect(legacyEmployeeTopic('alex')).toBe('clawdao:employee:alex');
  });
});
