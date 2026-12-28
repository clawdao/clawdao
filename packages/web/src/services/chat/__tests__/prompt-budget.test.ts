/**
 * services/chat/__tests__/prompt-budget.test.ts — v1.0.34 / plan 105 G3
 *
 * 守卫的命题：**prompt 正文不许携带几百 KB 的内联图片数据**。
 *
 * 真机 2026-11-10 10:22：`promptChars=788833`（一张 578KB 的图 ⇒ base64 ≈ 771KB）
 * ⇒ sidecar 把它写进会话 JSONL ⇒ 之后每一轮的上下文都背着它 ⇒ 卡死。
 */

import { describe, it, expect } from 'vitest';
import {
  stripInlineDataUrls,
  enforcePromptBudget,
  PROMPT_BUDGET_MAX_CHARS,
  INLINE_IMAGE_STRIPPED_NOTE,
  PROMPT_TRUNCATED_NOTE,
} from '../promptBudget';

/** 造一张「578KB 的图」的 data URL（base64 长度按真机量级）。 */
function hugeDataUrl(): string {
  const payload = 'A'.repeat(771_000);
  return `data:image/png;base64,${payload}`;
}

describe('plan 105 G3 —— prompt 载荷封顶', () => {
  it('⭐⭐⭐ 内联 data URL 被剥掉（771KB → 一句说明）', () => {
    const text = `看看这张图：\n![image.png](${hugeDataUrl()})\n谢谢`;
    const r = stripInlineDataUrls(text);
    expect(r.stripped).toBe(1);
    expect(r.text).toContain(INLINE_IMAGE_STRIPPED_NOTE);
    // ⭐ 正文从 77 万字符降到几百
    expect(r.text.length).toBeLessThan(200);
    expect(r.savedChars).toBeGreaterThan(700_000);
  });

  it('⭐⭐⭐ 多个 data URL 全部剥掉', () => {
    const text = `a${hugeDataUrl()}b${hugeDataUrl()}c`;
    const r = stripInlineDataUrls(text);
    expect(r.stripped).toBe(2);
    expect(r.text).not.toContain('base64,');
  });

  it('⭐⭐ 普通文本**逐字不变**（不许误伤）', () => {
    const text = '继续瘦身：169 张未被任何代码引用的图片，请清理';
    const r = stripInlineDataUrls(text);
    expect(r.text).toBe(text);
    expect(r.stripped).toBe(0);
  });

  it('⭐⭐ 含 `data:` 但**不是** base64 的 URI 原样保留', () => {
    const text = 'data:text/plain,hello';
    expect(stripInlineDataUrls(text).text).toBe(text);
  });

  it('⭐⭐⭐ 超预算 ⇒ 带标记截断（不静默丢）', () => {
    const text = 'x'.repeat(PROMPT_BUDGET_MAX_CHARS + 5_000);
    const r = enforcePromptBudget(text);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(PROMPT_BUDGET_MAX_CHARS);
    expect(r.text.endsWith(PROMPT_TRUNCATED_NOTE)).toBe(true);
    expect(r.originalChars).toBe(text.length);
  });

  it('⭐⭐ 未超预算 ⇒ 一字不改', () => {
    const text = 'short prompt';
    const r = enforcePromptBudget(text);
    expect(r.truncated).toBe(false);
    expect(r.text).toBe(text);
  });

  it('⭐⭐⭐ 组合场景：一张大图 ⇒ 剥完就远低于预算', () => {
    const text = `看图\n![x](${hugeDataUrl()})`;
    const stripped = stripInlineDataUrls(text);
    const budgeted = enforcePromptBudget(stripped.text);
    expect(budgeted.truncated).toBe(false);
    expect(budgeted.text.length).toBeLessThan(1_000);
  });
});
