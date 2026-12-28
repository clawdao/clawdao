/**
 * plan 076 W3 —— 用户技能 CRUD 命令（`commands/skills.ts`）的守卫。
 *
 * ⭐ 盯的是**契约对齐**（Rust `commands/skills.rs` 是权威实现）：
 * 1. **CRUD 往返**：装 → 读 → 改 → 删（走注册表 ⇒ 顺带证明命令**已注册**）。
 * 2. ⭐ **id 校验是安全边界**：`../evil` / 大写 / `-x` 一律被拒。
 * 3. ⭐ **附属文件的相对路径**：`../evil` 被拒（且**不会**写到目录外）。
 * 4. ⭐ **两种布局**：`<id>/SKILL.md`（规范）与 `<id>.md`（旧）都读；
 *    同名时**子目录版胜出**。
 * 5. ⭐ **响应字段是 snake_case**（Rust 的 `SkillFile` 没有 `rename_all`）
 *    ⇒ `modified_at`，**不是** `modifiedAt`。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { runCommand } from '../commands/registry';

const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;

/** 技能目录（配置根下的 `skills`）。 */
let skillsDir: string;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'clawdao-skills-'));
  process.env.CLAWDAO_CONFIG_HOME = base;
  skillsDir = join(base, 'skills');
  mkdirSync(skillsDir, { recursive: true });
});

