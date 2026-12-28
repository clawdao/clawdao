/**
 * SwitchHandler unit tests.
 *
 * Tests cover:
 * - Successful employee switch
 * - Employee not found
 * - Missing targetName param
 */

import { describe, it, expect } from 'vitest';
import { SwitchHandler } from '../switch-handler';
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
    capabilities: ['content-writing', 'live-streaming'],
  }),
  createMockEmployee({
    id: 'emp-zhubo',
    name: '主播',
    status: 'ready',
    capabilities: ['live-streaming'],
  }),
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SwitchHandler', () => {
  const handler = new SwitchHandler();

  const baseContext: HandlerContext = {
    text: '切换到大壮',
    employees: mockEmployees,
    ceo: null,
    modelState: { entries: [], activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {}, validationStatus: {} },
    
    
    
  };

  it('should switch to an existing employee by name', async () => {
    // ⭐ v1.0.33 / fix-39 —— 不再借道 `DirectorCore.classify()` 造输入：
    //   那套规则分类器已随「假派工」整族删除（fix-39 plan §1.4）。
    //   handler 的输入应当**显式**给出，而不是靠一个已被删除的生产组件生成。
    const intent: IntentResult = {
      intentType: 'SWITCH_EMPLOYEE',
      confidence: 0.9,
      params: { targetName: '大壮', targetFound: true },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '切换到大壮' });

    expect(result.type).toBe('SWITCH_EMPLOYEE');
    expect(result.reply).toBe('已切换到 大壮');
    expect(result.command).toBeDefined();
    expect(result.command!.employeeId).toBe('emp-dazhuang');
    expect(result.command!.employeeName).toBe('大壮');
    expect(result.llmCalled).toBe(false);
  });

  it('should return not-found message for a non-existing employee', async () => {
    const intent: IntentResult = {
      intentType: 'SWITCH_EMPLOYEE',
      confidence: 0.9,
      params: { targetName: '大柱', targetFound: false },
    };

    const result = await handler.handle(intent, { ...baseContext, text: '切换到大柱' });

    expect(result.type).toBe('SWITCH_EMPLOYEE');
    expect(result.reply).toBe('未找到员工 大柱。');
    expect(result.command).toBeUndefined();
  });

  it('should return guidance when targetName is empty', async () => {
    const intent: IntentResult = {
      intentType: 'SWITCH_EMPLOYEE',
      confidence: 0.9,
      params: {},
    };

    const result = await handler.handle(intent, baseContext);

    expect(result.reply).toBe('请指定要切换的员工。');
    expect(result.command).toBeUndefined();
  });

  it('should match employee by id when name is not provided', async () => {
    const intent: IntentResult = {
      intentType: 'SWITCH_EMPLOYEE',
      confidence: 0.9,
      params: { targetName: 'emp-zhubo' },
    };

    const result = await handler.handle(intent, baseContext);

    expect(result.reply).toBe('已切换到 主播');
    expect(result.command!.employeeId).toBe('emp-zhubo');
  });
});
