/**
 * __tests__/plan080-skill-path.test.ts —— v1.0.34 / plan 080
 *
 * 「打包后 skill.md 找不到」（真机 `ENOENT .../agent-server/bin/memory-extract.skill.md` ×744）。
 *
 * 根因：`bin/launcher.js` 是 `bun build --target bun` 的**单文件 bundle** ⇒ 四个 `.mjs`
 * 被内联 ⇒ `import.meta.url` 指向 `bin/launcher.js` ⇒ 旧写法 `dirname(import.meta.url)`
 * 去 `bin/` 找 skill.md ⇒ 必然 ENOENT。
 *
 * ⇒ 判据（本文件盯的就是它）：
 *   ① 七个脚本各自的 skill.md **都能解析到真实存在的文件**；
 *   ② 解析器**不依赖 `import.meta.url` 的同目录**（它一上来先按
 *      `<pkgRoot>/src/server/scripts/<name>` 找 —— 打包形态的正确位置）；
 *   ③ 找不到时抛错，且错误信息里带**两个试过的绝对路径**（否则下一个人还得再查一遍）。
 */

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

// `scripts.d.ts` 只声明了 `main`（那是脚本注册表的契约）⇒ 这里 cast 到实际形状。
async function loadResolver(): Promise<{ resolveSkillPath(name: string): string }> {
  const mod = (await import('../scripts/skill-path.mjs')) as unknown as {
    resolveSkillPath(name: string): string;
  };
  return mod;
}

const SKILLS = [
  'memory-extract.skill.md',
  'daily-consolidate.skill.md',
  'dreaming-reflect.skill.md',
  'dreaming-promote.skill.md',
  'space-ai-organize.skill.md', // v1.0.38 / plan 166 W2-6
  'space-ai-classify.skill.md', // v1.0.38 / plan 166 W2-3（L2 轻量分类）
  'space-ai-deep.skill.md', // v1.0.38 / plan 166 W2-3（L3 深度整理）
];

describe('resolveSkillPath —— 打包形态也能找到 skill.md', () => {
  test('七个脚本的 skill.md 都解析到真实存在的绝对路径', async () => {
    const { resolveSkillPath } = await loadResolver();
    for (const name of SKILLS) {
      const resolved = resolveSkillPath(name);
      expect(isAbsolute(resolved)).toBe(true);
      expect(existsSync(resolved)).toBe(true);
    }
  });

  test('解析结果落在 `src/server/scripts/`（= 安装包里的真实位置，不是 bin/）', async () => {
    const { resolveSkillPath } = await loadResolver();
    for (const name of SKILLS) {
      const resolved = resolveSkillPath(name);
      expect(resolved.replace(/\\/g, '/')).toContain('/src/server/scripts/');
      expect(existsSync(join(SCRIPT_DIR, name))).toBe(true);
    }
  });

  test('找不到 ⇒ 抛错，且错误里带**两个试过的绝对路径**', async () => {
    const { resolveSkillPath } = await loadResolver();
    let message = '';
    try {
      resolveSkillPath('does-not-exist.skill.md');
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain('does-not-exist.skill.md');
    // 候选①（打包形态）与候选②（源码形态）都要可见
    const hits = message.split('\n').filter((l) => l.includes('does-not-exist.skill.md'));
    expect(hits.length).toBeGreaterThanOrEqual(2);
  });
});
