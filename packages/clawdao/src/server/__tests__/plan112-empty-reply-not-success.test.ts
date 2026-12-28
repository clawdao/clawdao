/**
 * plan112-empty-reply-not-success.test.ts — v1.0.34 / plan 112 守卫
 *
 * ## 这个文件钉住什么（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派了两次工，
 * 两次员工会话都「执行了很长时间也没有结果」。取证：
 *
 * - `~/ClawDao/sessions/ceo/ceo-1794450275323-10.jsonl`（老板会话）
 * - `~/ClawDao/sessions/employee:fae65bed-….jsonl`（Jobs，被派第一单）
 * - `~/.clawdao/logs/agent-server.log`
 *
 * ⭐⭐⭐ **根因：判据吃的形状 ≠ 生产喂进来的形状。**
 *
 * ```
 * # 员工会话 JSONL（09:20:48Z）
 * assistant  stopReason='length'  content=[]  usage.output=1  input=126204
 * context_edit  replacement=null
 *
 * # 侧写日志（同一时刻，17:22:34 CST）
 * {"employeeId":"fae65bed-…","success":true,"msg":"[gateway] promptEmployee returned"}
 * ```
 *
 * ⇒ 侧写把一次**输出被截断的死亡回合**报成了 **success** ⇒ 前端渲染成
 * 「（CEO 没有返回内容）」⇒ **用户什么都看不到** ⇒ 只能自己打「继续」
 * ⇒ 而每一次「继续」都是一次 ~126k input、产出 0 的全价请求。
 *
 * 生产喂给 `extractAssistantFailureFromEvents()` 的是 **`mapEvent()` 映射后**
 * 的事件（`{type:'unknown', payload:{event:<原始>}}`），
 * 而判据按**原始**形状写 ⇒ 永远匹配不上 ⇒ 恒返回 null ⇒ 恒漏报。
 *
 * ⛔ **既有单测为什么没抓到**：`fix-25-long-turn-token-burn.test.ts` 喂的是
 * **原始形状** ⇒ 量具与被测对象不同形 ⇒ 单测永远绿 ⇒ 生产永远抓不到。
 * ⇒ 本文件的 G1/G2 **喂生产真实形状**。
 *
 * | 守卫 | 环节 | 旧代码下必须红 |
 * |---|---|---|
 * | G1 | 映射后的事件必须能判出「输出被截断」 | ✅ 红 |
 * | G2 | 映射后的 `compaction_end` 必须能判出「恢复失败」 | ✅ 红 |
 * | G3 | 原始形状仍然可用（向后兼容） | — 对齐守卫 |
 * | G4 | `mapEvent` 必须保留原始事件（`payload.event`） | ✅ 红 |
 * | G5 | 「空回复」必须变成**失败**，不许是 success + 空串 | ✅ 红 |
 * | G6 | 解包不许把任意 payload 误当事件 | — 防误伤 |
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  extractAssistantFailure,
  extractAssistantFailureFromEvents,
  unwrapRawEvent,
  type AssistantFailureEventLike,
} from '../assistant-failure';
import { stripComments } from './helpers/strip-comments';

const CTX_WINDOW = 128_000;

/** 读 sidecar 源文件（源码级守卫用）。 */
function readSource(rel: string): string {
  return readFileSync(join(import.meta.dir, '..', rel), 'utf-8');
}

/* ──────────────────────────────────────────────────────────────────────
 * 生产真实形状
 *
 * ⭐ 这两个构造函数**逐字复刻** `pi-runtime.mapEvent()` 的对应分支 ——
 * 守卫必须量「生产喂进来的东西」，不是「我们希望它长什么样」。
 * ──────────────────────────────────────────────────────────────────── */

/**
 * `mapEvent()` 对 **assistant 的 `message_end`** 的产出。
 *
 * 源码分支（`pi-runtime.ts` 的 `if (t === 'message_end')`）：
 * - `role !== 'assistant'` ⇒ `{type:'unknown', payload:{event:e}}`
 * - `role === 'assistant'` ⇒ plan 039 静默丢弃分支
 *   ⇒ `{type:'unknown', timestamp, payload:{event:e, __plan039_silent_drop:true}}`
 */
function mappedMessageEnd(raw: Record<string, unknown>): AssistantFailureEventLike {
  return {
    type: 'unknown',
    timestamp: '2026-11-12T09:20:48.116Z',
    payload: { event: raw, __plan039_silent_drop: true },
  } as AssistantFailureEventLike;
}

/**
 * `mapEvent()` 对 **`compaction_end`** 的产出。
 *
 * `compaction_end` 不在 `mapEvent` 的任何专门分支里 ⇒ 落到兜底分支
 * ⇒ `{type:'unknown', timestamp, payload:{event:e}}`。
 */
