/**
 * fix-71 —— **A10：技能按需层的真实召回率**（plan 071）。
 *
 * ⭐⭐ 这个守卫测的是**真实产物**（`skill-catalog.generated.ts`，与前端
 * `scannedSkills.ts` 同一份生成逻辑）+ **真实中文意图集**，
 * ⛔ **不是**自造夹具（上一版就是栽在这儿：自造夹具 13/13，真实目录直接掉到 85%）。
 *
 * ## 判据链（plan 071 §6 ④）
 *
 * 「先收窄 → 验召回 → 召回 <95% 就回退，不硬撑」
 * ⇒ 本守卫把「验召回」**自动化**：召回率掉了 ⇒ 守卫红 ⇒ 逼着补别名表或回退。
 *
 * @see docs/plans/v1/v1.0.32/071-ceo-dispatch-activation.md
 */

import { describe, expect, test } from 'bun:test';

import { measureRecall, REAL_INTENTS } from '../skills/measure-recall';
import { SKILL_CATALOG } from '../skills/skill-catalog.generated';

describe('fix-71 —— A10：按需层召回率（真实目录 + 真实意图）', () => {
  test('⭐ 真实技能目录规模合理（生成物没空）', () => {
    expect(SKILL_CATALOG.length).toBeGreaterThan(100);
    // ⭐ 每条都带中文 tags（这是中文召回的语义层，没有它中文意图几乎打不中）
    const withTags = SKILL_CATALOG.filter((s) => s.tags.length > 0).length;
    expect(withTags / SKILL_CATALOG.length).toBeGreaterThan(0.9);
  });

  test('⭐ 召回率 ≥ 95%（真实目录 + 真实中文意图）', () => {
    const report = measureRecall();
    const detail =
      `目录 ${report.catalogSize} 条 · 计分意图 ${report.scored} · 命中 ${report.hit} ` +
      `· 召回率 ${(report.rate * 100).toFixed(1)}%\n` +
      (report.misses.length
        ? `未命中：\n${report.misses
            .map((m) => `  · 「${m.intent}」期望 [${m.expect.join(', ')}] ⇒ 实际 [${m.got.join(', ')}]`)
            .join('\n')}`
        : '') +
      (report.missingCapability.length
        ? `\n（目录里没有这些能力 ⇒ 不计入召回率：${report.missingCapability.join(' / ')}）`
        : '');
    expect(report.rate, detail).toBeGreaterThanOrEqual(0.95);
  });

  test('⭐ 意图集覆盖真实能力类别（不许被削成容易的）', () => {
    // ⭐ 防止「为了提高数字而挑容易的」⇒ 断言意图集的覆盖面
    expect(REAL_INTENTS.length).toBeGreaterThanOrEqual(25);
    const joined = REAL_INTENTS.map((c) => c.expect.join(' ')).join(' ');
    for (const must of ['browser', 'read-file', 'write-file', 'generate-image', 'schedule-task', 'wechat', 'xlsx']) {
      expect(joined, `意图集缺少 ${must} 类`).toContain(must);
    }
  });
});
