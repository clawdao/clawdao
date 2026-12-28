/**
 * load-skill.test.ts — v1.0.33 / plan 074 W2
 *
 * 覆盖两块：
 *
 * **A. `load_skill` 工具的行为**（`makeLoadSkillExecute`）
 *   1. 精确 id / 大小写不敏感 / 前缀 匹配
 *   2. 找不到 ⇒ 错误结果 + 候选 id 提示（不是抛异常）
 *   3. 缺参数 ⇒ 错误结果
 *   4. 读不到文件 ⇒ 仍然给得出 description（降级而不是空回）
 *   5. 正文过长 ⇒ 截断并显式说明
 *
 * **B. ⭐ 闭环守卫：FE 恒定层广告的每个技能 id，SDK 侧都能发现**
 *   plan 074 W2 把技能目录改成「id 清单 + `load_skill`」⇒ 如果 FE 的
 *   `SCANNED_SKILLS` 里有某个 id **不被 Pi SDK 的发现器收录**，LLM 就会
 *   「看得见 id、load_skill 取不到」⇒ 这条守卫就是防这个缺口。
 *   实测（2026-10-21）：185 个 FE id 全部命中 SDK 发现集合。
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { loadSkills } from '@earendil-works/pi-coding-agent';
import { makeLoadSkillExecute, LOAD_SKILL_TOOL_NAME } from '../extensions/load-skill';
import { resolveSkillPaths, findRepoSkillDir, isExistingDir } from '../skill-paths';

// ── 测试夹具 ────────────────────────────────────────────────────────────

const tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-load-skill-'));

function writeSkill(
  dirName: string,
  body: string,
  description = 'test skill',
): { name: string; description: string; filePath: string; baseDir: string } {
  const baseDir = join(tmpRoot, dirName);
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(join(baseDir, 'SKILL.md'), body, 'utf-8');
  return {
    name: dirName,
    description,
    filePath: join(baseDir, 'SKILL.md'),
    baseDir,
  };
}

/** 取工具结果的文本内容（AgentToolResult.content[].text）。 */
function textOf(result: unknown): string {
  const r = result as { content: Array<{ text?: string }> };
  return (r.content ?? []).map((c) => c.text ?? '').join('\n');
}

