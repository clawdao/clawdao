/**
 * __tests__/plan081-event-naming.test.ts —— v1.0.34 / plan 081 / W1
 *
 * 盯的是「**`text` 帧只由 `text_delta` 产生**」这件事（plan 081 §2 W1）。
 *
 * ── 为什么必须盯「源头」而不是只看出口 ─────────────────────────────────
 *   plan 080 在**发布口**把「正文为空串的 text」整帧丢掉（止血）。
 *   但只要 `mapEvent` 还在产这种帧，换个消费者（CLI / telemetry Sink）
 *   就又会看到它 ⇒ 协议里的 `text:''` 语义是「模型说了一个空字符串」
 *   ⇒ 那是**假信息**。
 *   ⇒ 081 在**源头**正名：本守卫盯的是源头。
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5），详见 `helpers/strip-comments.ts`。
 *   本文件里 `pi-runtime.ts` 有 **3 处注释**写着 `text: ''`
 *   ⇒ 不剥注释的话 G3 恒红 ⇒ 有人会去改注释而不是改行为。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mapEvent } from '../pi-runtime';
import { isNoiseEvent, isNoValueLifecycleFrame } from '../event-noise';
import { stripComments } from './helpers/strip-comments';

const SRC_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'pi-runtime.ts');
const CLI_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', 'cli', 'commands', 'agent.ts',
);

type RawEvent = { type: string; [k: string]: unknown };

function raw(e: Record<string, unknown>) {
  return e as unknown as Parameters<typeof mapEvent>[0];
}

/**
 * 造一个 `message_update` 事件（`assistantMessageEvent` 是它的成员）。
 */
function messageUpdate(assistantMessageEvent: Record<string, unknown>) {
  return raw({ type: 'message_update', assistantMessageEvent });
}

/**
 * `assistantMessageEvent` 的全部**非正文**成员。
 *
 * ⭐ 这份清单要跟 vendor 的联合类型**对齐** ⇒
 *   仓里已有守卫 `assistantMessageEventContract.test.ts` 直接读 vendor 的
 *   `.d.ts` 比对**集合** ⇒ vendor 改成员名会先红。
 */
const LIFECYCLE_MEMBERS = [
  'text_start',
  'text_end',
  'thinking_start',
  'thinking_end',
  'toolcall_start',
  'toolcall_delta',
  'toolcall_end',
  'done',
  'start',
] as const;

describe('G2 —— 生命周期标记**不得**产出 text 帧（081 的正名）', () => {
  for (const member of LIFECYCLE_MEMBERS) {
    test(`${member} ⇒ 不是 text 帧`, () => {
      const out = mapEvent(messageUpdate({ type: member, contentIndex: 0 }));
      expect(
        out.type,
        `${member} 被兜底成了一帧 text —— 协议里那等于「模型说了一个空字符串」，是假信息`,
      ).not.toBe('text');
    });
  }

  test('⭐ 兜底的产物**带明确标记**（静默桩 / 工具生命周期帧），不是「长得像 text 的东西」', () => {
    const silent = mapEvent(messageUpdate({ type: 'done' }));
    expect(silent.type).toBe('unknown');
    expect(
      (silent.payload as { __plan081_lifecycle_marker?: unknown }).__plan081_lifecycle_marker,
    ).toBe(true);

    const toolLife = mapEvent(messageUpdate({ type: 'toolcall_start', contentIndex: 0 }));
    expect(toolLife.type).toBe('tool_event');
    expect((toolLife.payload as { kind?: string }).kind).toBe('tool_lifecycle');
  });

  test('⭐ `toolcall_*` 的 kind 必须是**新**的 `tool_lifecycle`，不得复用 `tool_progress`', () => {
    // `tool_progress` 在本仓**已有语义**（plan 039 的 `tool_execution_update`
    // ⇒ 真材实料的流式工具结果）⇒ 前端见到它就刷一行 execSteps。
    // 生命周期标记冒充它 = 语义冲突 + 每次工具调用多一行噪音。
    for (const member of ['toolcall_start', 'toolcall_delta', 'toolcall_end'] as const) {
      const out = mapEvent(messageUpdate({ type: member, contentIndex: 0 }));
      expect((out.payload as { kind?: string }).kind).toBe('tool_lifecycle');
    }
  });

  test('⭐ `toolcall_*` 带上 `phase`（哪一段）', () => {
    const out = mapEvent(messageUpdate({ type: 'toolcall_delta', contentIndex: 0 }));
    expect((out.payload as { data?: { phase?: string } }).data?.phase).toBe('toolcall_delta');
  });

  test('⭐ `toolcall_end` 能取到工具身份（vendor 只在这一段带 `toolCall`）', () => {
    const out = mapEvent(
      messageUpdate({
        type: 'toolcall_end',
        contentIndex: 0,
        toolCall: { type: 'toolCall', id: 'tc-1', name: 'bash', arguments: {} },
      }),
    );
    const data = (out.payload as { data?: { toolCallId?: string; toolName?: string } }).data;
    expect(data?.toolCallId).toBe('tc-1');
    expect(data?.toolName).toBe('bash');
  });

  test('⭐ `toolcall_*` **刻意不带** delta 正文（参数碎片对渲染无意义）', () => {
    const out = mapEvent(
      messageUpdate({ type: 'toolcall_delta', contentIndex: 0, delta: '{"command":"ls' }),
    );
    const data = (out.payload as { data?: Record<string, unknown> }).data ?? {};
    expect(data.delta).toBeUndefined();
    expect(data.partial).toBeUndefined();
  });

  test('正文的唯一来源仍是 `text_delta`', () => {
    const out = mapEvent(messageUpdate({ type: 'text_delta', contentIndex: 0, delta: '你好' }));
    expect(out.type).toBe('text');
    expect((out.payload as { text?: string }).text).toBe('你好');
  });
});

