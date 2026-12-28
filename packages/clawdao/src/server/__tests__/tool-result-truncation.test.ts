/**
 * tool-result-truncation.test.ts — Plan 047 W2 coverage + v1.0.33 更新。
 *
 * 1. under maxChars → unchanged
 * 2. at exactly maxChars → unchanged (boundary)
 * 3. above maxChars → **头 + 尾** 都保留，中段换成 marker
 *    （v1.0.33 / plan 074 W1-L1：只留头会让模型看不到结论所在的尾部）
 * 4. disabled → unchanged even when huge
 * 5. keepHeadChars > maxChars → clamped to maxChars
 * 6. keepHeadChars <= 0 → clamped to 1
 * 7. isOversizedToolResult predicate agrees with truncateToolResultIfNeeded
 * 8. keepTailChars = 0 → 退化成「只留头」的 v1.0.32 形态（可回退）
 */
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TRUNCATION,
  isOversizedToolResult,
  truncateToolResultIfNeeded,
  type ToolResultTruncationSettings,
} from '../tool-result-truncation';

const MARKER_PREFIX = '\n\n…(truncated;';

describe('truncateToolResultIfNeeded', () => {
  test('1. under maxChars → unchanged', () => {
    const small = 'x'.repeat(DEFAULT_TRUNCATION.maxChars - 1);
    expect(truncateToolResultIfNeeded(small)).toBe(small);
  });

  test('2. at exactly maxChars → unchanged (boundary)', () => {
    const exact = 'y'.repeat(DEFAULT_TRUNCATION.maxChars);
    expect(truncateToolResultIfNeeded(exact)).toBe(exact);
  });

  test('3. above maxChars → 头 + 尾都保留，中段换成 marker', () => {
    const big = 'z'.repeat(DEFAULT_TRUNCATION.maxChars + 5_000);
    const out = truncateToolResultIfNeeded(big);
    expect(out.startsWith('z'.repeat(DEFAULT_TRUNCATION.keepHeadChars))).toBe(true);
    expect(out.endsWith('z'.repeat(DEFAULT_TRUNCATION.keepTailChars))).toBe(true);
    expect(out).toContain(MARKER_PREFIX);
    // 头 + marker + 尾 不得超过 头 + 尾 + marker 的长度（no leak）
    expect(out.length).toBeLessThanOrEqual(
      DEFAULT_TRUNCATION.keepHeadChars + DEFAULT_TRUNCATION.keepTailChars + 300,
    );
  });

  test('3b. keepTailChars=0 → 退化成「只留头」（v1.0.32 形态，可回退）', () => {
    const big = 'w'.repeat(DEFAULT_TRUNCATION.maxChars + 5_000);
    const settings: ToolResultTruncationSettings = {
      ...DEFAULT_TRUNCATION,
      keepTailChars: 0,
    };
    const out = truncateToolResultIfNeeded(big, settings);
    expect(out.startsWith('w'.repeat(DEFAULT_TRUNCATION.keepHeadChars))).toBe(true);
    expect(out.endsWith('complete.)')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(DEFAULT_TRUNCATION.keepHeadChars + 300);
  });

  test('3c. 尾部内容（结论所在）确实被保留', () => {
    const head = 'H'.repeat(DEFAULT_TRUNCATION.keepHeadChars);
    const tail = 'TAIL-MARKER';
    const big = `${head}${'x'.repeat(DEFAULT_TRUNCATION.maxChars)}${tail}`;
    const out = truncateToolResultIfNeeded(big);
    expect(out).toContain('TAIL-MARKER');
  });

  test('4. disabled → unchanged even when huge', () => {
    const big = 'q'.repeat(1_000_000);
    const settings: ToolResultTruncationSettings = {
      ...DEFAULT_TRUNCATION,
      enabled: false,
    };
    expect(truncateToolResultIfNeeded(big, settings)).toBe(big);
  });

  test('5. keepHeadChars > maxChars → clamped to maxChars', () => {
    const big = 'r'.repeat(DEFAULT_TRUNCATION.maxChars + 100);
    const settings: ToolResultTruncationSettings = {
      ...DEFAULT_TRUNCATION,
      keepHeadChars: DEFAULT_TRUNCATION.maxChars * 10,
    };
    const out = truncateToolResultIfNeeded(big, settings);
    // head shouldn't exceed maxChars even if config says so
    const head = out.split(MARKER_PREFIX)[0];
    expect(head!.length).toBeLessThanOrEqual(DEFAULT_TRUNCATION.maxChars);
  });

  test('6. keepHeadChars <= 0 → clamped to 1', () => {
    const big = 's'.repeat(20_000);
    const settings: ToolResultTruncationSettings = {
      ...DEFAULT_TRUNCATION,
      keepHeadChars: 0,
    };
    const out = truncateToolResultIfNeeded(big, settings);
    expect(out.length).toBeGreaterThan(0);
    expect(out.startsWith('s')).toBe(true);
  });

  test('7. isOversizedToolResult agrees with truncateToolResultIfNeeded', () => {
    const small = 'a'.repeat(100);
    const big = 'b'.repeat(100_000);
    expect(isOversizedToolResult(small)).toBe(false);
    expect(isOversizedToolResult(big)).toBe(true);
    expect(truncateToolResultIfNeeded(small)).toBe(small);
    expect(truncateToolResultIfNeeded(big)).not.toBe(big);
  });
});

/* ───────────── plan 167 W2-3：如实报账 + 可续取 ───────────── */

describe('W2-3 —— marker 如实报账并给出续取方式', () => {
  const big = 'z'.repeat(DEFAULT_TRUNCATION.maxChars + 5_000);

  test('⭐ 9. 账目三件套都在：丢弃数 / 原长 / 保留的头尾', () => {
    const out = truncateToolResultIfNeeded(big);
    const dropped = big.length - DEFAULT_TRUNCATION.keepHeadChars - DEFAULT_TRUNCATION.keepTailChars;
    expect(out).toContain(`${dropped} of ${big.length} chars removed from the middle`);
    expect(out).toContain(
      `kept first ${DEFAULT_TRUNCATION.keepHeadChars} + last ${DEFAULT_TRUNCATION.keepTailChars}`,
    );
    // ⭐ 账目必须自洽：丢弃 + 头 + 尾 === 原长（模型靠这个判断「缺了多少」）
    expect(dropped + DEFAULT_TRUNCATION.keepHeadChars + DEFAULT_TRUNCATION.keepTailChars).toBe(
      big.length,
    );
  });

  test('⭐ 10. 默认就给「怎么续取」，且提到分页（不只「窄化查询」）', () => {
    const out = truncateToolResultIfNeeded(big);
    expect(out).toContain('To get the missing part:');
    // ⭐ 原实现只说 "re-running with a more focused query" —— 对支持分页的工具是错指引
    expect(out).toMatch(/offset\/limit\/cursor/);
  });

  test('⭐ 11. 调用方可传工具专属续取提示，且真的出现在 marker 里', () => {
    const out = truncateToolResultIfNeeded(big, DEFAULT_TRUNCATION, {
      continuationHint: 'call `search_docs` again with `cursor` from the previous response',
    });
    expect(out).toContain('call `search_docs` again with `cursor` from the previous response');
    expect(out).not.toMatch(/offset\/limit\/cursor/);
  });

  test('⭐ 12. 空白 hint 回落默认（不把空串塞进 marker）', () => {
    const out = truncateToolResultIfNeeded(big, DEFAULT_TRUNCATION, { continuationHint: '   ' });
    expect(out).toMatch(/offset\/limit\/cursor/);
  });

  test('⭐ 13. 超长 hint 被截断，marker 仍不破 300 预算（头尾与账目不受伤）', () => {
    const out = truncateToolResultIfNeeded(big, DEFAULT_TRUNCATION, {
      continuationHint: 'X'.repeat(5_000),
    });
    const marker = out.slice(
      DEFAULT_TRUNCATION.keepHeadChars,
      out.length - DEFAULT_TRUNCATION.keepTailChars,
    );
    expect(marker.length).toBeLessThanOrEqual(300);
    expect(out.startsWith('z'.repeat(DEFAULT_TRUNCATION.keepHeadChars))).toBe(true);
    expect(out.endsWith('z'.repeat(DEFAULT_TRUNCATION.keepTailChars))).toBe(true);
    // 账目不因 hint 变长而丢
    expect(out).toContain('chars removed from the middle');
  });

  test('⭐ 14. 只留头形态（keepTailChars=0）同样有账目与续取', () => {
    const settings: ToolResultTruncationSettings = { ...DEFAULT_TRUNCATION, keepTailChars: 0 };
    const out = truncateToolResultIfNeeded(big, settings);
    const dropped = big.length - DEFAULT_TRUNCATION.keepHeadChars;
    expect(out).toContain(`${dropped} of ${big.length} chars removed;`);
    expect(out).toContain(`kept first ${DEFAULT_TRUNCATION.keepHeadChars}.`);
    expect(out).toContain('To get the missing part:');
    expect(out.endsWith('complete.)')).toBe(true);
  });

  test('⭐ 15. 前缀与结尾契约没被改坏（下游按前缀模式匹配）', () => {
    // ① 两种形态都必须保留 `…(truncated;` 前缀（下游模式匹配靠它）
    const headTail = truncateToolResultIfNeeded(big);
    const headOnly = truncateToolResultIfNeeded(big, { ...DEFAULT_TRUNCATION, keepTailChars: 0 });
    expect(headTail).toContain(MARKER_PREFIX);
    expect(headOnly).toContain(MARKER_PREFIX);

    // ② `complete.)` 结尾：只留头形态整串以它结尾（原 3b 号用例的契约）；
    //    有尾部时 marker 在中间 ⇒ 断言**marker 段**以它结尾。
    expect(headOnly.endsWith('complete.)')).toBe(true);
    const marker = headTail.slice(
      DEFAULT_TRUNCATION.keepHeadChars,
      headTail.length - DEFAULT_TRUNCATION.keepTailChars,
    );
    expect(marker.endsWith('complete.)')).toBe(true);
  });
});