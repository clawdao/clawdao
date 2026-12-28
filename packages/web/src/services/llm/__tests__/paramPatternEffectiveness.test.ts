/**
 * plan 065 Δ185 —— **每条自适应重试 pattern 的「修法」必须真的改到对端读到的东西**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `CHAT_PARAM_ERROR_PATTERNS` 的 6 条 pattern 里有 3 条的 `adjust` 改的键
 * （`reasoning.effort` / `thinking.budget_tokens` / `tools`+`tool_choice`）
 * **在 `/api/llm/chat` 上没有槽位** —— 侧车 `launcher.ts` 的 `LlmChatRequest`
 * 只声明并只解构 `temperature` / `maxTokens`（Δ181 已把它钉成守卫）。
 *
 * ⇒ 那 3 条的「调整后重试」对端读到的部分**逐字相同** ⇒ 必然再失败一次。
 * 实测（判别格：每条 pattern 一条能命中它的厂商报文）：
 *
 * | pattern | attempts | 整份 body | 侧车可见部分 |
 * |---|---|---|---|
 * | 0 temperature / 3 max_tokens / 5 context length | 3 | 不同 | **有变化** ✔ |
 * | 1 reasoning_effort / 2 thinking budget / 4 tool_calls | 3 | 不同 | ⭐**逐字相同** |
 *
 * ⭐⭐ **「整份 body 不同」正是虚假的安全感** —— 因为 `chatParams` 本身在
 * body 里，改它就改了字节。Δ180 的教训原样复发：*每跳看着都对，
 * 跨跳没变*。所以本文件的判据是「**对端解构的那几个字段**变没变」，
 * 而不是「body 变没变」。
 *
 * ── 修法 ────────────────────────────────────────────────────────────
 * 那 3 条改成 `adjust: () => null` —— `ChatParamErrorAction` 契约里本就写着
 * 「Return `null` to abort retry」⇒ **改不动就别重发**，让用户立刻看到
 * 真实原因，而不是白跑 2 个来回之后看到同一个错。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { ProviderConfig } from '../catalog';
import { CHAT_PARAM_ERROR_PATTERNS, CHAT_PARAM_KEYS } from '../chatParams';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';
import { toWireBody } from '../retry';
import { findSidecarRouteSource } from '../../../__tests__/helpers/find-sidecar-route-source';

// ⭐⭐ 按**契约**找侧车实现（不认文件位置）⇒ 侧车路由搬家时守卫不用改。
const SIDECAR_LLM_ROUTE = findSidecarRouteSource("app.post('/api/llm/chat'");

/** 侧车**真正解构**的顶层字段（跨仓直读真实源码，不抄清单）。 */
function sidecarDestructured(): string[] {
  const src = SIDECAR_LLM_ROUTE.src;
  const at = src.indexOf("app.post('/api/llm/chat'");
  expect(at, 'sidecar 路由被改名/移动了 —— 先确认再改这条测试').toBeGreaterThan(-1);
  const seg = src.slice(at, at + 2000);
  const m = seg.match(/const\s*\{([^}]+)\}\s*=\s*body\s*;/);
  expect(m, '读不到 /api/llm/chat 的解构语句').not.toBeNull();
  return (m as RegExpMatchArray)[1]
    .split(',')
    .map(s => s.split(':')[0].trim())
    .filter(s => /^[A-Za-z_$][\w$]*$/.test(s));
}

/**
 * 每条 pattern 一条能命中它的厂商报文。
 * ⚠️ 这些是**测试夹具**，不是从真机抓来的报文（真机报文仍需真实环境，
 * 见 plan 的登记）。本文件只验「命中之后的行为」，不验「厂商会不会这么说」。
 */
const CASES: Array<{ label: string; text: string; chatParams: Record<string, unknown> }> = [
  { label: 'temperature', text: 'invalid temperature: must be 1', chatParams: { temperature: 0.3 } },
  { label: 'reasoning.effort', text: 'reasoning_effort is not supported for this model', chatParams: { 'reasoning.effort': 'high' } },
  { label: 'thinking.budget_tokens', text: 'thinking budget_tokens too large for this model', chatParams: { 'thinking.budget_tokens': 32000 } },
  { label: 'max_tokens', text: 'max_tokens is too large for this model', chatParams: { max_tokens: 200000 } },
  { label: 'tools', text: 'tool_calls not supported by this model', chatParams: { tools: [{ type: 'function' }] } },
  { label: 'context length', text: 'maximum context length is 8192 tokens', chatParams: { max_tokens: 4096 } },
];

const provider: ProviderConfig = {
  id: 'p', name: 'P', category: 'llm',
  baseUrl: 'https://x/v1', apiKey: 'k', models: ['m'], enabled: true,
};

