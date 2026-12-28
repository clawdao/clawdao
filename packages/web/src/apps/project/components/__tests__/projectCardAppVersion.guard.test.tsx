/**
 * ⭐⭐⭐ **应用版本号不许写死**守卫（v1.0.37）。
 *
 * ## 背景（实测偏差）
 *
 * `ProjectCard.tsx` 曾写着 `formatMinVersionLine(minVer, currentVer = '1.0.30')`
 * —— `currentVer` 是**当前应用版本**，却被写死成 1.0.30 ⇒
 * 应用版本早已越过 1.0.30 之后，要求 ≥1.0.31 的应用仍然显示黄字
 * 「需 ClawDao ≥ 1.0.31」⇒ **假警报**。
 *
 * ## 不变式
 *
 * 1. ⭐ 比较必须用**当前应用真实版本**（`services/appVersion` 的唯一读法）。
 * 2. ⭐ 读不到版本 ⇒ 保守判「未满足」（不许假装已满足）。
 * 3. ⭐ 组件源码里**不许**再出现写死的版本字面量（防回归）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

import { formatMinVersionLine } from '../ProjectCard';

const SRC_ROOT = join(__dirname, '..', '..', '..', '..');

/** 抹掉注释（等长替换 ⇒ 偏移不变）—— 只看代码。 */
function codeOnly(src: string): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  out = out.replace(/^\s*\/\/.*$/gm, (m) => ' '.repeat(m.length));
  return out;
}

describe('应用卡「需 ClawDao ≥ x」—— 用真实版本比（v1.0.37）', () => {
  it('① ⭐ 当前版本已过门槛 ⇒ 判「满足」', () => {
    expect(formatMinVersionLine('1.0.31', '1.0.37').ok).toBe(true);
    expect(formatMinVersionLine('1.0.37', '1.0.37').ok).toBe(true);
  });

  it('② ⭐ 当前版本没到门槛 ⇒ 判「未满足」（黄字提示）', () => {
    expect(formatMinVersionLine('1.0.31', '1.0.30').ok).toBe(false);
    expect(formatMinVersionLine('1.0.38', '1.0.37').ok).toBe(false);
  });

  it('③ ⭐ 读不到当前版本 ⇒ 保守判「未满足」（不许假装已满足）', () => {
    expect(formatMinVersionLine('1.0.31', null).ok).toBe(false);
  });

  it('④ 文案是「需 ClawDao ≥ x」', () => {
    expect(formatMinVersionLine('1.0.31', '1.0.37').text).toBe('需 ClawDao ≥ 1.0.31');
  });

  it('⭐⭐⭐ 组件源码里不许有写死的应用版本号（防回归）', () => {
    const src = readFileSync(join(SRC_ROOT, 'apps/project/components/ProjectCard.tsx'), 'utf-8');
    // ⭐ 先剥注释再匹配（注释里提到具体版本号是允许的 —— 那不是写死）
    const code = codeOnly(src);
    expect(code).not.toMatch(/currentVer\s*=\s*['"]\d+\.\d+\.\d+/);
    // ⭐ 任何 1.0.3x 形状的字面量都不许出现在组件代码里
    expect(code).not.toMatch(/['"]1\.0\.3\d/);
  });
});
