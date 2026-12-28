/**
 * Tests for skillMdLoader (Sub-Plan F-2 U2)
 *
 * Coverage:
 *   - happy: parse a SKILL.md with frontmatter → ToolDefinition with
 *     name="skillmd_<id>", description includes the body as instructions
 *   - happy: parseSkillMd returns null on missing frontmatter
 *   - happy: parseSkillMd returns null on missing name/description
 *   - happy: parameters field is parsed as JSON Schema → TypeBox
 *   - happy: loader with stub invoke returns SKILL.md tools
 *   - happy: dedupes duplicate names
 *   - edge:  refresh failures don't wipe the previous list
 *   - util:  loader.listTools() returns [] before any refresh
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSkillMdLoader, parseSkillMd } from '../skillMdLoader';

const VALID_SKILL = `---
name: weather
description: 查询天气
parameters: |
  {
    "type": "object",
    "properties": {
      "city": { "type": "string", "description": "城市名" }
    },
    "required": ["city"]
  }
---
你可以调用天气 API，返回 24h 预报。`;

const NO_FRONTMATTER = `# weather
just a description without frontmatter`;

const PARTIAL_FRONTMATTER = `---
description: 缺 name
---
body`;

const DUPLICATE_A = `---
name: foo
description: 第一个
---
body a`;

const DUPLICATE_B = `---
name: foo
description: 第二个
---
body b`;

describe('parseSkillMd', () => {
  it('parses a SKILL.md with full frontmatter', () => {
    const result = parseSkillMd(VALID_SKILL);
    expect(result).not.toBeNull();
    expect(result?.name).toBe('weather');
    expect(result?.tool.name).toBe('skillmd_weather');
    expect(result?.tool.label).toBe('weather');
    expect(result?.tool.description).toContain('查询天气');
    expect(result?.tool.description).toContain('你可以调用天气 API');
    expect(result?.body).toContain('你可以调用天气 API');
  });

  it('returns null when frontmatter is missing', () => {
    expect(parseSkillMd(NO_FRONTMATTER)).toBeNull();
  });

  it('returns null when name or description is missing', () => {
    expect(parseSkillMd(PARTIAL_FRONTMATTER)).toBeNull();
  });

  it('returns a ToolDefinition with the correct parameters schema', () => {
    const result = parseSkillMd(VALID_SKILL);
    expect(result).not.toBeNull();
    expect(result?.tool.parameters).toBeDefined();
    // TypeBox stores properties under a Symbol-keyed accessor in some
    // module-resolution modes; we probe the schema by checking that
    // `parameters` is a structured object with a non-empty shape.
    const params = result?.tool.parameters as { type?: string; properties?: Record<string, unknown> };
    expect(params?.type).toBe('object');
    expect(params?.properties).toBeDefined();
    expect(Object.keys(params?.properties ?? {}).length).toBeGreaterThan(0);
    expect(Object.keys(params?.properties ?? {})).toContain('city');
  });

  it('falls back to empty-object schema when parameters are missing', () => {
    const result = parseSkillMd(`---
name: simple
description: 无参数
---
body`);
    expect(result).not.toBeNull();
    expect(result?.tool.parameters).toBeDefined();
  });
});

describe('createSkillMdLoader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns an empty list before the first refresh completes', () => {
    const loader = createSkillMdLoader({
      invoke: async () => [VALID_SKILL].map((content) => ({
        id: 'weather',
        path: '/x/weather.md',
        modifiedAt: '',
        size: content.length,
        content,
      })),
      refreshMs: 0, // disable background timer for this test
    });
    expect(loader.listTools()).toEqual([]);
  });

  it('loads tools from a stub invoke', async () => {
    const file = (id: string, content: string) => ({
      id,
      path: `/${id}.md`,
      modifiedAt: '',
      size: content.length,
      content,
    });
    const loader = createSkillMdLoader({
      invoke: async () => [file('weather', VALID_SKILL)],
      refreshMs: 0,
    });
    await loader.refresh();
    const tools = loader.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('skillmd_weather');
  });

  it('dedupes duplicate skill names', async () => {
    const file = (id: string, content: string) => ({
      id,
      path: `/${id}.md`,
      modifiedAt: '',
      size: content.length,
      content,
    });
    const loader = createSkillMdLoader({
      invoke: async () => [
        file('a', DUPLICATE_A),
        file('b', DUPLICATE_B),
      ],
      refreshMs: 0,
    });
    await loader.refresh();
    const tools = loader.listTools();
    // Both files have name: foo — but loader dedupes by tool.name
    // ("skillmd_foo"). Only one survives.
    expect(tools).toHaveLength(1);
  });

  it('keeps the previous list when refresh fails', async () => {
    const file = (id: string, content: string) => ({
      id,
      path: `/${id}.md`,
      modifiedAt: '',
      size: content.length,
      content,
    });
    let shouldFail = false;
    const loader = createSkillMdLoader({
      invoke: async () => {
        if (shouldFail) throw new Error('invoke failed');
        return [file('weather', VALID_SKILL)];
      },
      refreshMs: 0,
    });
    await loader.refresh();
    expect(loader.listTools()).toHaveLength(1);

    shouldFail = true;
    await loader.refresh();
    // Refresh failed — previous list survives.
    expect(loader.listTools()).toHaveLength(1);
  });

  it('stops the background poller on stop()', async () => {
    const file = (id: string, content: string) => ({
      id,
      path: `/${id}.md`,
      modifiedAt: '',
      size: content.length,
      content,
    });
    let invocations = 0;
    const loader = createSkillMdLoader({
      invoke: async () => {
        invocations += 1;
        return [file('weather', VALID_SKILL)];
      },
      refreshMs: 100,
    });
    loader.stop();
    // Advance time — no further invokes should occur after stop().
    await loader.refresh(); // initial refresh still works
    const before = invocations;
    await vi.advanceTimersByTimeAsync(500);
    expect(invocations).toBe(before);
  });
});
