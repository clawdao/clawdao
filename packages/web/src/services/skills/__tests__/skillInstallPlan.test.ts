/**
 * skillInstallPlan —— 「安装技能」纯逻辑的守卫。
 *
 * 钉住三条用户真正会踩到的判据：
 *  ① **id 归一化**：磁盘上的技能名（可能是 `My Skill` / `版本发布 Skill` / 全中文）
 *     必须变成 `validate_skill_id` 能接受的 id，且**可复现**（同一个名字 → 同一个 id）。
 *  ② **技能根定位**：zip / 仓库里可能有一层外壳目录、可能有多个技能
 *     ⇒ 选谁必须是一条固定规则（最浅者胜；同深度取字典序最小）。
 *  ③ **路径安全**：`../evil`、绝对路径、Windows 盘符一律不许进落盘清单
 *     （后端还会再校验一次，但前端不能把明显非法的路径送去撞墙）。
 */

import { describe, expect, it } from 'vitest';

import {
  hasMainSkillFile,
  isNoisePath,
  isSafeSkillRelPath,
  isValidSkillId,
  looksLikeTextFile,
  normalizeRelPath,
  normalizeSkillId,
  pickSkillRoot,
  readSkillMeta,
  relativeToRoot,
  sanitizeSkillFiles,
  skillConflictText,
  type SkillSourceFile,
} from '../skillInstallPlan';

describe('normalizeSkillId —— 名字 → 合法技能 id', () => {
  it('已经是合法 id 的原样保留', () => {
    expect(normalizeSkillId('my-skill')).toBe('my-skill');
    expect(normalizeSkillId('skill_2')).toBe('skill_2');
  });

  it('空格 / 大写 / 标点 → 连字符（小写）', () => {
    expect(normalizeSkillId('My Skill')).toBe('my-skill');
    expect(normalizeSkillId('  Web  Search!!  ')).toBe('web-search');
    expect(normalizeSkillId('a/b@c')).toBe('a-b-c');
  });

  it('中英混排：保留 ASCII 部分', () => {
    // ⚠️ 不做拼音转换（仓库没有 pinyin 依赖）⇒ 中文段被折叠掉，
    //   剩下的 ASCII 词保留 —— 弹窗里这个 id 是**可编辑**的。
    expect(normalizeSkillId('版本发布 Skill')).toBe('skill');
    expect(normalizeSkillId('网页抓取 fetcher')).toBe('fetcher');
  });

  it('全是中文 → 稳定的 `seed-hash` 兜底（绝不返回空串）', () => {
    const a = normalizeSkillId('网页抓取');
    const b = normalizeSkillId('网页抓取');
    expect(a).toBe(b); // 可复现 ⇒ 「已存在同名技能」的判定不会时灵时不灵
    expect(a).toMatch(/^skill-[a-z0-9]{2,6}$/);
    // 不同名字给不同兜底
    expect(normalizeSkillId('另一个技能')).not.toBe(a);
  });

  it('以 - / . 开头的一律清掉（后端会拒绝这种 id）', () => {
    expect(normalizeSkillId('--Weird__Name--')).toBe('weird__name');
    expect(normalizeSkillId('...dot')).toBe('dot');
  });

  it('超长名字截断到 64 且不留下尾部连字符', () => {
    const long = `${'a'.repeat(63)}-tail`;
    const id = normalizeSkillId(long);
    expect(id.length).toBeLessThanOrEqual(64);
    expect(id.endsWith('-')).toBe(false);
    expect(isValidSkillId(id)).toBe(true);
  });

  it('空串走兜底而不是返回空 id', () => {
    expect(normalizeSkillId('')).toMatch(/^skill-[a-z0-9]{2,6}$/);
    expect(normalizeSkillId('   ', 'my-dir')).toMatch(/^my-dir-[a-z0-9]{2,6}$/);
  });
});

describe('isValidSkillId —— 镜像 sidecar validate_skill_id', () => {
  it('接受合法 id', () => {
    expect(isValidSkillId('my-skill')).toBe(true);
    expect(isValidSkillId('_private')).toBe(true);
    expect(isValidSkillId('a1')).toBe(true);
    expect(isValidSkillId('a'.repeat(64))).toBe(true);
  });

  it('拒绝非法 id', () => {
    expect(isValidSkillId('')).toBe(false);
    expect(isValidSkillId('MySkill')).toBe(false); // 大写
    expect(isValidSkillId('-leading')).toBe(false);
    expect(isValidSkillId('.dot')).toBe(false);
    expect(isValidSkillId('has space')).toBe(false);
    expect(isValidSkillId('中文')).toBe(false);
    expect(isValidSkillId('a'.repeat(65))).toBe(false);
    expect(isValidSkillId('../escape')).toBe(false);
  });
});

describe('pickSkillRoot —— 技能根定位（zip / 仓库）', () => {
  it('SKILL.md 在根 ⇒ 根就是技能', () => {
    expect(pickSkillRoot(['SKILL.md', 'scripts/run.py'])).toBe('');
  });

  it('只有一层外壳目录 ⇒ 剥掉外壳（GitHub 源码包的常态）', () => {
    expect(
      pickSkillRoot(['my-skill-main/SKILL.md', 'my-skill-main/scripts/run.py']),
    ).toBe('my-skill-main');
  });

  it('多技能包 ⇒ 最浅者胜', () => {
    expect(pickSkillRoot(['skills/a/SKILL.md', 'top/SKILL.md'])).toBe('top');
  });

  it('同深度多个 ⇒ 取字典序最小（可复现）', () => {
    expect(pickSkillRoot(['b/SKILL.md', 'a/SKILL.md'])).toBe('a');
    // 传入顺序不影响结果
    expect(pickSkillRoot(['a/SKILL.md', 'b/SKILL.md'])).toBe('a');
  });

  it('跳过噪音项（__MACOSX / ._ 影子文件 / .git）', () => {
    expect(pickSkillRoot(['__MACOSX/._SKILL.md'])).toBe(null);
    expect(pickSkillRoot(['.git/SKILL.md', 'real/SKILL.md'])).toBe('real');
  });

  it('没有 SKILL.md ⇒ null（调用方报「这不是一个技能」）', () => {
    expect(pickSkillRoot(['README.md', 'src/index.ts'])).toBe(null);
    expect(pickSkillRoot([])).toBe(null);
  });
});

