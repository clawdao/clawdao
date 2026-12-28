/**
 * Tests for the v1.0.10 round-5 MCP catalog injection in pi.ts.
 *
 * Validates that:
 *   - buildEmployeeSystemPromptWithMcp() appends the MCP tool catalog
 *     when at least one server is enabled.
 *   - buildEmployeeSystemPromptWithMcp() does NOT throw when the catalog
 *     build fails (graceful degradation).
 *   - The plain buildEmployeeSystemPrompt() remains unchanged (sync).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../features/mcp/buildToolCatalog', () => ({
  buildToolCatalog: vi.fn(),
}));

import {
  buildEmployeeSystemPrompt,
  buildEmployeeSystemPromptWithMcp,
} from '../employeeAdapter';
import { buildToolCatalog } from '../../../features/mcp/buildToolCatalog';

const mockBuild = buildToolCatalog as unknown as ReturnType<typeof vi.fn>;

const employee = {
  roleTitle: '数字员工',
  roleGoal: '帮助用户',
  roleBackstory: '经验丰富的助手',
  personality: '友好、专业',
  systemPrompt: '你是一个乐于助人的助手。',
};

describe('buildEmployeeSystemPromptWithMcp (v1.0.10 round 5)', () => {
  beforeEach(() => {
    mockBuild.mockReset();
  });

  it('returns just the base prompt when there are no MCP tools', async () => {
    mockBuild.mockResolvedValueOnce({ prompt: '', tools: [], fetched: 0, failed: [] });
    const out = await buildEmployeeSystemPromptWithMcp(employee);
    expect(out).toBe(buildEmployeeSystemPrompt(employee));
  });

  it('appends the MCP catalog prompt after the base prompt', async () => {
    mockBuild.mockResolvedValueOnce({
      prompt: '## MCP 工具目录\n### minimax-mcp-js — MiniMax MCP JS\n- tts — 语音合成',
      tools: [],
      fetched: 1,
      failed: [],
    });
    const out = await buildEmployeeSystemPromptWithMcp(employee);
    expect(out).toContain('MCP 工具目录');
    expect(out).toContain('minimax-mcp-js');
    expect(out).toContain('tts');
    // Base prompt sections preserved
    expect(out).toContain('数字员工');
  });

  it('degrades gracefully when the catalog build throws', async () => {
    mockBuild.mockRejectedValueOnce(new Error('listTools failed: Plugin not found'));
    const out = await buildEmployeeSystemPromptWithMcp(employee);
    // Falls back to base prompt; no exception
    expect(out).toBe(buildEmployeeSystemPrompt(employee));
  });

  it('preserves the sync base function (no async leakage)', () => {
    // buildEmployeeSystemPrompt must remain synchronous for the
    // existing test suite that mocks it synchronously.
    const out = buildEmployeeSystemPrompt(employee);
    expect(typeof out).toBe('string');
    expect(out).toContain('数字员工');
  });
});
