/**
 * `scripts/json-recovery.mjs` 守卫 —— 6 个脚本共用的「从脏模型输出里拿 JSON」。
 *
 * ## 为什么现在才有测试（真机取证 2026-12-06，plan 166 §6 判据 8）
 *
 * L4 AI 整理在真实本地模型上跑出**零提案**，而运行记录写成 `done`：
 * 模型在 JSON 字符串值里写了**裸双引号**（`"reason": "仅"space"标签太宽泛"`），
 * 严格 `JSON.parse` 必炸、`extractFirstJsonObject` 也救不回来。
 * 这个模块此前**一个测试都没有** ⇒ 缺陷可以一直躺着。
 *
 * ## 守什么
 *
 * 1. **合法 JSON 一个字节都不许改**（`repairUnescapedQuotes` 对合法输入返回原串）。
 * 2. **串内裸引号能救回来**，且救回来的值与原文一致（不是把内容改坏）。
 * 3. **既有转义不许被二次转义**（`\"` 仍然是一个引号）。
 * 4. **救不回来就 `null`**（不许返回半成品 / 猜一个对象）—— 调用方必须自己处理。
 * 5. 代码围栏 / 前置散文仍能提取（既有能力不回退）。
 */

import { describe, expect, test } from 'bun:test';

import {
  extractFirstJsonObject,
  parseJsonRobust,
  repairUnescapedQuotes,
  safeParseJsonObject,
} from '../scripts/json-recovery.mjs';

describe('repairUnescapedQuotes', () => {
  test('① 合法 JSON ⇒ 原样返回（一个字节都不改）', () => {
    const valid = '{"a":"b","c":[1,2],"d":{"e":"f"}}';
    expect(repairUnescapedQuotes(valid)).toBe(valid);
  });

  test('② 既有转义不被二次转义', () => {
    const escaped = '{"a":"他说\\"好\\"","b":"x"}';
    expect(repairUnescapedQuotes(escaped)).toBe(escaped);
    expect(JSON.parse(repairUnescapedQuotes(escaped)).a).toBe('他说"好"');
  });

  test('③ ⭐ 串内裸引号被转义，且解析回来的值与原意一致', () => {
    const broken = '{"reason":"仅"space"标签太宽泛"}';
    const repaired = repairUnescapedQuotes(broken);
    expect(repaired).not.toBe(broken);
    const parsed = JSON.parse(repaired) as { reason: string };
    expect(parsed.reason).toBe('仅"space"标签太宽泛');
  });

  test('④ 收尾引号后面跟结构字符 / 空白 / 文本结束 ⇒ 不会被误转义', () => {
    for (const ok of [
      '{"a":"x"}',
      '{"a":"x" }',
      '{"a":"x","b":"y"}',
      '{"a":"x"}   ',
      '{"a":"x"]}'.slice(0, 8), // 截断成 `{"a":"x"` 也算收尾（后续解析失败由调用方兜）
    ]) {
      expect(repairUnescapedQuotes(ok)).toBe(ok);
    }
  });

  test('⑤ 非字符串 / 空串 ⇒ 原样返回（不抛）', () => {
    expect(repairUnescapedQuotes('')).toBe('');
    expect(repairUnescapedQuotes(undefined as unknown as string)).toBeUndefined();
    expect(repairUnescapedQuotes(null as unknown as string)).toBeNull();
  });

  test('⑥ ⭐ 能力边界：裸引号后面恰好跟结构字符 ⇒ 修不动（不许猜）', () => {
    // `"好",` 会被当成收尾引号 ⇒ 修完仍然非法 ⇒ 调用方拿到 null（与修复前一样）
    const ambiguous = '{"a":"他说"好",然后走了"}';
    expect(() => JSON.parse(repairUnescapedQuotes(ambiguous))).toThrow();
    expect(parseJsonRobust(ambiguous)).toBeNull();
  });
});

describe('parseJsonRobust', () => {
  test('⑦ 严格 JSON 直接过', () => {
    expect(parseJsonRobust('{"a":1}')).toEqual({ a: 1 });
  });

  test('⑧ 代码围栏 / 前置散文仍能提取（既有能力不回退）', () => {
    expect(parseJsonRobust('好的，结果如下：\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  test('⑨ ⭐ 围栏 + 串内裸引号 ⇒ 也能救回来', () => {
    const text = '结果：\n```json\n{"items":[{"summary":"仅"space"标签太宽泛"}]}\n```';
    const parsed = parseJsonRobust(text) as { items: Array<{ summary: string }> };
    expect(parsed.items[0].summary).toBe('仅"space"标签太宽泛');
  });

  test('⑩ 完全不是 JSON ⇒ null（不许返回半成品）', () => {
    expect(parseJsonRobust('抱歉，我无法完成')).toBeNull();
    expect(parseJsonRobust('')).toBeNull();
    expect(parseJsonRobust(undefined as unknown as string)).toBeNull();
  });

  test('⑪ 合法 JSON 走修复路径也不会被改坏（严格解析优先）', () => {
    const valid = '{"a":"含 \\" 引号","b":[1,2]}';
    expect(parseJsonRobust(valid)).toEqual({ a: '含 " 引号', b: [1, 2] });
  });
});

describe('既有导出不被破坏', () => {
  test('⑫ safeParseJsonObject / extractFirstJsonObject 行为不变', () => {
    expect(safeParseJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(safeParseJsonObject('不是 JSON')).toBeNull();
    expect(extractFirstJsonObject('前言 {"a":1} 后记')).toEqual({ a: 1 });
    expect(extractFirstJsonObject('没有对象')).toBeNull();
  });
});