describe('relativeToRoot —— 剥掉技能根前缀', () => {
  it('根为空时原样返回', () => {
    expect(relativeToRoot('SKILL.md', '')).toBe('SKILL.md');
  });

  it('剥掉前缀', () => {
    expect(relativeToRoot('pkg/SKILL.md', 'pkg')).toBe('SKILL.md');
    expect(relativeToRoot('pkg\\scripts\\a.py', 'pkg')).toBe('scripts/a.py');
  });

  it('不在根之下的条目返回 null（多技能包里别人的文件）', () => {
    expect(relativeToRoot('other/SKILL.md', 'pkg')).toBe(null);
  });
});

describe('路径判据', () => {
  it('isNoisePath 认目录与影子文件', () => {
    expect(isNoisePath('.git/config')).toBe(true);
    expect(isNoisePath('node_modules/x/index.js')).toBe(true);
    expect(isNoisePath('__MACOSX/foo')).toBe(true);
    expect(isNoisePath('.DS_Store')).toBe(true);
    expect(isNoisePath('scripts/.DS_Store')).toBe(true);
    expect(isNoisePath('scripts/run.py')).toBe(false);
  });

  it('looksLikeTextFile：技能相关的文本都算', () => {
    expect(looksLikeTextFile('SKILL.md')).toBe(true);
    expect(looksLikeTextFile('scripts/run.py')).toBe(true);
    expect(looksLikeTextFile('assets/logo.png')).toBe(false);
    expect(looksLikeTextFile('Dockerfile')).toBe(true);
  });

  it('isSafeSkillRelPath 拒绝逃逸 / 绝对 / 盘符', () => {
    expect(isSafeSkillRelPath('SKILL.md')).toBe(true);
    expect(isSafeSkillRelPath('scripts/run.py')).toBe(true);
    expect(isSafeSkillRelPath('../evil.txt')).toBe(false);
    expect(isSafeSkillRelPath('/etc/passwd')).toBe(false);
    expect(isSafeSkillRelPath('C:/Windows/x.txt')).toBe(false);
    expect(isSafeSkillRelPath('a//b')).toBe(false);
    expect(isSafeSkillRelPath('')).toBe(false);
    expect(isSafeSkillRelPath('a'.repeat(513))).toBe(false);
  });

  it('normalizeRelPath 统一分隔符', () => {
    expect(normalizeRelPath('\\pkg\\SKILL.md')).toBe('pkg/SKILL.md');
    expect(normalizeRelPath('./a/b.md')).toBe('a/b.md');
  });
});

describe('sanitizeSkillFiles —— 落盘前的清理', () => {
  const files: SkillSourceFile[] = [
    { path: 'scripts/run.py', content: 'print(1)' },
    { path: 'SKILL.md', content: '# 技能' },
    { path: '../evil.txt', content: 'bad' },
    { path: 'SKILL.md', content: '重复的那份' },
  ];

  it('SKILL.md 排最前、去重、非法路径被剔掉', () => {
    const { files: kept, rejected } = sanitizeSkillFiles(files);
    expect(kept[0].path).toBe('SKILL.md');
    expect(kept.map((f) => f.path)).toEqual(['SKILL.md', 'scripts/run.py']);
    expect(kept[0].content).toBe('# 技能'); // 先出现的那份胜出
    expect(rejected).toContain('../evil.txt');
    expect(rejected).toContain('SKILL.md'); // 重复项
  });

  it('hasMainSkillFile：空的 SKILL.md 不算有', () => {
    expect(hasMainSkillFile([{ path: 'SKILL.md', content: '  \n' }])).toBe(false);
    expect(hasMainSkillFile([{ path: 'SKILL.md', content: '# x' }])).toBe(true);
    expect(hasMainSkillFile([{ path: 'a.md', content: '# x' }])).toBe(false);
  });
});

describe('readSkillMeta —— 读 frontmatter（复用 skills/parser）', () => {
  it('读得出 name / description', () => {
    const meta = readSkillMeta('---\nname: my-skill\ndescription: 干一件事\n---\n\n正文\n', 'fb');
    expect(meta).toEqual({ name: 'my-skill', description: '干一件事' });
  });

  it('CRLF 的 SKILL.md 也能读（Windows 上写的十有八九是 CRLF）', () => {
    const meta = readSkillMeta('---\r\nname: crlf-skill\r\ndescription: 带回车\r\n---\r\n\r\n正文\r\n', 'fb');
    expect(meta.name).toBe('crlf-skill');
    expect(meta.description).toBe('带回车');
  });

  it('没有 frontmatter ⇒ 用兜底名、描述为空', () => {
    expect(readSkillMeta('# 只有正文\n', 'dir-name')).toEqual({
      name: 'dir-name',
      description: '',
    });
  });
});

describe('skillConflictText', () => {
  it('文案里带上 id，且不静默覆盖', () => {
    expect(skillConflictText('my-skill')).toContain('my-skill');
    expect(skillConflictText('my-skill')).toContain('覆盖');
  });
});
