/**
 * `__tests__/prompt-limit.test.ts` —— v1.0.34 / plan 105 W5
 *
 * ## 守卫清单
 *
 * | # | 量什么 | 为什么 |
 * |---|---|---|
 * | G1 | 正常载荷**逐字不变** | 这道闸是**兜底**，不该影响正常业务 |
 * | G2 | 内联 base64 data URL 被剥掉 | 事故根因（788KB 载荷） |
 * | G3 | 多个 data URL **全部**剥掉 | FE 那份踩过「贪婪正则吃掉下一个 data」的坑 |
 * | G4 | 超上限 ⇒ 截断 + 带标记 | 上限必须**看得见**，不能静默丢 |
 * | G5 | 截断后长度 ≤ 上限 | 上限必须真的生效 |
 * | G6 | sidecar 上限 **> FE 上限** | 两道闸是**兜底关系**，sidecar 更严会误伤旧客户端 |
 * | G7 | 路由**真的调用**了这道闸（源码级，剥注释） | 纯函数测得再对，没接线也是零 |
 *
 * ⭐ G7 必须**剥注释**再匹配（fix-39 M5 的教训：守卫匹配到注释里的示例 ⇒ 恒绿）。
 *
 * Run: `bun test src/__tests__/prompt-limit.test.ts` from `packages/clawdao`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  INLINE_IMAGE_STRIPPED_NOTE,
  PROMPT_HARD_LIMIT_MAX_CHARS,
  PROMPT_TRUNCATED_NOTE,
  applyPromptHardLimit,
  stripInlineDataUrls,
} from '../prompt-limit';

/** 造一个 base64 data URL。 */
const dataUrl = (mime: string, bytes: number): string =>
  `data:${mime};base64,${'A'.repeat(bytes)}`;

/** FE 那道的上限（用于 G6 的口径对比）。 */
const FE_PROMPT_BUDGET_MAX_CHARS = 120_000;

describe('prompt-limit · stripInlineDataUrls', () => {
  test('G2: 内联 base64 data URL 被剥成指路说明', () => {
    const text = `看这张图 ${dataUrl('image/png', 1000)} 谢谢`;
    const r = stripInlineDataUrls(text);
    expect(r.stripped).toBe(1);
    expect(r.text).toContain(INLINE_IMAGE_STRIPPED_NOTE);
    expect(r.text).not.toContain('base64');
    expect(r.savedChars).toBeGreaterThan(900);
  });

  test('G3: 多个 data URL 全部剥掉（贪婪正则会吃掉第二个的 "data"）', () => {
    const a = dataUrl('image/png', 200);
    const b = dataUrl('image/jpeg', 300);
    const r = stripInlineDataUrls(`${a} 中间 ${b} 结尾`);
    expect(r.stripped).toBe(2);
    expect(r.text).not.toContain('base64');
    // 两个 URL 之间的文字必须**原样保留**（贪婪正则会吃掉 "data" 四个字）
    expect(r.text).toContain('中间');
    expect(r.text).toContain('结尾');
  });

  test('非 base64 的 data: URI 原样保留', () => {
    const text = 'data:text/plain,hello';
    const r = stripInlineDataUrls(text);
    expect(r.stripped).toBe(0);
    expect(r.text).toBe(text);
  });

  test('没有 data: 时逐字不变', () => {
    const text = '普通的一段文字';
    const r = stripInlineDataUrls(text);
    expect(r.text).toBe(text);
    expect(r.stripped).toBe(0);
  });
});

describe('prompt-limit · applyPromptHardLimit', () => {
  test('G1: 正常载荷逐字不变（零影响）', () => {
    const text = '分析一下这个仓库的体积问题';
    const r = applyPromptHardLimit(text);
    expect(r.text).toBe(text);
    expect(r.stripped).toBe(0);
    expect(r.truncated).toBe(false);
    expect(r.originalChars).toBe(text.length);
    expect(r.finalChars).toBe(text.length);
  });

  test('G2: 真机事故载荷（578KB 内联图）被剥到正常量级', () => {
    // 真机 2026-11-10 10:22：578KB 图 ⇒ base64 ≈ 771KB ⇒ promptChars=788833
    //
    // ⚠️ 这里用**真 base64**（`Buffer.from(...).toString('base64')`）而不是
    //   `'A'.repeat(n)` —— 后者只有 n 个字符，与真机体积差 4/3 倍
    //   （真机那张图 base64 后 ≈ 771KB，原始 578KB）。
    const raw = Buffer.alloc(578 * 1024, 0x41).toString('base64');
    const text = `看看这张 data:image/png;base64,${raw}`;
    const r = applyPromptHardLimit(text);
    expect(r.stripped).toBe(1);
    expect(r.truncated).toBe(false);
    expect(r.finalChars).toBeLessThan(1000);
    // 真机量级：≈ 788,833 字符
    expect(r.originalChars).toBeGreaterThan(700_000);
  });

  test('G4: 超上限 ⇒ 截断 + 带标记（不静默丢）', () => {
    const text = 'x'.repeat(PROMPT_HARD_LIMIT_MAX_CHARS + 5000);
    const r = applyPromptHardLimit(text);
    expect(r.truncated).toBe(true);
    expect(r.text.endsWith(PROMPT_TRUNCATED_NOTE)).toBe(true);
    expect(r.originalChars).toBe(PROMPT_HARD_LIMIT_MAX_CHARS + 5000);
  });

  test('G5: 截断后长度 ≤ 上限', () => {
    const text = 'y'.repeat(PROMPT_HARD_LIMIT_MAX_CHARS * 3);
    const r = applyPromptHardLimit(text);
    expect(r.finalChars).toBeLessThanOrEqual(PROMPT_HARD_LIMIT_MAX_CHARS);
    expect(r.truncated).toBe(true);
  });

  test('G6: sidecar 上限比 FE 上限宽松（兜底关系，不是更严）', () => {
    // ⭐ 若 sidecar 更严，旧版 FE 的正常载荷会被误伤 ⇒ 这条红就说明口径漂了。
    expect(PROMPT_HARD_LIMIT_MAX_CHARS).toBeGreaterThan(FE_PROMPT_BUDGET_MAX_CHARS);
  });

  test('恰好等于上限 ⇒ 不截断', () => {
    const text = 'z'.repeat(PROMPT_HARD_LIMIT_MAX_CHARS);
    const r = applyPromptHardLimit(text);
    expect(r.truncated).toBe(false);
    expect(r.text).toBe(text);
  });
});

describe('prompt-limit · 路由接线（G7 · 源码级 · 剥注释）', () => {
  test('G7: /api/employee/:id/prompt 真的调用了 applyPromptHardLimit', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'routes', 'employee.ts'), 'utf-8');
    // ⭐ 先剥注释（fix-39 M5 的教训：源码级判据必须先剥注释）
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    expect(stripped.length).toBeGreaterThan(500); // 防空抽
    expect(stripped).toContain('applyPromptHardLimit');
    // 必须是**调用**，不是只 import
    expect(stripped).toMatch(/applyPromptHardLimit\s*\(/);
    // 且必须把结果写回 body.prompt（否则闸门形同虚设）
    expect(stripped).toMatch(/body\.prompt\s*=\s*limited\.text/);
  });
});