afterEach(() => {
  if (process.env.CLAWDAO_CONFIG_HOME) {
    rmSync(process.env.CLAWDAO_CONFIG_HOME, { recursive: true, force: true });
  }
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

/** 跑一条命令 ⇒ 成功时返回 value，失败时把错误抛出来（方便断言）。 */
async function ok(cmd: string, args: Record<string, unknown>): Promise<any> {
  const res = await runCommand(cmd, args);
  if (res.kind !== 'ok') {
    throw new Error(`${cmd} 失败：${res.kind} ${res.kind === 'error' ? res.message : ''}`);
  }
  return res.value;
}

/** 跑一条命令 ⇒ 期望它失败。 */
async function err(cmd: string, args: Record<string, unknown>): Promise<string> {
  const res = await runCommand(cmd, args);
  if (res.kind !== 'error') throw new Error(`${cmd} 本该失败，却返回了 ${res.kind}`);
  return res.message;
}

describe('用户技能 CRUD —— 注册表往返', () => {
  test('① 装 → 读 → 改 → 删', async () => {
    // 装
    const installed = await ok('install_user_skill', {
      id: 'demo-skill',
      content: '# demo\n\nbody v1',
    });
    expect(installed.id).toBe('demo-skill');
    expect(installed.path).toBe(join(skillsDir, 'demo-skill', 'SKILL.md'));
    expect(existsSync(installed.path)).toBe(true);
    // ⭐ Rust 的 `SkillFile` 没有 rename_all ⇒ 字段是 snake_case
    expect(typeof installed.modified_at).toBe('string');
    expect(installed.modified_at).not.toBe('');
    expect(installed.size).toBeGreaterThan(0);

    // 读
    const read = await ok('read_user_skill', { id: 'demo-skill' });
    expect(read.content).toBe('# demo\n\nbody v1');
    expect(read.path).toBe(installed.path);

    // 改（update 是 install 的别名）
    const updated = await ok('update_user_skill', {
      id: 'demo-skill',
      content: '# demo\n\nbody v2',
    });
    expect(updated.content).toBe('# demo\n\nbody v2');
    expect(readFileSync(join(skillsDir, 'demo-skill', 'SKILL.md'), 'utf-8')).toContain('body v2');

    // 删
    const deleted = await ok('delete_user_skill', { id: 'demo-skill' });
    expect(deleted).toBe(true);
    expect(existsSync(join(skillsDir, 'demo-skill'))).toBe(false);
    // 再删一次 ⇒ 不存在**不是错误**，只是「没删掉东西」
    expect(await ok('delete_user_skill', { id: 'demo-skill' })).toBe(false);
  });

  test('② 读不存在的技能 ⇒ null（不是错误）', async () => {
    expect(await ok('read_user_skill', { id: 'nope' })).toBeNull();
  });

  test('③ ⭐ id 校验是安全边界', async () => {
    expect(await err('install_user_skill', { id: '../evil', content: 'x' })).toMatch(/may only contain/);
    expect(await err('install_user_skill', { id: 'Bad', content: 'x' })).toMatch(/may only contain/);
    expect(await err('install_user_skill', { id: '-lead', content: 'x' })).toMatch(/must not start with/);
    expect(await err('install_user_skill', { id: 'a'.repeat(65), content: 'x' })).toMatch(/length must be/);
    // 空内容也拒
    expect(await err('install_user_skill', { id: 'ok-id', content: '' })).toMatch(/content is empty/);
    // 目录外没有任何东西被创建
    expect(existsSync(join(skillsDir, '..', 'evil'))).toBe(false);
  });
});

describe('用户技能 —— 两种布局与列表', () => {
  test('④ 子目录布局与旧扁平布局都读得到；同名时子目录版胜出', async () => {
    mkdirSync(join(skillsDir, 'sub'), { recursive: true });
    writeFileSync(join(skillsDir, 'sub', 'SKILL.md'), 'sub body');
    writeFileSync(join(skillsDir, 'flat.md'), 'flat body');
    // 同名：一个子目录 + 一个扁平文件
    mkdirSync(join(skillsDir, 'dup'), { recursive: true });
    writeFileSync(join(skillsDir, 'dup', 'SKILL.md'), 'dup subdir body');
    writeFileSync(join(skillsDir, 'dup.md'), 'dup flat body');

    const list = await ok('load_user_skills', {});
    const byId = new Map(list.map((s: { id: string; content: string }) => [s.id, s.content]));
    expect(byId.get('sub')).toBe('sub body');
    expect(byId.get('flat')).toBe('flat body');
    // ⭐ 子目录版胜出（Rust 用 `by_id.insert` 覆盖 ⇒ 与遍历顺序无关）
    expect(byId.get('dup')).toBe('dup subdir body');
    expect(list.filter((s: { id: string }) => s.id === 'dup').length).toBe(1);
    // 稳定顺序：按 id 升序
    expect(list.map((s: { id: string }) => s.id)).toEqual([...list.map((s: { id: string }) => s.id)].sort());
  });

  test('⑤ 目录不存在 ⇒ 空列表（不是错误）', async () => {
    rmSync(skillsDir, { recursive: true, force: true });
    expect(await ok('load_user_skills', {})).toEqual([]);
  });

  test('⑥ ensure_user_skills_dir 建目录并返回绝对路径', async () => {
    const target = join(skillsDir, 'nested');
    const p = await ok('ensure_user_skills_dir', { dir: target });
    expect(p).toBe(target);
    expect(existsSync(target)).toBe(true);
  });
});

describe('多文件技能 —— install_user_skill_files', () => {
  test('⑦ SKILL.md + 附属文件都写进去', async () => {
    const report = await ok('install_user_skill_files', {
      id: 'multi',
      content: '# multi',
      files: [
        { path: 'scripts/fetch.py', content: 'print(1)' },
        { path: 'references/selectors.json', content: '{}' },
      ],
    });
    expect(report.id).toBe('multi');
    expect(report.root).toBe(join(skillsDir, 'multi'));
    expect(report.written).toEqual(['SKILL.md', 'scripts/fetch.py', 'references/selectors.json']);
    expect(report.failed).toEqual([]);
    expect(readFileSync(join(skillsDir, 'multi', 'scripts', 'fetch.py'), 'utf-8')).toBe('print(1)');
  });

  test('⑧ ⭐ 越界的附属路径被拒（且不会写到目录外）', async () => {
    const outside = join(skillsDir, '..', 'escaped.txt');
    const report = await ok('install_user_skill_files', {
      id: 'evil',
      content: '# evil',
      files: [{ path: '../escaped.txt', content: 'pwned' }],
    });
    expect(report.failed.length).toBe(1);
    expect(report.failed[0].path).toBe('../escaped.txt');
    expect(report.failed[0].error).toMatch(/must not contain/);
    // 绝对路径 / 盘符前缀同样被拒
    const report2 = await ok('install_user_skill_files', {
      id: 'evil2',
      content: '# evil2',
      files: [{ path: '/etc/passwd', content: 'x' }],
    });
    expect(report2.failed.length).toBe(1);
    expect(report2.failed[0].error).toMatch(/must be relative/);
    expect(existsSync(outside)).toBe(false);
  });

  test('⑨ files 里再塞一个 SKILL.md ⇒ 记失败（不覆盖 content 写的那份）', async () => {
    const report = await ok('install_user_skill_files', {
      id: 'dupmain',
      content: '# authoritative',
      files: [{ path: 'SKILL.md', content: '# hijack' }],
    });
    expect(report.failed.length).toBe(1);
    expect(report.failed[0].error).toMatch(/supplied via/);
    expect(readFileSync(join(skillsDir, 'dupmain', 'SKILL.md'), 'utf-8')).toBe('# authoritative');
  });

  test('⑪ ⭐⭐ 安装后立刻 load_user_skills 可见（读盘无索引缓存，不需要重启 sidecar）', async () => {
    // 装之前先读一次（坐实「不是首次读盘才看得见」）
    const before = await ok('load_user_skills', {});
    expect(before.map((s: any) => s.id)).not.toContain('zip-skill');

    await ok('install_user_skill_files', {
      id: 'zip-skill',
      content: '---\nname: zip-skill\ndescription: 从 zip 装的技能\n---\n\n# zip',
      files: [{ path: 'scripts/run.sh', content: 'echo hi' }],
    });

    const after = await ok('load_user_skills', {});
    const found = after.find((s: any) => s.id === 'zip-skill');
    expect(found).toBeDefined();
    expect(found.content).toContain('name: zip-skill');
    expect(existsSync(join(skillsDir, 'zip-skill', 'scripts', 'run.sh'))).toBe(true);
  });
});

describe('删除 —— 两种布局都删', () => {
  test('⑩ 扁平文件与子目录都会被删掉', async () => {
    mkdirSync(join(skillsDir, 'both'), { recursive: true });
    writeFileSync(join(skillsDir, 'both', 'SKILL.md'), 'x');
    writeFileSync(join(skillsDir, 'both.md'), 'y');

    const deleted = await ok('delete_user_skill', { id: 'both' });
    expect(deleted).toBe(true);
    expect(existsSync(join(skillsDir, 'both'))).toBe(false);
    expect(existsSync(join(skillsDir, 'both.md'))).toBe(false);
  });
});
