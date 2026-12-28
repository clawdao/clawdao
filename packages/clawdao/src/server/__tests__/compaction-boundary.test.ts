/**
 * compaction-boundary.test.ts — v1.0.32 (plan 066) + v1.0.33
 *
 * 两代回归覆盖：
 *
 * **plan 066（2026-09-29）** —— 折叠边界不能切开 toolCall 与它的
 * toolResult。踩坑现场：会话 `ceo-1790589091999-1` 的 `firstKeptEntryId`
 * 落在一条 toolResult 上 ⇒ 下一轮请求被 MiniMax 拒：
 * `400 invalid params, tool result's tool id(call_…) not found`
 * ⇒ 会话永久不可用（每次重试再追加一条错误，前端只看到空气泡）。
 *
 * **v1.0.33（2026-10-20）** —— v1.0.32 的修法走过头了：边界一路回退到
 * **最后一条 assistant 消息**，于是每次自动压缩都只保留 1 行。实测
 * CEO 会话 `ceo-1792458656569-15.jsonl`（39.8 MB / 709 行 / 23 条
 * compaction 条目）里 **12 条 `[auto-compact]` 的 firstKeptEntryId 全部
 * 指向标记前 1 行** ⇒ 上下文被清空 ⇒ 用户看到「压缩后 token 从 0 开始」。
 *
 * v1.0.33 改成**预算式**：保留最近 N token 的内容，且仍然不切开
 * toolCall / toolResult。
 */
import { describe, expect, test } from 'bun:test';
import {
  defaultParseEntries,
  findSafeCompactBoundary,
  DEFAULT_KEEP_RECENT_TOKENS,
} from '../auto-compact';

const ctx128k = 128_000;

/** assistant message that calls the `write` tool */
const assistantToolCall = (id: string, parentId: string) =>
  JSON.stringify({
    type: 'message',
    id,
    parentId,
    message: {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name: 'write', arguments: { path: 'x' } }],
    },
  });

const toolResult = (entryId: string, parentId: string, callId: string) =>
  JSON.stringify({
    type: 'message',
    id: entryId,
    parentId,
    message: { role: 'toolResult', toolCallId: callId, toolName: 'write', content: [] },
  });

const userMsg = (entryId: string, parentId: string) =>
  JSON.stringify({ type: 'message', id: entryId, parentId, message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } });

const assistantText = (entryId: string, parentId: string) =>
  JSON.stringify({ type: 'message', id: entryId, parentId, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } });

/** 每条 entry 的字符长度（用于预算估算）。 */
const charLensOf = (raw: string): number[] =>
  raw
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.trim().length);

