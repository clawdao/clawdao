/**
 * Tests for write_file skill (Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: writes content via the injected transport
 *   - happy: reports bytesWritten matching the encoded byte length
 *   - edge:  missing/empty path → error content (no throw)
 *   - edge:  missing/non-string content → error content (no throw)
 *   - edge:  transport throws → error content (no throw)
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createWriteFileTool, type WriteFileTransport } from '../write_file';

function makeTransport(opts: { bytes: number; throws?: Error } = { bytes: 0 }): WriteFileTransport {
  return {
    async writeFile(_path, _content) {
      if (opts.throws) throw opts.throws;
      return opts.bytes;
    },
  };
}

describe('createWriteFileTool', () => {
  it('has the right name/label/description', () => {
    const tool = createWriteFileTool();
    expect(tool.name).toBe('write_file');
    expect(tool.label).toBe('Write File');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('writes content via the transport and reports bytes', async () => {
    const tool = createWriteFileTool({ transport: makeTransport({ bytes: 11 }) });
    const result = (await tool.execute(
      'c1',
      { path: '/tmp/x.txt', content: 'hello world' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { bytesWritten: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.path).toBe('/tmp/x.txt');
    expect(payload.bytesWritten).toBe(11);
    expect(result.details.bytesWritten).toBe(11);
  });

  it('returns error content (no throw) when path is missing', async () => {
    const tool = createWriteFileTool({ transport: makeTransport({ bytes: 0 }) });
    const result = (await tool.execute(
      'c1',
      { content: 'hi' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { error: boolean } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_PATH');
    expect(result.details.error).toBe(true);
  });

  it('returns error content when content is not a string', async () => {
    const tool = createWriteFileTool({ transport: makeTransport({ bytes: 0 }) });
    const result = (await tool.execute(
      'c1',
      { path: '/x', content: 42 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_CONTENT');
  });

  it('encodes transport errors as content (does not throw)', async () => {
    const tool = createWriteFileTool({
      transport: makeTransport({ bytes: 0, throws: new Error('EACCES: permission denied') }),
    });
    const result = (await tool.execute(
      'c1',
      { path: '/x', content: 'hi' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('WRITE_FAILED');
    expect(payload.message).toMatch(/EACCES/);
  });
});
