/**
 * 技能落地与 D-7 权限闸门单测（v1.0.32 / plan 069）
 *
 * 守两件事：
 * 1. **id 契约** —— Rust 侧 `validate_skill_id` 只收 `[a-z0-9_-]` ≤64，
 *    而市场资产名是中文。这条不一致一旦漏掉，用户看到的是一句 Rust 报错。
 * 2. **目录逃逸** —— 技能文件要写到磁盘上，`../../.ssh/authorized_keys`
 *    这种 path 就是任意写文件。
 */

import { describe, it, expect } from 'vitest';
import {
  slugifySkillId,
  validateSkillId,
  parseSkillSnapshot,
  buildSkillMarkdown,
  buildSkillFiles,
} from '../skillImport';

const snap = (payload: unknown) => ({
  snapshotVersion: '1.0' as const,
  assetType: 'skill' as const,
  name: '网页抓取与正文提取',
  payload,
});

const good = {
  name: '网页抓取与正文提取',
  description: '抓网页并提取正文',
  trigger: '当需要获取网页内容时',
  permissions: ['network', 'exec'],
  files: [
    { path: 'SKILL.md', content: '---\nname: web-fetch\ndescription: x\n---\n\n正文' },
    { path: 'scripts/fetch.py', content: 'print(1)' },
  ],
};

describe('slugifySkillId', () => {
  it('中文名 → 退化占位（不能返回空串）', () => {
    const id = slugifySkillId('网页抓取与正文提取', 'web-fetch');
    expect(id).toBeTruthy();
    expect(validateSkillId(id)).toEqual([]);
    expect(id.startsWith('web-fetch-')).toBe(true);
  });

  it('已有合法 id 原样保留', () => {
    expect(slugifySkillId('web-fetch')).toBe('web-fetch');
    expect(slugifySkillId('skill_42')).toBe('skill_42');
  });

  it('大小写/空格/特殊字符被规整', () => {
    expect(slugifySkillId('Web Fetch v2')).toBe('web-fetch-v2');
    expect(slugifySkillId('a//b__c')).toBe('a-b__c');
  });

  it('不以 - 或 . 开头（Rust 的硬规则）', () => {
    expect(slugifySkillId('-lead')).toBe('lead');
    expect(slugifySkillId('.hidden')).toBe('hidden');
  });

  it('超长截到 64', () => {
    expect(slugifySkillId('a'.repeat(200)).length).toBe(64);
  });
});

describe('parseSkillSnapshot', () => {
  it('合法资产解析成功', () => {
    const r = parseSkillSnapshot(snap(good));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.asset.permissions).toEqual(['network', 'exec']);
      expect(r.asset.files).toHaveLength(2);
    }
  });

  it('类型不符直接拒', () => {
    const r = parseSkillSnapshot({ ...snap(good), assetType: 'prompt' as any });
    expect(r.ok).toBe(false);
  });

  it('缺 SKILL.md 被拒 —— Pi SDK 扫的就是它', () => {
    const r = parseSkillSnapshot(
      snap({ ...good, files: [{ path: 'scripts/a.py', content: 'x' }] }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('SKILL.md');
  });

  it('⚠️ 目录逃逸的 path 被拒（任意写文件）', () => {
    const r = parseSkillSnapshot(
      snap({
        ...good,
        files: [
          { path: 'SKILL.md', content: 'x' },
          { path: '../../.ssh/authorized_keys', content: 'evil' },
        ],
      }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('目录逃逸');
  });

  it('绝对路径被拒', () => {
    const r = parseSkillSnapshot(
      snap({ ...good, files: [{ path: '/etc/passwd', content: 'x' }] }),
    );
    expect(r.ok).toBe(false);
  });

  it('Windows 反斜杠逃逸同样被拒', () => {
    const r = parseSkillSnapshot(
      snap({ ...good, files: [{ path: '..\\..\\evil.ps1', content: 'x' }] }),
    );
    expect(r.ok).toBe(false);
  });

  it('不认识的权限被点名，而不是静默丢掉', () => {
    const r = parseSkillSnapshot(snap({ ...good, permissions: ['network', 'sudo-root'] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('sudo-root');
  });

  it('没有权限声明**不算错**（D-7 会在弹窗里警告，但不该拦住解析）', () => {
    const r = parseSkillSnapshot(snap({ ...good, permissions: [] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.asset.permissions).toEqual([]);
  });

  it('只有 content 没有 files 时包成 SKILL.md', () => {
    const r = parseSkillSnapshot(
      snap({ ...good, files: undefined, content: '一段正文' }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.asset.files[0].path).toBe('SKILL.md');
  });
});

describe('buildSkillMarkdown / buildSkillFiles', () => {
  it('自带 SKILL.md 时原样使用（发布方的说明更准）', () => {
    const r = parseSkillSnapshot(snap(good));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const md = buildSkillMarkdown(r.asset);
    expect(md).toContain('正文');
    expect(md.startsWith('---')).toBe(true);
  });

  it('无自带正文时用 frontmatter + trigger 兜底', () => {
    const r = parseSkillSnapshot(
      snap({ name: 'x', description: 'D', trigger: '当需要时', files: [{ path: 'SKILL.md', content: '' }] }),
    );
    // 空 content 会被当成「没有正文」，走兜底
    expect(r.ok).toBe(true);
    if (r.ok) {
      const md = buildSkillMarkdown(r.asset);
      expect(md).toContain('description: D');
    }
  });

  it('SKILL.md 永远排在第一个', () => {
    const r = parseSkillSnapshot(snap(good));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const files = buildSkillFiles(r.asset);
    expect(files[0].path).toBe('SKILL.md');
    expect(files).toHaveLength(2);
  });
});