/** 侧车**看得见**的请求体投影（Δ185 的判据核心）。 */
const seenBySidecar = (body: Record<string, unknown>, seen: string[]) =>
  JSON.stringify(seen.filter(k => k in body).sort().map(k => [k, body[k]]));

async function attemptsFor(text: string, chatParams: Record<string, unknown>) {
  fetchWithAuthMock.mockReset();
  fetchWithAuthMock.mockImplementation(async () => ({
    ok: false, status: 400, json: async () => ({}), text: async () => text,
  } as unknown as Response));
  try {
    await llmClient.chat({
      provider, model: 'm', messages: [{ role: 'user', content: 'hi' }], chatParams,
    } as never);
  } catch { /* 预期失败 */ }
  return fetchWithAuthMock.mock.calls.map(
    c => JSON.parse((c[1] as { body: string }).body) as Record<string, unknown>,
  );
}

beforeEach(() => fetchWithAuthMock.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('Δ185 pattern 的修法必须真的改到对端', () => {
  it('⚠️ 防空抽 + ⭐ 反向对照：夹具必须真的命中各自的 pattern', () => {
    expect(existsSync(SIDECAR_LLM_ROUTE.abs), `读不到侧车源码：${SIDECAR_LLM_ROUTE.abs}`).toBe(true);
    expect(CHAT_PARAM_ERROR_PATTERNS.length, 'pattern 数量变了，先确认再改这条测试')
      .toBeGreaterThanOrEqual(6);
    for (const c of CASES) {
      expect(
        CHAT_PARAM_ERROR_PATTERNS.filter(p => p.match.test(c.text)).length,
        `夹具「${c.label}」没命中任何 pattern ⇒ 本文件的相关断言会空跑`,
      ).toBe(1);
    }
  });

  it('⭐⭐ 判别格：每条 pattern 要么「对端读到的部分变了」，要么「只发一次」', async () => {
    const seen = sidecarDestructured();
    const offenders: string[] = [];

    for (const c of CASES) {
      const bodies = await attemptsFor(c.text, c.chatParams);
      expect(bodies.length, `夹具「${c.label}」一次请求都没发出`).toBeGreaterThanOrEqual(1);

      if (bodies.length === 1) continue; // 没重试 ⇒ 不可能有「空转的重试」

      const first = seenBySidecar(bodies[0], seen);
      const second = seenBySidecar(bodies[1], seen);
      if (first === second) {
        offenders.push(
          `${c.label}：发了 ${bodies.length} 次，但 attempt 1/2 的**侧车可见部分逐字相同** `
          + '⇒ adjust 改的键在这条路上没有槽位 ⇒ 白跑',
        );
      }
    }

    expect(
      offenders,
      `这些 pattern 的「调整后重试」对端读起来完全一样：\n  ${offenders.join('\n  ')}\n`
      + '修法：让 adjust 返回 null（契约里写好的 abort 路径），或给侧车补槽位',
    ).toEqual([]);
  });

  it('⭐ 反向对照：有效的 pattern 必须真的**重试且改变了请求**（不得全改成 abort）', async () => {
    // ⭐ 没有这条，上面那条可能被「把所有 pattern 都改成 null」轻易满足 ——
    //   那会让自适应重试整体失效（正是 Δ121 修的那个能力的反面）。
    const seen = sidecarDestructured();
    const effective = CASES.filter(c =>
      /temperature|max_tokens|context length/.test(c.label));
    expect(effective.length, '有效组变空了，先确认再改这条测试').toBeGreaterThanOrEqual(3);

    for (const c of effective) {
      const bodies = await attemptsFor(c.text, c.chatParams);
      expect(bodies.length, `${c.label}：有效的修法却没有重试`).toBeGreaterThan(1);
      expect(
        seenBySidecar(bodies[0], seen),
        `${c.label}：重试了，但侧车可见部分没变 ⇒ 这个 pattern 也已失效`,
      ).not.toBe(seenBySidecar(bodies[1], seen));
    }
  });

  it('⚠️ 破坏点：`adjust` 返回 null 的 pattern 必须在**第一次**失败后就停', async () => {
    // 行为证据（不只读源码）：「改不动就别重发」这条承诺必须看得见。
    const aborting = CASES.filter(c => /reasoning|thinking|tools/.test(c.label));
    expect(aborting.length, 'abort 组变空了，先确认再改这条测试').toBeGreaterThanOrEqual(3);
    for (const c of aborting) {
      const bodies = await attemptsFor(c.text, c.chatParams);
      expect(
        bodies.length,
        `${c.label}：adjust 已是 null（改不动）却发了 ${bodies.length} 次 ⇒ 白烧 `
        + `${bodies.length - 1} 个来回，用户最后看到的还是同一个错`,
      ).toBe(1);
    }
  });

  it('⚠️ 静态边界钉：每条 pattern 改完 params，**过 toWireBody 之后**侧车读到的必须变', () => {
    // ⚠️⚠️ Δ185 第一版这条红了 2 条，**但红的是本守卫的口径，不是生产代码** ——
    //   第一版把「sidecar 解构的键名」直接当成了「wire body 的键名」，
    //   于是报「max_tokens 改了无槽位的键」。而真相是：sidecar 解构的是顶层
    //   `temperature` / `maxTokens`，pattern 改的是 `chatParams.max_tokens`，
    //   中间隔着 **`toWireBody` 那一跳**（Δ181 加的派生）。
    //   ⭐ 与 Δ161 同族但方向相反：那次是「整份 body 不同 ≠ 对端读到的部分不同」，
    //     这次是「**对端读到的部分 ≠ 对端读到的那个键名**」。
    //   ⇒ 判据必须走完整条派生链：params → toWireBody → 侧车关心的字段。
    //
    // ⭐ 为什么与上面那条「判别格」不重复：那条是**真跑**（过 fetch mock），
    //   但它只覆盖 6 个夹具**准备过的**键；这条是纯函数全枚举，把
    //   `CHAT_PARAM_KEYS` 全部 18 个键都装上，凡是「改了没人看得见的键」
    //   （含「夹具没准备、adjust 却新加的键」）一律抓出来。
    const sidecarFields = sidecarDestructured();
    // ⚠️ 夹具值必须**类型正确**，不能一律填 'V'：缺陷版的
    // `thinking.budget_tokens` 调整写的是 `typeof x === 'number'` 分支，
    // 填 'V' 会让它整条不进 ⇒ 「它到底改没改」这件事被夹具本身遮住了
    // （与 Δ165「夹具掩护了缺陷」同族）。
    const rich: Record<string, unknown> = {
      temperature: 0.3,
      top_p: 0.9,
      top_k: 40,
      frequency_penalty: 0,
      presence_penalty: 0,
      seed: 7,
      max_tokens: 200000,
      stop_sequences: ['\n\n'],
      'reasoning.effort': 'high',
      'thinking.enabled': true,
      'thinking.budget_tokens': 32000,
      verbosity: 'low',
      tools: [{ type: 'function' }],
      tool_choice: 'auto',
      response_format: { type: 'json_object' },
      metadata: { a: 1 },
    };
    // 键表变宽时要提醒（防止上面这份手抄清单悄悄过期）
    expect(Object.keys(rich).sort(), 'CHAT_PARAM_KEYS 变宽了，先确认再改这条测试')
      .toEqual([...new Set([...Object.values(CHAT_PARAM_KEYS), 'temperature', 'max_tokens'])]
        .sort());

    /** params → wire body → 侧车真正会解构的那几个字段。 */
    const reachable = (params: Record<string, unknown>) => {
      const body = toWireBody({ chatParams: params } as never) as Record<string, unknown>;
      return JSON.stringify(
        sidecarFields.filter(k => k in body).sort().map(k => [k, body[k]]),
      );
    };

    const offenders: string[] = [];
    for (const p of CHAT_PARAM_ERROR_PATTERNS) {
      const out = p.adjust({ ...rich });
      if (out === null) continue; // 已中止重试的 pattern 合规（见上面那条行为钉）

      // ⭐ 改动集合必须取**并集**（`rich` 的键 ∪ `out` 的键）。
      //   第一版只遍历 `Object.keys(out)`，于是「delete 掉某个键」这种改动
      //   **根本不会出现在诊断里** —— 而那正是缺陷版的主要改法
      //   （删 reasoning.effort / 删 tools）⇒ 诊断报「什么都没改」，
      //   断言消息本身在说假话。判读者会据此以为 adjust 是 no-op。
      const keys = new Set([...Object.keys(rich), ...Object.keys(out)]);
      const touched = [...keys].filter(
        k => (k in out) !== (k in rich) || (k in out && rich[k] !== out[k]),
      );
      if (reachable(rich) === reachable(out)) {
        offenders.push(
          `「${p.describe}」改动了 ${touched.length ? `「${touched.join('」「')}」` : '（什么都没改）'}`
          + `，但过 toWireBody 之后侧车读到的部分逐字相同 ⇒ 重试是空转`,
        );
      }
    }
    expect(
      offenders,
      `这些 pattern 的调整到不了对端 ⇒ 重试是空转：\n  ${offenders.join('\n  ')}\n`
      + '修法：让 adjust 返回 null（契约里写好的 abort 路径），或给侧车补槽位',
    ).toEqual([]);
  });
});
