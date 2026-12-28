/**
 * image-fallback-plan.test.ts —— 「图片该怎么进模型」的顺序守卫（用户批注 #4）。
 *
 * ## 这条顺序值什么
 *
 * 用户原话：
 *
 * > 「改用密钥调用视觉模型才真正的走进大模型，这一步能否**直接调用**，
 * >  而不是兜底，1/2/3 其实都是给这条兜底的才对」
 *
 * 真机跑出来的反面顺序（截图里的四段批注）：
 *
 * ```
 * read 读图（模型声明 text-only ⇒ 返回「Current model does not support images」）
 *   → image-understanding 技能（pip install scripts）
 *   → 没装 Python
 *   → 才想到用密钥直调视觉模型
 * ```
 *
 * ⇒ 这里把**最终顺序**钉死：
 *   模型能读图 ⇒ 只有 `direct`；
 *   不能读图 ⇒ `external-vision-model`（直调已配置密钥的视觉模型）→
 *               `switch-model` → `local-script`（永远最后）。
 *
 * ⚠️ 守卫纪律（AGENTS.md 量具纪律）：断言**顺序本身**（用步骤下标比较），
 *   不断言某句文案存在 —— 否则改文案就会假绿。
 */
import { describe, expect, test } from 'bun:test';
import {
  formatImageHandlingPlan,
  resolveImageHandlingPlan,
  type ImageHandlingStepKind,
} from '../image-fallback-plan';

function kinds(plan: { steps: Array<{ kind: ImageHandlingStepKind }> }): ImageHandlingStepKind[] {
  return plan.steps.map((s) => s.kind);
}

describe('resolveImageHandlingPlan — 主路径 / 兜底顺序', () => {
  test('⭐ 模型能读图 ⇒ 只有 direct（不经过任何技能/脚本）', () => {
    const plan = resolveImageHandlingPlan({ modelReadsImages: true });
    expect(plan.modelReadsImages).toBe(true);
    expect(kinds(plan)).toEqual(['direct']);
  });

  test('⭐ 模型读不了图 ⇒ 直调视觉模型第一、装脚本最后', () => {
    const plan = resolveImageHandlingPlan({
      modelReadsImages: false,
      visionModels: [{ provider: 'minimax-cn', id: 'MiniMax-M3.1-Flash' }],
    });
    expect(plan.modelReadsImages).toBe(false);
    expect(kinds(plan)).toEqual(['external-vision-model', 'switch-model', 'local-script']);
    // 用下标比较（顺序本身是判据，不靠文案）
    const iDirect = kinds(plan).indexOf('external-vision-model');
    const iScript = kinds(plan).indexOf('local-script');
    expect(iDirect).toBeLessThan(iScript);
  });

  test('一个已配置视觉模型都没有 ⇒ 顺序不变（仍是「先配/直调」，装脚本仍最后）', () => {
    const plan = resolveImageHandlingPlan({ modelReadsImages: false, visionModels: [] });
    expect(kinds(plan)).toEqual(['external-vision-model', 'switch-model', 'local-script']);
  });

  test('已配置的视觉模型写进第一步（模型不用自己猜调哪个）', () => {
    const plan = resolveImageHandlingPlan({
      modelReadsImages: false,
      visionModels: [
        { provider: 'a', id: 'vision-1' },
        { provider: 'b', id: 'vision-2' },
      ],
    });
    const first = plan.steps[0];
    expect(first.kind).toBe('external-vision-model');
    expect(first.text).toContain('a/vision-1');
    expect(first.text).toContain('b/vision-2');
  });

  test('候选太多时只列前 3 个（提示词不膨胀）', () => {
    const plan = resolveImageHandlingPlan({
      modelReadsImages: false,
      visionModels: [
        { provider: 'p1', id: 'm1' },
        { provider: 'p2', id: 'm2' },
        { provider: 'p3', id: 'm3' },
        { provider: 'p4', id: 'm4' },
      ],
    });
    expect(plan.steps[0].text).toContain('p3/m3');
    expect(plan.steps[0].text).not.toContain('p4/m4');
  });

  test('纯函数：同入同出（无时钟 / 无环境读取）', () => {
    const a = resolveImageHandlingPlan({ modelReadsImages: false });
    const b = resolveImageHandlingPlan({ modelReadsImages: false });
    expect(formatImageHandlingPlan(a)).toBe(formatImageHandlingPlan(b));
  });
});

describe('formatImageHandlingPlan — 有序列表', () => {
  test('从 1 开始编号，每条一行，尾部有换行', () => {
    const out = formatImageHandlingPlan(resolveImageHandlingPlan({ modelReadsImages: false }));
    const lines = out.split('\n').filter(Boolean);
    expect(lines.length).toBe(3);
    expect(lines[0].trim().startsWith('1. ')).toBe(true);
    expect(lines[2].trim().startsWith('3. ')).toBe(true);
    expect(out.endsWith('\n')).toBe(true);
  });

  test('能读图时只有一条', () => {
    const out = formatImageHandlingPlan(resolveImageHandlingPlan({ modelReadsImages: true }));
    expect(out.split('\n').filter(Boolean).length).toBe(1);
  });
});
