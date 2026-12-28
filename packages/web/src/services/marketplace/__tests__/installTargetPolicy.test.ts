/**
 * services/marketplace/__tests__/installTargetPolicy.test.ts — v1.0.33 / fix-46
 *
 * 钉住「AI 自选安装目录」的路径边界。
 *
 * ⭐ 这条边界是**安全边界**（不是格式校验）：
 *   技能目录里的东西会被 SDK 自动加载并允许执行 ⇒
 *   目录判错一次 = 给 LLM 开了「往任意空目录下载并落地代码」的口子。
 */
import { describe, it, expect } from 'vitest';

import {
  normalizeAbsolutePath,
  isInsideRoot,
  checkInstallTarget,
  describeRoots,
} from '../installTargetPolicy';

const ROOTS = ['/home/me/.clawdao/skills', '/home/me/ClawDao/projects'];

describe('installTargetPolicy —— 路径归一化', () => {
  it('① 统一分隔符 + 去重复斜杠 + 去末尾斜杠', () => {
    expect(normalizeAbsolutePath('C:\\Users\\me\\skills\\x')).toBe('C:/Users/me/skills/x');
    expect(normalizeAbsolutePath('/home//me///skills/')).toBe('/home/me/skills');
  });

  it('② 解析 `.` 与 `..`（不许逃出根）', () => {
    expect(normalizeAbsolutePath('/home/me/skills/./x')).toBe('/home/me/skills/x');
    expect(normalizeAbsolutePath('/home/me/skills/../projects/x')).toBe('/home/me/projects/x');
    // ⭐ 弹到根之外 ⇒ 停在根（不许越权）
    expect(normalizeAbsolutePath('/../../etc/passwd')).toBe('/etc/passwd');
  });

  it('③ 空输入 ⇒ 空串（不猜）', () => {
    expect(normalizeAbsolutePath('')).toBe('');
    expect(normalizeAbsolutePath('   ')).toBe('');
  });
});

describe('installTargetPolicy —— 包含判定（段边界）', () => {
  it('④ 根目录本身与子目录都算「在里面」', () => {
    expect(isInsideRoot('/home/me/.clawdao/skills', ROOTS[0])).toBe(true);
    expect(isInsideRoot('/home/me/.clawdao/skills/x/y', ROOTS[0])).toBe(true);
  });

  it('⑤ ⭐ 同前缀但不同段 ⇒ **不算**在里面（`skills-evil` vs `skills`）', () => {
    expect(isInsideRoot('/home/me/.clawdao/skills-evil/x', ROOTS[0])).toBe(false);
    expect(isInsideRoot('/home/me/.clawdao/skillsX', ROOTS[0])).toBe(false);
  });

  it('⑥ ⭐ 大小写不敏感（Windows 路径大小写不敏感）', () => {
    expect(isInsideRoot('C:/Users/Me/.ClawDao/skills/x', 'c:/users/me/.clawdao/skills')).toBe(true);
  });
});

describe('installTargetPolicy —— 安装目标判定', () => {
  it('⑦ 受管根内的目录 ⇒ 允许', async () => {
    const v = await checkInstallTarget('/home/me/.clawdao/skills/html-ppt-skill', ROOTS);
    expect(v.allowed).toBe(true);
    expect(v.root).toBe('/home/me/.clawdao/skills');
  });

  it('⑧ ⭐ 越界目录 ⇒ 拒绝，且理由里说清「该装哪」', async () => {
    const v = await checkInstallTarget('/etc/cron.d/evil', ROOTS);
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('受管目录');
  });

  it('⑨ ⭐ 用 `..` 逃逸 ⇒ 一样被拒（归一化之后才判）', async () => {
    const v = await checkInstallTarget('/home/me/.clawdao/skills/../../../../etc/evil', ROOTS);
    expect(v.allowed).toBe(false);
  });

  it('⑩ 空目录 ⇒ 拒绝', async () => {
    const v = await checkInstallTarget('   ', ROOTS);
    expect(v.allowed).toBe(false);
  });

  it('⑪ 受管根为空 ⇒ 一律拒绝（拿不到根就收紧，绝不放宽）', async () => {
    const v = await checkInstallTarget('/home/me/.clawdao/skills/x', []);
    expect(v.allowed).toBe(false);
  });

  it('⑫ describeRoots 把清单列成人话（给 LLM 看）', () => {
    const text = describeRoots(ROOTS);
    expect(text).toContain('/home/me/.clawdao/skills/<名字>');
    expect(text).toContain('/home/me/ClawDao/projects/<名字>');
  });
});