describe('G3 —— 静态：`pi-runtime.ts` 里不得再有「空正文 text」', () => {
  const code = stripComments(readFileSync(SRC_PATH, 'utf-8'));

  test('剥注释后，`text: \'\'` 出现次数 === 0', () => {
    const hits = code.match(/text:\s*''/g) ?? [];
    expect(
      hits.length,
      `源码里还有 ${hits.length} 处「空正文」字面量 ⇒ 噪声源还在`,
    ).toBe(0);
  });

  test('⚠️ 自证：剥注释**真的**剥掉了那 3 处注释里的字面量', () => {
    // 若 `stripComments` 坏了（没剥干净），上面那条会**假红**。
    // ⇒ 这里反向断言：未剥的原文里**确实**有这些字面量。
    const rawSrc = readFileSync(SRC_PATH, 'utf-8');
    expect(rawSrc.match(/text:\s*''/g)?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('G4 —— 正交性：081 的正名与 080 的兜底**不打架**', () => {
  test('080 的兜底仍然有效（空正文 text ⇒ 噪声）', () => {
    expect(isNoiseEvent(mapEvent(messageUpdate({ type: 'text_delta', delta: '' })) as never)).toBe(true);
  });

  test('081 的正名 ⇒ 生命周期帧**不是** 080 那种噪声', () => {
    for (const member of LIFECYCLE_MEMBERS) {
      expect(
        isNoiseEvent(mapEvent(messageUpdate({ type: member, contentIndex: 0 })) as never),
        `${member} 被算成 080 的噪声 ⇒ 两条判据打架了`,
      ).toBe(false);
    }
  });
});

describe('G7 —— 高频且无值的生命周期帧（081 的第二层）', () => {
  test('`toolcall_delta` ⇒ 该在发布口被丢掉（300~420 帧/秒）', () => {
    expect(isNoValueLifecycleFrame(mapEvent(messageUpdate({ type: 'toolcall_delta' })) as never)).toBe(true);
  });

  test('⭐ `toolcall_start` / `toolcall_end` **不丢**（低频且是有意义的边界）', () => {
    expect(isNoValueLifecycleFrame(mapEvent(messageUpdate({ type: 'toolcall_start' })) as never)).toBe(false);
    expect(isNoValueLifecycleFrame(mapEvent(messageUpdate({ type: 'toolcall_end' })) as never)).toBe(false);
  });

  test('⭐ 真材实料的工具结果**不受影响**（`tool_progress` 是 plan 039 的既有语义）', () => {
    const out = mapEvent(
      raw({ type: 'tool_execution_update', toolName: 'read', toolCallId: 'tc-1', partialResult: 'x' }),
    );
    expect(isNoValueLifecycleFrame(out as never)).toBe(false);
  });
});

describe('接线级 —— 两条判据都装在发布路径上', () => {
  const code = stripComments(readFileSync(SRC_PATH, 'utf-8'));

  function indexOfOrFail(needle: string): number {
    const i = code.indexOf(needle);
    expect(i, `锚点未命中（源码变了？）：${needle}`).toBeGreaterThan(-1);
    return i;
  }

  test('`isNoValueLifecycleFrame` 的判据在订阅者与 busPublish 之前，且命中即 return', () => {
    const idx = indexOfOrFail('isNoValueLifecycleFrame(finalEvent');
    const subscribersIdx = indexOfOrFail('for (const cb of entry.subscribers)');
    const busIdx = indexOfOrFail('busPublish(sessionKey, finalEvent)');
    expect(idx).toBeLessThan(subscribersIdx);
    expect(idx).toBeLessThan(busIdx);

    const line = code.slice(idx, code.indexOf('\n', idx)).trim();
    expect(line).toContain('return');
  });

  test('⭐ 两条判据都排在 `noteOutput` **之后**（空帧仍算「还活着」）', () => {
    const noteIdx = indexOfOrFail('getStallWatchdog().noteOutput(sessionKey');
    expect(indexOfOrFail('isNoiseEvent(finalEvent')).toBeGreaterThan(noteIdx);
    expect(indexOfOrFail('isNoValueLifecycleFrame(finalEvent')).toBeGreaterThan(noteIdx);
  });
});

describe('CLI 接线 —— 新事件类型不得变成终端噪音', () => {
  const code = stripComments(readFileSync(CLI_PATH, 'utf-8'));

  test('⭐ `tool_lifecycle` 必须**不刷屏**（否则每次工具调用多打两行）', () => {
    expect(code).toContain("kind === 'tool_lifecycle'");
    const idx = code.indexOf("kind === 'tool_lifecycle'");
    const line = code.slice(idx, code.indexOf('\n', idx));
    expect(line).toContain('return');
  });

  test('⭐ `session.turn_end` 必须被 CLI 认（否则落进 `default` 被静默丢弃）', () => {
    expect(code).toContain("case 'session.turn_end':");
  });
});