function mappedCompactionEnd(raw: Record<string, unknown>): AssistantFailureEventLike {
  return {
    type: 'unknown',
    timestamp: '2026-11-12T09:20:48.116Z',
    payload: { event: raw },
  } as AssistantFailureEventLike;
}

/** 真机原始事件（2026-11-12T09:20:48.116Z，Jobs 会话）。 */
const REAL_RAW_MESSAGE_END = {
  type: 'message_end',
  message: {
    role: 'assistant',
    stopReason: 'length',
    usage: { input: 126_204, output: 1, totalTokens: 126_392 },
  },
};

/* ──────────────────────────────────────────────────────────────────────
 * G1 —— 映射后的事件必须能判出「输出被截断」
 * ──────────────────────────────────────────────────────────────────── */

describe('G1 — 生产真实形状（映射后的事件）必须能判出失败', () => {
  test('⭐ 映射后的 assistant message_end ⇒ 判出 truncated/context', () => {
    const events = [mappedMessageEnd(REAL_RAW_MESSAGE_END)];
    const failure = extractAssistantFailureFromEvents(events, CTX_WINDOW);
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('truncated');
    expect(failure!.cause).toBe('context');
    // ⭐ 文案必须说清「上下文写满」并给出**可行动**建议
    //   （旧行为是 success + 空串 ⇒ 用户看不到任何东西）。
    expect(failure!.message).toContain('上下文');
    expect(failure!.message).toContain('压缩会话');
  });

  test('⭐ 映射后的事件即使被包在 payload 里也能解包', () => {
    // 直接断言解包结果：原始事件的字段必须「胜出」。
    const unwrapped = unwrapRawEvent(mappedMessageEnd(REAL_RAW_MESSAGE_END));
    expect(unwrapped!.type).toBe('message_end');
    expect(unwrapped!.message?.role).toBe('assistant');
    expect(unwrapped!.message?.stopReason).toBe('length');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G2 —— 映射后的 compaction_end 必须能判出「恢复失败」
 * ──────────────────────────────────────────────────────────────────── */

describe('G2 — 映射后的 compaction_end 必须能判出「恢复失败」', () => {
  test('SDK 自己的恢复失败 ⇒ 报出死因', () => {
    const events = [
      mappedCompactionEnd({
        type: 'compaction_end',
        errorMessage:
          'Truncated response recovery failed after one compact-and-retry attempt.',
      }),
    ];
    const failure = extractAssistantFailureFromEvents(events, CTX_WINDOW);
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('error');
    expect(failure!.message).toContain('compact-and-retry');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G3 —— 原始形状仍然可用（向后兼容）
 * ──────────────────────────────────────────────────────────────────── */

describe('G3 — 原始形状仍然可用（向后兼容）', () => {
  test('原始 message_end 仍判得出 truncated', () => {
    const failure = extractAssistantFailureFromEvents([REAL_RAW_MESSAGE_END], CTX_WINDOW);
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('truncated');
  });

  test('原始 compaction_end 仍判得出 error', () => {
    const failure = extractAssistantFailureFromEvents(
      [
        {
          type: 'compaction_end',
          errorMessage: 'Truncated response recovery failed after one compact-and-retry attempt.',
        },
      ],
      CTX_WINDOW,
    );
    expect(failure).not.toBeNull();
    expect(failure!.kind).toBe('error');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G4 —— 源码守卫：`mapEvent` 必须保留原始事件
 *
 * ⭐ 为什么需要：G1/G2 复刻的是 `mapEvent` 的**当前**行为。
 * ⇒ 有人改了 `mapEvent`（比如把 `payload.event` 去掉），解包就会失效
 * ⇒ 这条守卫把「契约」钉在源码上（比复刻更早报警）。
 * ──────────────────────────────────────────────────────────────────── */

describe('G4 — mapEvent 必须把原始事件保留在 payload.event 里', () => {
  /**
   * ⭐ **精确**取出某个 `if (t === '…')` 分支的**大括号体**。
   *
   * ⚠️ 为什么不能用「往后取 N 个字符」：那样会把**后面的兜底分支**
   * （`{type:'unknown', payload:{event:e}}`）也圈进来 ⇒
   * 哪怕 `message_end` 分支已经**不再**保留原始事件，断言也会**假绿**
   * （ABAB M3 实测：窗口式断言在 M3 下 14 pass / 0 fail ⇒ 守卫恒绿）。
   */
  function branchBody(src: string, cond: string): string {
    const idx = src.indexOf(cond);
    if (idx === -1) return '';
    const open = src.indexOf('{', idx + cond.length);
    if (open === -1) return '';
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return src.slice(open, i + 1);
      }
    }
    return '';
  }

  /**
   * ⭐ 取出分支体里**深度为 1 的最后一个 `return` 语句**。
   *
   * ⚠️ 为什么不能只断言「分支里存在某个 `payload: { event: … }`」：
   * `message_end` 分支里有**两个** return ——
   * ① `role !== 'assistant'` 的提前 return（也带 `payload.event`）
   * ② 分支末尾 assistant 路径的最终 return（**这才是契约所在**）
   * ⇒ 只断言「存在」会被 ① 顶住 ⇒ 变异 ② 时守卫**恒绿**（ABAB M3 实测）。
   */
  function lastReturnOf(branch: string): string {
    const body = branch.slice(1, -1); // 去掉外层大括号
    let depth = 0;
    let last = '';
    let i = 0;
    while (i < body.length) {
      const c = body[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (depth === 0 && body.startsWith('return', i)) {
        // 找到这个 return 语句的结尾（分号或换行）
        let j = i;
        while (j < body.length && body[j] !== ';' && body[j] !== '\n') j++;
        last = body.slice(i, j);
        i = j;
        continue;
      }
      i++;
    }
    return last;
  }

  test('⭐ message_end 分支的【最终 return】必须把原始事件放进 payload.event', () => {
    const src = stripComments(readSource('pi-runtime.ts'));
    const body = branchBody(src, "if (t === 'message_end')");
    expect(body.length).toBeGreaterThan(0);
    const lastReturn = lastReturnOf(body);
    expect(lastReturn.length).toBeGreaterThan(0);
    // ⭐ 语义契约：assistant 路径的最终产出必须带 `event:`（原始事件）。
    expect(lastReturn).toMatch(/payload:\s*\{[^}]*\bevent\s*:/);
  });

  test('⭐ 兜底分支（compaction_end 走这里）必须产出 payload.event', () => {
    const src = stripComments(readSource('pi-runtime.ts'));
    expect(src).toContain("return { type: 'unknown', timestamp, payload: { event: e } }");
  });

  test('⭐ 解包必须发生在判定之前（不许判据照旧、只加个摆设函数）', () => {
    const src = stripComments(readSource('assistant-failure.ts'));
    const unwrapIdx = src.indexOf('unwrapRawEvent(e)');
    const judgeIdx = src.indexOf("e?.type !== 'message_end'");
    expect(unwrapIdx).toBeGreaterThan(-1);
    expect(judgeIdx).toBeGreaterThan(-1);
    expect(unwrapIdx).toBeLessThan(judgeIdx);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G5 —— 端到端语义：「空回复」必须变成失败
 *
 * ⭐ 这条守卫把 fix-25 的老断言**翻过来**：
 * 老断言说「读 messages 会漏报」是对的；本条说的是
 * 「**读事件流必须报得出来**」—— 且**用生产真实形状**。
 * ──────────────────────────────────────────────────────────────────── */

describe('G5 — 空回复必须变成失败，不是 success + 空串', () => {
  test('⭐ 旧路径仍漏报（SDK 的 context_edit 抹掉了证据）', () => {
    // 只有上一条**健康** assistant 留在 messages 里 ⇒ 读 messages 判不出。
    const projectedMessages = [
      { role: 'assistant', stopReason: 'stop', usage: { output: 500 } },
    ];
    expect(extractAssistantFailure(projectedMessages, CTX_WINDOW)).toBeNull();
  });

  test('⭐ 事件流（生产真实形状）必须报得出来', () => {
    const events = [mappedMessageEnd(REAL_RAW_MESSAGE_END)];
    const failure = extractAssistantFailureFromEvents(events, CTX_WINDOW);
    expect(failure).not.toBeNull();
    // ⭐ 终局语义：调用方据此回 `success:false` ⇒ 前端渲染「处理失败: …」
    //   ⇒ 用户**看得见**原因，而不是一个空气泡。
    expect(failure!.message.length).toBeGreaterThan(0);
    expect(failure!.cause).toBe('context');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G6 —— 解包不许误伤
 * ──────────────────────────────────────────────────────────────────── */

describe('G6 — 解包不许把任意 payload 误当事件', () => {
  test('payload 里没有像事件的东西 ⇒ 原样返回', () => {
    const e = { type: 'text', payload: { text: 'hello' } };
    expect(unwrapRawEvent(e)).toBe(e);
  });

  test('payload.event 不是对象 ⇒ 原样返回', () => {
    const e = { type: 'text', payload: { event: 'not-an-object' } };
    expect(unwrapRawEvent(e)).toBe(e);
  });

  test('payload.event 没有 type ⇒ 原样返回（不猜）', () => {
    const e = { type: 'text', payload: { event: { foo: 1 } } };
    expect(unwrapRawEvent(e)).toBe(e);
  });

  test('undefined / 空输入安全', () => {
    expect(unwrapRawEvent(undefined)).toBeUndefined();
  });
});
