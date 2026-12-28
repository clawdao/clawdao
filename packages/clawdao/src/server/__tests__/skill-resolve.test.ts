/**
 * skill-resolve.test.ts — resolveSkillFilePaths / buildSelectedSkillsBlock
 *
 * Regression coverage for the "选了但用不上" bug: capability ids selected
 * in the renderer's 能力 dropdown must resolve to real on-disk SKILL.md
 * paths so the per-turn injection can point the LLM at them.
 *
 * Run with `bun test src/__tests__/skill-resolve.test.ts` from the
 * agent-server directory.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { resolveSkillFilePaths, buildSelectedSkillsBlock } from '../pi-runtime';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-resolve-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeSkill(layoutRoot: string, id: string, subdir: boolean): string {
  if (subdir) {
    const dir = join(layoutRoot, id);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'SKILL.md');
    writeFileSync(file, `---\nname: ${id}\n---\nbody`);
    return file;
  }
  mkdirSync(layoutRoot, { recursive: true });
  const file = join(layoutRoot, `${id}.md`);
  writeFileSync(file, `---\nname: ${id}\n---\nbody`);
  return file;
}

describe('resolveSkillFilePaths', () => {
  test('resolves subdirectory layout (<root>/<id>/SKILL.md)', () => {
    const expected = writeSkill(root, 'pptx', true);
    const { resolved, missing } = resolveSkillFilePaths(['pptx'], [root]);
    expect(resolved).toEqual([{ id: 'pptx', path: expected }]);
    expect(missing).toEqual([]);
  });

  test('falls back to legacy flat layout (<root>/<id>.md)', () => {
    const expected = writeSkill(root, 'my-skill', false);
    const { resolved, missing } = resolveSkillFilePaths(['my-skill'], [root]);
    expect(resolved).toEqual([{ id: 'my-skill', path: expected }]);
    expect(missing).toEqual([]);
  });

  test('prefers subdirectory layout when both exist', () => {
    const subdirFile = writeSkill(root, 'dup', true);
    writeSkill(root, 'dup', false);
    const { resolved } = resolveSkillFilePaths(['dup'], [root]);
    expect(resolved[0].path).toBe(subdirFile);
  });

  test('searches roots in order and reports misses', () => {
    const rootA = join(root, 'a');
    const rootB = join(root, 'b');
    const expected = writeSkill(rootB, 'x', true);
    const { resolved, missing } = resolveSkillFilePaths(['x', 'nope'], [rootA, rootB]);
    expect(resolved).toEqual([{ id: 'x', path: expected }]);
    expect(missing).toEqual(['nope']);
  });

  test('includes the project-local <cwd>/.clawdao/skills root', () => {
    const cwd = join(root, 'proj');
    const projSkills = join(cwd, '.clawdao', 'skills');
    const expected = writeSkill(projSkills, 'local-skill', true);
    const { resolved } = resolveSkillFilePaths(['local-skill'], [join(root, 'empty')], cwd);
    expect(resolved).toEqual([{ id: 'local-skill', path: expected }]);
  });

  test('strips mcp: / mcp@ prefixes before resolving', () => {
    const expected = writeSkill(root, 'server', true);
    const { resolved } = resolveSkillFilePaths(['mcp:server'], [root]);
    expect(resolved).toEqual([{ id: 'server', path: expected }]);
  });
});

describe('buildSelectedSkillsBlock', () => {
  test('empty input → empty string (no block appended)', () => {
    expect(buildSelectedSkillsBlock([])).toBe('');
  });

  test('lists every resolved id with its absolute path', () => {
    const block = buildSelectedSkillsBlock([
      { id: 'pptx', path: resolve('/skills/pptx/SKILL.md') },
      { id: 'xlsx', path: resolve('/skills/xlsx/SKILL.md') },
    ]);
    expect(block).toContain('[本轮指定能力]');
    expect(block).toContain('- pptx:');
    expect(block).toContain('- xlsx:');
    expect(block).toContain('SKILL.md');
  });
});

/**
 * ── 多文件技能（市场导入的技能就是这种形状）────────────────────────────
 *
 * 市场落地时写的是 `<id>/SKILL.md` + `scripts/` + `references/`（Rust 侧
 * `install_user_skill_files`）。这套测试守的是**下游能不能接得住**：
 *
 *   1. `resolveSkillFilePaths` 仍能解析出 SKILL.md —— 附加文件**不应**
 *      影响发现（Pi 只按 `<root>/<id>/SKILL.md` 判定）
 *   2. 注入块给的是**绝对路径 + 让模型去 read**，
 *      所以 SKILL.md 正文里的相对引用（`scripts/fetch.py`）
 *      能在**同一个目录**下被解析到 —— 这正是多文件布局成立的前提。
 *
 * ⚠️ 如果将来有人把注入块改成「直接塞 SKILL.md 正文」，
 *   这个前提就不成立了（模型看不到那些文件的存在），本测试会提示复核。
 */
describe('多文件技能（市场导入形态）', () => {
  function writeMultiFileSkill(layoutRoot: string, id: string): string {
    const dir = join(layoutRoot, id);
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    mkdirSync(join(dir, 'references'), { recursive: true });
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${id}\n---\n\n运行 scripts/run.py，配置见 references/config.json。`,
    );
    writeFileSync(join(dir, 'scripts', 'run.py'), 'print(1)');
    writeFileSync(join(dir, 'references', 'config.json'), '{}');
    return join(dir, 'SKILL.md');
  }

  test('附加文件不影响 SKILL.md 的解析', () => {
    const expected = writeMultiFileSkill(root, 'web-fetch');
    const { resolved, missing } = resolveSkillFilePaths(['web-fetch'], [root]);
    expect(resolved).toEqual([{ id: 'web-fetch', path: expected }]);
    expect(missing).toEqual([]);
  });

  test('SKILL.md 与附加文件同目录 —— 相对引用成立', () => {
    const skillMd = writeMultiFileSkill(root, 'web-fetch');
    const dir = dirname(skillMd);
    expect(existsSync(join(dir, 'scripts', 'run.py'))).toBe(true);
    expect(existsSync(join(dir, 'references', 'config.json'))).toBe(true);
    // SKILL.md 正文里的相对引用确实指向存在的文件
    const body = readFileSync(skillMd, 'utf8');
    expect(body).toContain('scripts/run.py');
    expect(body).toContain('references/config.json');
  });

  test('注入块给绝对路径并要求模型去 read —— 不塞正文', () => {
    const skillMd = writeMultiFileSkill(root, 'web-fetch');
    const block = buildSelectedSkillsBlock([{ id: 'web-fetch', path: skillMd }]);
    expect(block).toContain(skillMd);
    expect(block).toContain('read');
    // 若改成直接塞正文，下游对 references/scripts 的引用就失去落点
    expect(block).not.toContain('print(1)');
  });
});
