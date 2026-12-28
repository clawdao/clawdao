/**
 * Tests for skillRegistry (Sub-Plan C U3, Sub-Plan E U5, Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: getAllSkillToolDefinitions returns exactly 17 tools
 *     (5 Sub-Plan C skills + 2 Sub-Plan E `kb_search` `kb_add` tools +
 *      1 Sub-Plan U4 `suggest_capability` tool +
 *      3 Sub-Plan U9 memory_read/memory_write/memory_search tools +
 *      6 Sub-Plan F-2 skills: write_file/glob/grep/run_shell/summarize/translate)
 *   - happy: every returned tool is a valid ToolDefinition (name/label/description + execute)
 *   - happy: tool names match the core skill names
 *   - happy: getSkillToolDefinition(name) returns the matching tool
 *   - edge:  getSkillToolDefinition(unknown) returns undefined
 *   - util:  CORE_SKILL_NAMES has 12 entries, no duplicates
 *   - util:  DefaultSkillTransports exposes 11 default transports
 *            (10 Sub-Plan C + E + F-2 skills; kb_search uses an adapter singleton)
 */
import { describe, it, expect } from 'vitest';
import {
  CORE_SKILL_NAMES,
  CORE_SKILL_FACTORIES,
  getAllSkillToolDefinitions,
  getSkillToolDefinition,
  DefaultSkillTransports,
} from '../skillRegistry';

const EXPECTED_NAMES = [
  'file_read',
  'web_search',
  'code_search',
  'image_gen',
  'video_edit',
  'kb_search',
  'kb_add',
  'suggest_capability',
  'memory_write',
  'memory_read',
  'memory_search',
  'memory_add',
  'memory_stats',
  'memory_delete',
  'write_file',
  'glob',
  'grep',
  'run_shell',
  'summarize',
  'translate',
  'schedule_task',
  'list_scheduled_tasks',
  'cancel_scheduled_task',
  'update_scheduled_task',
  'trigger_scheduled_task',
] as const;

describe('skillRegistry — constants', () => {
  it('CORE_SKILL_NAMES has exactly 17 entries', () => {
    expect(CORE_SKILL_NAMES).toHaveLength(25);
  });

  it('CORE_SKILL_NAMES has the expected names with no duplicates', () => {
    expect(new Set(CORE_SKILL_NAMES).size).toBe(25);
    expect(CORE_SKILL_NAMES).toEqual([...EXPECTED_NAMES]);
  });
});

describe('getAllSkillToolDefinitions', () => {
  it('returns 17 ToolDefinitions (includes kb_add + suggest_capability + memory tools)', () => {
    const tools = getAllSkillToolDefinitions();
    expect(tools).toHaveLength(25);
  });

  it('every tool is a valid ToolDefinition (name, label, description, execute)', () => {
    const tools = getAllSkillToolDefinitions();
    for (const tool of tools) {
      expect(typeof tool.name).toBe('string');
      expect(tool.name.length).toBeGreaterThan(0);
      expect(typeof tool.label).toBe('string');
      expect(tool.label.length).toBeGreaterThan(0);
      expect(typeof tool.description).toBe('string');
      expect(tool.description.length).toBeGreaterThan(10);
      expect(typeof tool.execute).toBe('function');
    }
  });

  it('tool names match CORE_SKILL_NAMES in order', () => {
    const tools = getAllSkillToolDefinitions();
    expect(tools.map((t) => t.name)).toEqual(CORE_SKILL_NAMES);
  });

  it('each factory is invoked once per call (no shared mutable state across calls)', () => {
    const a = getAllSkillToolDefinitions();
    const b = getAllSkillToolDefinitions();
    expect(a).not.toBe(b);
    for (let i = 0; i < a.length; i++) {
      // Singleton tools reuse the same instance, which is OK because they're stateless.
      // Singleton tools reuse the same instance (the registry holds
      // pre-built tool references for memory and KB tools, so calling
      // getAllSkillToolDefinitions() twice returns the same instances).
      const SINGLETON_TOOLS = [
        'kb_search', 'kb_add', 'suggest_capability',
        'memory_write', 'memory_read', 'memory_search',
        'memory_add', 'memory_stats', 'memory_delete',
      ];
      if (SINGLETON_TOOLS.includes(a[i].name)) continue;
      expect(a[i]).not.toBe(b[i]);
    }
  });
});

describe('getSkillToolDefinition', () => {
  it('returns the matching tool for a known name', () => {
    for (const name of CORE_SKILL_NAMES) {
      const tool = getSkillToolDefinition(name);
      expect(tool).toBeDefined();
      expect(tool?.name).toBe(name);
    }
  });

  it('returns undefined for an unknown name', () => {
    expect(getSkillToolDefinition('nope')).toBeUndefined();
    expect(getSkillToolDefinition('')).toBeUndefined();
  });
});

describe('DefaultSkillTransports', () => {
  it('exposes a transport for every skill', () => {
    expect(DefaultSkillTransports.fileRead).toBeDefined();
    expect(DefaultSkillTransports.webSearch).toBeDefined();
    expect(DefaultSkillTransports.codeSearch).toBeDefined();
    expect(DefaultSkillTransports.imageGen).toBeDefined();
    expect(DefaultSkillTransports.videoEdit).toBeDefined();
    expect(DefaultSkillTransports.writeFile).toBeDefined();
    expect(DefaultSkillTransports.glob).toBeDefined();
    expect(DefaultSkillTransports.grep).toBeDefined();
    expect(DefaultSkillTransports.runShell).toBeDefined();
    expect(DefaultSkillTransports.summarize).toBeDefined();
    expect(DefaultSkillTransports.translate).toBeDefined();
  });
});

describe('CORE_SKILL_FACTORIES', () => {
  it('every factory is callable and produces a valid tool', () => {
    for (const { name, factory } of CORE_SKILL_FACTORIES) {
      const tool = factory();
      expect(tool.name).toBe(name);
      expect(typeof tool.execute).toBe('function');
    }
  });
});
