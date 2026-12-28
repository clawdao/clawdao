/**
 * IntentClassifier integration tests.
 *
 * `classifyIntent()` always routes through LLM_FALLBACK — the rule-based
 * SWITCH_EMPLOYEE / QUERY_STATUS / DECOMPOSE_TASK dispatchers were
 * deprecated (see intent-classifier.ts comment). The LLM is expected to
 * emit `<<tasks>>` / `<<scheduled>>` / `<<switch>>` tags inside its
 * reply; those get parsed downstream by ceo-chat-service and re-attached
 * as the result's `tasks` / `scheduledTasks` / `command` fields.
 *
 * We mock LlmHandler to avoid real LLM API calls.
 */

import { describe, it, expect, vi } from 'vitest';
import type { Employee } from '@clawdao/shared-types';
import type { HandlerContext } from './intent-classifier';

// ---------------------------------------------------------------------------
// Mocks — mock LlmHandler so LLM_FALLBACK routing can be tested without API
// ---------------------------------------------------------------------------

const mockLlmHandle = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    type: 'LLM_FALLBACK',
    params: {},
    confidence: 0,
    reply: 'Mocked LLM reply',
    llmCalled: true,
  }),
);

vi.mock('./handlers/llm-handler', () => ({
  // Production calls `new LlmHandler()` — the mock implementation must be a
  // regular `function` (constructable), not an arrow, otherwise `new` throws
  // "() => … is not a constructor" under vitest ≥ 2 (tinyspy Reflect.construct).
  // Returning an object from a constructable function makes `new` yield it.
  LlmHandler: vi.fn().mockImplementation(function () {
    return { handle: mockLlmHandle };
  }),
}));

// ---------------------------------------------------------------------------
// Subject under test
// ---------------------------------------------------------------------------

import { classifyIntent } from './intent-classifier';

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
    capabilities: ['content-writing', 'live-streaming', 'strategic-planning'],
  }),
  createMockEmployee({
    id: 'emp-zhubo',
    name: '主播',
    status: 'ready',
    capabilities: ['live-streaming'],
  }),
];

function makeContext(text: string, employees: Employee[] = mockEmployees): HandlerContext {
  return {
    text,
    employees,
    ceo: null,
    modelState: { entries: [], activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {}, validationStatus: {} },
    
    
    
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('classifyIntent — integration', () => {
  describe('empty employees guard', () => {
    it('should return LLM_FALLBACK with prompt when employees list is empty', async () => {
      const result = await classifyIntent('切换到大壮', makeContext('切换到大壮', []));

      expect(result.type).toBe('LLM_FALLBACK');
      expect(result.reply).toContain('没有可用的团队成员');
      expect(result.llmCalled).toBe(false);
    });
  });

  describe('LLM_FALLBACK routing (everything else)', () => {
    // Per intent-classifier.ts: "废弃规则匹配，所有请求都走 LLM 调度".
    // SWITCH_EMPLOYEE / QUERY_STATUS / DECOMPOSE_TASK were rule-based
    // dispatchers that have been removed; the LLM is now expected to
    // decide intent and emit `<<switch>>` / `<<tasks>>` tags inside
    // its reply, which get parsed downstream into `command` / `tasks`
    // on the result.

    beforeEach(() => {
      mockLlmHandle.mockClear();
      mockLlmHandle.mockResolvedValue({
        type: 'LLM_FALLBACK',
        params: {},
        confidence: 0,
        reply: 'Mocked LLM reply',
        llmCalled: true,
      });
    });

    it('should route "切换到大壮" through LlmHandler', async () => {
      const result = await classifyIntent('切换到大壮', makeContext('切换到大壮'));

      expect(result.type).toBe('LLM_FALLBACK');
      expect(result.reply).toBe('Mocked LLM reply');
      expect(result.llmCalled).toBe(true);
      expect(mockLlmHandle).toHaveBeenCalledOnce();
    });

    it('should route "主播在忙吗" through LlmHandler', async () => {
      const result = await classifyIntent('主播在忙吗', makeContext('主播在忙吗'));

      expect(result.type).toBe('LLM_FALLBACK');
      expect(result.reply).toBe('Mocked LLM reply');
      expect(mockLlmHandle).toHaveBeenCalledOnce();
    });

    it('should route "写个直播方案" through LlmHandler', async () => {
      const result = await classifyIntent('写个直播方案', makeContext('写个直播方案'));

      expect(result.type).toBe('LLM_FALLBACK');
      expect(result.reply).toBe('Mocked LLM reply');
      expect(mockLlmHandle).toHaveBeenCalledOnce();
    });

    it('should route "帮我分析市场趋势" through LlmHandler', async () => {
      const result = await classifyIntent('帮我分析市场趋势', makeContext('帮我分析市场趋势'));

      expect(result.type).toBe('LLM_FALLBACK');
      expect(result.reply).toBe('Mocked LLM reply');
      expect(result.llmCalled).toBe(true);
      expect(mockLlmHandle).toHaveBeenCalledOnce();
    });
  });
});
