/**
 * Tests for run_shell skill (Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: returns stdout/stderr/exitCode from the transport
 *   - edge:  missing/empty command → error content
 *   - edge:  non-string cwd → error content
 *   - edge:  transport throws (default unconfigured stub) → error content
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createRunShellTool, type RunShellTransport } from '../run_shell';

function makeTransport(result: { stdout?: string; stderr?: string; exitCode?: number; throws?: Error }): RunShellTransport {
  return {
    async exec() {
      if (result.throws) throw result.throws;
      return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        exitCode: result.exitCode ?? 0,
        durationMs: 5,
      };
    },
  };
}

describe('createRunShellTool', () => {
  it('has the right name/label/description', () => {
    const tool = createRunShellTool();
    expect(tool.name).toBe('run_shell');
    expect(tool.label).toBe('Run Shell');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('returns stdout/stderr/exitCode from the transport', async () => {
    const tool = createRunShellTool({
      transport: makeTransport({ stdout: 'hello\n', stderr: '', exitCode: 0 }),
    });
    const result = (await tool.execute(
      'c1',
      { command: 'echo hello' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.stdout).toBe('hello\n');
    expect(payload.exitCode).toBe(0);
  });

  it('returns error content when command is missing', async () => {
    const tool = createRunShellTool({ transport: makeTransport({}) });
    const result = (await tool.execute(
      'c1',
      { command: '' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_COMMAND');
  });

  it('returns error content when cwd is not a string', async () => {
    const tool = createRunShellTool({ transport: makeTransport({}) });
    const result = (await tool.execute(
      'c1',
      { command: 'ls', cwd: 42 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_CWD');
  });

  it('encodes default-transport errors as content (does not throw)', async () => {
    // No transport injected → default `unconfiguredRunShellTransport` throws.
    const tool = createRunShellTool();
    const result = (await tool.execute(
      'c1',
      { command: 'echo hi' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('EXEC_FAILED');
    expect(payload.message).toMatch(/未启用|未配置/);
  });
});