describe('defaultParseEntries — tool pairing fields (plan 066)', () => {
  test('extracts role, toolCallId and toolCall ids', () => {
    const raw = [
      userMsg('u1', 'r'),
      assistantToolCall('c1', 'u1'),
      toolResult('t1', 'c1', 'c1'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    expect(entries).toHaveLength(3);
    expect(entries[1]?.toolCallIds).toEqual(['c1']);
    expect(entries[2]?.role).toBe('toolResult');
    expect(entries[2]?.toolCallId).toBe('c1');
  });
});

describe('findSafeCompactBoundary — 预算式边界（v1.0.33）', () => {
  test('空 transcript → -1', () => {
    expect(findSafeCompactBoundary([])).toBe(-1);
  });

  test('没有 entryChars（预算未知）→ 保留全部（0），不做破坏性折叠', () => {
    const raw = [
      userMsg('u1', 'root'),
      assistantToolCall('c1', 'u1'),
      toolResult('t1', 'c1', 'c1'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    expect(findSafeCompactBoundary(entries)).toBe(0);
  });

  test('⭐ 预算够大 → 保留全部，不退回「最后一条」', () => {
    const raw = [
      userMsg('u1', 'root'),
      assistantToolCall('c1', 'u1'),
      toolResult('t1', 'c1', 'c1'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    const lens = charLensOf(raw);
    const idx = findSafeCompactBoundary(entries, {
      keepRecentTokens: 1_000_000,
      entryChars: (_e, i) => lens[i] ?? 0,
    });
    expect(idx).toBe(0);
  });

  test('⭐ 预算很小 → 切到能放下预算的位置，而不是「最后一条」', () => {
    // 造一个长会话：3 个回合，每个回合一条 user + 一条 assistant。
    const raw = [
      userMsg('u1', 'root'),
      assistantText('a1', 'u1'),
      userMsg('u2', 'a1'),
      assistantText('a2', 'u2'),
      userMsg('u3', 'a2'),
      assistantText('a3', 'u3'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    const lens = charLensOf(raw);
    // 预算只够最后一条 ⇒ 切点应落在倒数第二条（保住当前回合的两条）
    const idx = findSafeCompactBoundary(entries, {
      keepRecentTokens: 1,
      entryChars: (_e, i) => lens[i] ?? 0,
    });
    expect(idx).toBeGreaterThan(0);
    expect(idx).toBeLessThan(entries.length);
    // 关键：不是「最后一条」那种极端折叠
    expect(entries.length - idx).toBeGreaterThan(1);
  });

  test('折叠后不能留下「孤儿 toolResult」（toolCall 被丢）', () => {
    const raw = [
      userMsg('u1', 'root'),
      assistantToolCall('c1', 'u1'),
      toolResult('t1', 'c1', 'c1'),
      assistantText('a1', 't1'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    const lens = charLensOf(raw);
    const idx = findSafeCompactBoundary(entries, {
      keepRecentTokens: 1,
      entryChars: (_e, i) => lens[i] ?? 0,
    });
    const kept = entries.slice(idx);
    for (const e of kept) {
      if (e.role !== 'toolResult' || !e.toolCallId) continue;
      const owner = kept.find((x) => (x.toolCallIds ?? []).includes(e.toolCallId!));
      expect(owner).toBeTruthy();
    }
  });

  test('尾部是 toolResult → 切点回退到它的 assistant toolCall（plan 066）', () => {
    const raw = [
      userMsg('u1', 'root'),
      assistantToolCall('c1', 'u1'),
      toolResult('t1', 'c1', 'c1'),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    const lens = charLensOf(raw);
    const idx = findSafeCompactBoundary(entries, {
      keepRecentTokens: 1,
      entryChars: (_e, i) => lens[i] ?? 0,
    });
    // 保留范围必须同时含 c1 与 t1 ⇒ 切点在 c1 或更早
    expect(idx).toBeLessThanOrEqual(1);
    expect(entries.slice(idx).some((e) => e.id === 'c1')).toBe(true);
    expect(entries.slice(idx).some((e) => e.id === 't1')).toBe(true);
  });

  test('全部都是 toolResult 且有真实预算 → -1（不写坏边界）', () => {
    const raw = [
      JSON.stringify({
        type: 'message',
        id: 't1',
        parentId: 'ghost',
        message: { role: 'toolResult', toolCallId: 'cX', content: [] },
      }),
      JSON.stringify({
        type: 'message',
        id: 't2',
        parentId: 't1',
        message: { role: 'toolResult', toolCallId: 'cY', content: [] },
      }),
    ].join('\n');
    const entries = defaultParseEntries(raw);
    const lens = charLensOf(raw);
    const idx = findSafeCompactBoundary(entries, {
      keepRecentTokens: 1,
      entryChars: (_e, i) => lens[i] ?? 0,
    });
    expect(idx).toBe(-1);
  });

  test('默认保留预算 = 20000 token（与 SDK 的 keepRecentTokens 对齐）', () => {
    expect(DEFAULT_KEEP_RECENT_TOKENS).toBe(20_000);
    expect(ctx128k).toBe(128_000);
  });
});
