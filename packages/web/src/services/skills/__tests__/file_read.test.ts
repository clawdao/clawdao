/**
 * Tests for file_read skill (Sub-Plan C U2)
 *
 * Coverage targets:
 *   - happy: returns UTF-8 content from a readable file
 *   - happy: returns base64 content when encoding=base64
 *   - edge:  missing/empty path → error content (does not throw)
 *   - edge:  file larger than maxBytes → content is truncated + flagged in details
 *   - edge:  transport.readFile throws → error content (does not throw)
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createFileReadTool, type FileReadTransport } from '../file_read';

function makeTransport(content: string | { throws: Error }): FileReadTransport {
  if (typeof content === 'string') {
    // Encode as base64 (what Tauri would return) so the tool's decoder path is exercised.
    return { readFile: async () => Buffer.from(content, 'utf-8').toString('base64') };
  }
  return { readFile: async () => { throw content.throws; } };
}

describe('createFileReadTool', () => {
  it('has the right name/label/description', () => {
    const tool = createFileReadTool();
    expect(tool.name).toBe('file_read');
    expect(tool.label).toBe('File Read');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('returns UTF-8 content on happy path', async () => {
    const tool = createFileReadTool({ transport: makeTransport('hello world') });
    const result = (await tool.execute(
      'c1',
      { path: '/etc/hosts' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { byteLength: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.content).toBe('hello world');
    expect(payload.encoding).toBe('utf-8');
    expect(payload.path).toBe('/etc/hosts');
    expect(result.details.byteLength).toBe(11);
  });

  it('returns base64 content when encoding=base64', async () => {
    const tool = createFileReadTool({ transport: makeTransport('hi') });
    const result = (await tool.execute(
      'c1',
      { path: '/x.bin', encoding: 'base64' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.encoding).toBe('base64');
    // 'hi' is 0x68 0x69 → 'aGk='
    expect(payload.content).toBe('aGk=');
  });

  it('returns error content (no throw) when path is missing', async () => {
    const tool = createFileReadTool({ transport: makeTransport('') });
    const result = (await tool.execute(
      'c1',
      {},
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { error: boolean } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_PATH');
    expect(payload.tool).toBe('file_read');
    expect(result.details.error).toBe(true);
  });

  it('truncates content when file exceeds maxBytes', async () => {
    const big = 'A'.repeat(2048);
    const tool = createFileReadTool({ transport: makeTransport(big) });
    const result = (await tool.execute(
      'c1',
      { path: '/big.txt', maxBytes: 256 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { truncated?: boolean } };

    expect(result.details.truncated).toBe(true);
    expect(result.content[0].text).toMatch(/已截断/);
  });

  it('encodes transport errors as content (does not throw)', async () => {
    const tool = createFileReadTool({
      transport: makeTransport({ throws: new Error('ENOENT: no such file') }),
    });
    const result = (await tool.execute(
      'c1',
      { path: '/missing' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { error: boolean } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('READ_FAILED');
    expect(payload.message).toMatch(/ENOENT/);
    expect(result.details.error).toBe(true);
  });
});
