/**
 * QueryHandler unit tests.
 *
 * Tests cover:
 * - Status query for existing employee
 * - Employee not found
 * - Missing targetName param
 * - Different employee status labels
 */

import { describe, it, expect } from 'vitest';
import { QueryHandler } from '../query-handler';
import type { IntentResult } from '../../../../orgs/director-core';
import type { HandlerContext } from '../../intent-classifier';
import type { Employee } from '@clawdao/shared-types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockEmployee(overrides: Partial<Employee> & { id: string; name: string }): Employee {
  return {
    role: 'member',
    orgId: 'org-test',
    status: 'idle',
    avatarType: 'none',
    capabilities: [],
    knowledgeBaseIds: [],
    channels: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const mockEmployees: Employee[] = [
  createMockEmployee({
    id: 'emp-dazhuang',
    name: '大壮',
    status: 'idle',
  }),
  createMockEmployee({
    id: 'emp-zhubo',
    name: '主播',
    status: 'ready',
  }),
  createMockEmployee({
    id: 'emp-worker',
    name: '工人',
    status: 'working',
  }),
  createMockEmployee({
    id: 'emp-offline',
    name: '离线员工',
    status: 'offline',
  }),
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('QueryHandler', () => {
  const handler = new QueryHandler();

  const baseContext: HandlerContext = {
    text: '大壮在忙吗',
    employees: mockEmployees,
    ceo: null,
    modelState: { entries: [], activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {}, validationStatus: {} },
    
    
    
  };

  it('should return idle status for an idle employee', async () => {
    // ⭐ v1.0.33 / fix-39 —— 同 switch-handler：不再借道已删除的 `DirectorCore`。
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: { targetName: '大壮' },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '大壮在忙吗' });

    expect(result.type).toBe('QUERY_STATUS');
    expect(result.reply).toBe('大壮 当前状态: 空闲');
    expect(result.llmCalled).toBe(false);
  });

  it('should return ready status for a ready employee', async () => {
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: { targetName: '主播' },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '主播在忙吗' });

    expect(result.reply).toBe('主播 当前状态: 就绪');
  });

  it('should return working status for a working employee', async () => {
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: { targetName: '工人' },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '工人在忙吗' });

    expect(result.reply).toBe('工人 当前状态: 工作中');
  });

  it('should return offline status for an offline employee', async () => {
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: { targetName: '离线员工' },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '离线员工在忙吗' });

    expect(result.reply).toBe('离线员工 当前状态: 离线');
  });

  it('should return not-found message for non-existing employee', async () => {
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: { targetName: '张三' },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '张三在忙吗' });

    expect(result.reply).toBe('未找到员工 张三。');
  });

  it('should return guidance when targetName is empty', async () => {
    const intent: IntentResult = {
      intentType: 'QUERY_STATUS',
      confidence: 0.9,
      params: {},
    };

    const result = await handler.handle(intent, baseContext);

    expect(result.reply).toBe('请指定要查询的员工。');
  });
});
