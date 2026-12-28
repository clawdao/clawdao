/**
 * Tests for image_gen skill (Sub-Plan C U2)
 *
 * Coverage:
 *   - happy: returns image URL + dimensions from the transport
 *   - happy: passes through width/height/seed/style to the transport
 *   - edge:  empty prompt → error content
 *   - edge:  default unconfigured transport → "GENERATION_FAILED" error
 *   - edge:  transport returns wrong width/height → still parsed
 *   - util:  tool name/label/description sanity
 */
import { describe, it, expect } from 'vitest';
import {
  createImageGenTool,
  unconfiguredImageGenTransport,
  type ImageGenResult,
  type ImageGenTransport,
} from '../image_gen';

describe('createImageGenTool', () => {
  it('has the right name/label/description', () => {
    const tool = createImageGenTool();
    expect(tool.name).toBe('image_gen');
    expect(tool.label).toBe('Image Generation');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('returns image URL + dimensions on happy path', async () => {
    const transport: ImageGenTransport = {
      async generate(): Promise<ImageGenResult> {
        return {
          imageUrl: 'file:///tmp/abc.png',
          width: 1024,
          height: 768,
          backend: 'comfyui',
        };
      },
    };
    const tool = createImageGenTool({ transport });
    const result = (await tool.execute(
      'c1',
      { prompt: 'a cat in space' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { backend: string } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.imageUrl).toBe('file:///tmp/abc.png');
    expect(payload.width).toBe(1024);
    expect(payload.height).toBe(768);
    expect(payload.prompt).toBe('a cat in space');
    expect(result.details.backend).toBe('comfyui');
  });

  it('passes width/height/seed/style through to the transport', async () => {
    let seen: unknown;
    const transport: ImageGenTransport = {
      async generate(_p, opts) {
        seen = opts;
        return { imageUrl: 'x', width: opts.width, height: opts.height, backend: 'sd' };
      },
    };
    const tool = createImageGenTool({ transport });
    await tool.execute(
      'c1',
      { prompt: 'p', width: 512, height: 512, seed: 42, style: 'anime' },
      undefined,
      undefined,
      undefined as never,
    );
    const s = seen as { width: number; height: number; seed: number; style: string };
    expect(s.width).toBe(512);
    expect(s.height).toBe(512);
    expect(s.seed).toBe(42);
    expect(s.style).toBe('anime');
  });

  it('returns error content for empty prompt', async () => {
    const tool = createImageGenTool();
    const result = (await tool.execute(
      'c1',
      { prompt: '   ' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_PROMPT');
  });

  it('returns error content when default transport (unconfigured) is used', async () => {
    const tool = createImageGenTool({ transport: unconfiguredImageGenTransport });
    const result = (await tool.execute(
      'c1',
      { prompt: 'a cat' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('GENERATION_FAILED');
    expect(payload.message).toMatch(/Sub-Plan F/);
  });

  it('clamps out-of-range width/height to [64, 4096]', async () => {
    let seen: unknown;
    const transport: ImageGenTransport = {
      async generate(_p, opts) {
        seen = opts;
        return { imageUrl: '', width: opts.width, height: opts.height, backend: 'x' };
      },
    };
    const tool = createImageGenTool({ transport });
    await tool.execute('c1', { prompt: 'p', width: 99999, height: 1 }, undefined, undefined, undefined as never);
    const s = seen as { width: number; height: number };
    expect(s.width).toBe(4096);
    expect(s.height).toBe(64);
  });
});
