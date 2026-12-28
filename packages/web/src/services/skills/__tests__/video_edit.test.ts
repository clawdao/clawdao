/**
 * Tests for video_edit skill (Sub-Plan C U2)
 *
 * Coverage:
 *   - happy: trim with valid start/end returns output path
 *   - happy: concat with multiple sources passes sources through
 *   - happy: thumbnail passes `at` to transport
 *   - edge:  invalid operation → error content
 *   - edge:  trim without end > start → error content
 *   - edge:  concat with <2 sources → error content
 *   - edge:  default unconfigured transport → "EDIT_FAILED" error
 *   - util:  tool name/label/description sanity
 */
import { describe, it, expect } from 'vitest';
import {
  createVideoEditTool,
  unconfiguredVideoEditTransport,
  type VideoEditResult,
  type VideoEditTransport,
} from '../video_edit';

describe('createVideoEditTool', () => {
  it('has the right name/label/description', () => {
    const tool = createVideoEditTool();
    expect(tool.name).toBe('video_edit');
    expect(tool.label).toBe('Video Edit');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('trims successfully with valid start/end', async () => {
    const transport: VideoEditTransport = {
      async edit(op, params): Promise<VideoEditResult> {
        return { outputPath: String(params.output), duration: 5, format: 'mp4', ...({ op } as object) };
      },
    };
    const tool = createVideoEditTool({ transport });
    const result = (await tool.execute(
      'c1',
      { operation: 'trim', input: '/a.mp4', output: '/b.mp4', start: 0, end: 5 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.outputPath).toBe('/b.mp4');
    expect(payload.operation).toBe('trim');
  });

  it('passes sources through for concat', async () => {
    let seen: unknown;
    const transport: VideoEditTransport = {
      async edit(op, params) {
        seen = { op, params };
        return { outputPath: '/c.mp4', format: 'mp4' };
      },
    };
    const tool = createVideoEditTool({ transport });
    await tool.execute(
      'c1',
      { operation: 'concat', sources: ['/a.mp4', '/b.mp4'], output: '/c.mp4' },
      undefined,
      undefined,
      undefined as never,
    );
    const s = seen as { op: string; params: { sources: string[] } };
    expect(s.op).toBe('concat');
    expect(s.params.sources).toEqual(['/a.mp4', '/b.mp4']);
  });

  it('passes `at` for thumbnail', async () => {
    let seen: unknown;
    const transport: VideoEditTransport = {
      async edit(op, params) {
        seen = { op, params };
        return { outputPath: '/thumb.png', format: 'png' };
      },
    };
    const tool = createVideoEditTool({ transport });
    await tool.execute(
      'c1',
      { operation: 'thumbnail', input: '/a.mp4', output: '/thumb.png', at: 12.5 },
      undefined,
      undefined,
      undefined as never,
    );
    const s = seen as { params: { at: number } };
    expect(s.params.at).toBe(12.5);
  });

  it('returns error content for invalid operation', async () => {
    const tool = createVideoEditTool();
    const result = (await tool.execute(
      'c1',
      { operation: 'glitch', input: '/a.mp4', output: '/b.mp4' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_OPERATION');
  });

  it('returns error content when end <= start for trim', async () => {
    const tool = createVideoEditTool();
    const result = (await tool.execute(
      'c1',
      { operation: 'trim', input: '/a.mp4', output: '/b.mp4', start: 5, end: 5 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_TIMING');
  });

  it('returns error content when concat has <2 sources', async () => {
    const tool = createVideoEditTool();
    const result = (await tool.execute(
      'c1',
      { operation: 'concat', sources: ['/only.mp4'], output: '/c.mp4' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_SOURCES');
  });

  it('returns error content when default transport (unconfigured) is used', async () => {
    const tool = createVideoEditTool({ transport: unconfiguredVideoEditTransport });
    const result = (await tool.execute(
      'c1',
      { operation: 'trim', input: '/a.mp4', output: '/b.mp4', start: 0, end: 1 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('EDIT_FAILED');
    expect(payload.message).toMatch(/Sub-Plan F/);
  });
});