describe('load_skill — 工具契约', () => {
  test('工具名固定为 load_skill', () => {
    expect(LOAD_SKILL_TOOL_NAME).toBe('load_skill');
  });

  test('缺参数 ⇒ isError 结果（不是抛异常）', async () => {
    const exec = makeLoadSkillExecute([]);
    const res = (await exec('c1', {})) as { isError?: boolean; details?: { code?: string } };
    expect(res.isError).toBe(true);
    expect(res.details?.code).toBe('MISSING_ARG');
    expect(textOf(res)).toContain('load_skill');
  });

  test('精确 id 命中 ⇒ 返回说明 + 正文', async () => {
    const s = writeSkill('demo-skill', '# Demo\n正文内容');
    const exec = makeLoadSkillExecute([{ ...s, description: '说明文字' }]);
    const res = (await exec('c1', { skill: 'demo-skill' })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
    const t = textOf(res);
    expect(t).toContain('demo-skill');
    expect(t).toContain('说明文字');
    expect(t).toContain('正文内容');
  });

  test('大小写不敏感也能命中', async () => {
    const s = writeSkill('Demo-Skill', '# Demo\n正文');
    const exec = makeLoadSkillExecute([s]);
    const res = (await exec('c1', { skill: 'demo-skill' })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
  });

  test('前缀也能命中（LLM 常常只记得半截 id）', async () => {
    const s = writeSkill('browser-navigate', '# B\n正文');
    const exec = makeLoadSkillExecute([s]);
    const res = (await exec('c1', { skill: 'browser-nav' })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain('browser-navigate');
  });

  test('找不到 ⇒ isError + 候选 id 提示', async () => {
    const s = writeSkill('alpha', '# A');
    const exec = makeLoadSkillExecute([s]);
    const res = (await exec('c1', { skill: 'zzz-not-exist' })) as {
      isError?: boolean;
      details?: { code?: string };
    };
    expect(res.isError).toBe(true);
    expect(res.details?.code).toBe('NOT_FOUND');
    expect(textOf(res)).toContain('alpha');
  });

  test('文件读不到 ⇒ 仍然给得出 description（降级而不是空回）', async () => {
    const exec = makeLoadSkillExecute([
      {
        name: 'ghost',
        description: '只有说明',
        filePath: join(tmpRoot, 'does-not-exist.md'),
        baseDir: tmpRoot,
      },
    ]);
    const res = (await exec('c1', { skill: 'ghost' })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
    const t = textOf(res);
    expect(t).toContain('只有说明');
    expect(t).toContain('文件读取失败');
  });

  test('正文超长 ⇒ 截断且显式说明', async () => {
    const s = writeSkill('long-skill', 'X'.repeat(5000));
    const exec = makeLoadSkillExecute([s], { maxContentChars: 100 });
    const res = (await exec('c1', { skill: 'long-skill' })) as {
      isError?: boolean;
      details?: { truncated?: boolean };
    };
    expect(res.details?.truncated).toBe(true);
    expect(textOf(res)).toContain('已截断');
  });
});

describe('skill-paths — 路径解析', () => {
  test('只返回真实存在的目录（不给 SDK 喂幽灵路径）', () => {
    const paths = resolveSkillPaths({}, join(tmpRoot, 'nowhere'));
    for (const p of paths) {
      expect(isExistingDir(p)).toBe(true);
    }
  });

  test('CLAWDAO_PI_NATIVE_SKILLS=0 ⇒ 空列表（回退到旧 dispatch 路径）', () => {
    expect(resolveSkillPaths({ CLAWDAO_PI_NATIVE_SKILLS: '0' }, tmpRoot)).toEqual([]);
  });

  test('从 sidecar 的 cwd 向上能找到仓库的源码技能目录', () => {
    // sidecar 的 cwd 在开发态是 `packages/clawdao`（plan 076 S1.1 起）
    const sidecarDir = resolve(import.meta.dir, '..');
    const found = findRepoSkillDir(sidecarDir);
    expect(found).toBeDefined();
    expect(found!.endsWith(join('packages', 'web', 'src', 'skills'))).toBe(true);
  });
});

describe('⭐ 闭环守卫 — FE 技能 id ⊆ SDK 发现集合', () => {
  test('每个 FE 技能 id 都能被 Pi SDK 的发现器收录', () => {
    // FE 侧的真值：构建期扫描 `packages/web/src/skills/` 生成的目录
    // （plan 076 S1.3：前端搬到 packages/web ⇒ 从 packages/clawdao/src/server/__tests__
    //   往上 4 级到 packages/，再进 web/）
    const feCatalogPath = resolve(
      import.meta.dir,
      '../../../../web/src/services/skills/scannedSkills.ts',
    );
    const feSource = readFileSync(feCatalogPath, 'utf-8');
    const feIds = [...feSource.matchAll(/id: '([^']+)'/g)].map((m) => m[1]);
    expect(feIds.length).toBeGreaterThan(100);

    // SDK 侧的真值：Pi 自己的发现器
    const skillsRoot = resolve(import.meta.dir, '../../../../web/src/skills');
    const res = loadSkills({
      cwd: skillsRoot,
      agentDir: join(tmpRoot, 'agent'),
      skillPaths: [skillsRoot],
      includeDefaults: false,
    });
    const sdkNames = new Set(res.skills.map((s) => s.name));

    const missing = feIds.filter((id) => !sdkNames.has(id));
    // ⭐ 这条断言就是「LLM 看得见的 id 一定 load_skill 得到」的闭环保证。
    expect(missing).toEqual([]);
  });
});
