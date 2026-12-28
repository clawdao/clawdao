/**
 * sidecar → 客户端 的**事件类型契约守卫**（clawdao plan 065 Δ142）。
 *
 * ── 它补的是一个「方向反了」的洞 ────────────────────────────────────
 * `ceoSessionEvents.test.ts` 有一条「union 在 `type` 上穷尽」的守卫。
 * 但它管的方向是**下游**：新增一个 `CeoSessionEvent` variant 时，
 * 消费方的 `switch` 会因 `never` 臂编译失败。
 *
 * ⭐ 它**不管**另一个方向：**sidecar 发出的事件类型，有没有对应的 variant**。
 * `mapRawEventToCeoSessionEvent()` 有一个兜底分支，所以「多出来的事件」
 * 不会触发任何编译错误 —— 它只是**静默地被丢掉**。
 *
 * Δ141 的实测结论：sidecar 7 种事件里，客户端只处理 6 种，
 * **唯一没处理的是 `thinking`** ⇒ 推理内容在活路径上到不了界面。
 *
 * ── 为什么这条测试能成立 ────────────────────────────────────────────
 * sidecar 就在**本仓内**（`src-tauri/resources/embedded/agent-server/`），
 * 所以客户端测试可以直接读它的源码 —— 不需要跨仓共享真源。
 *
 * ⭐ 守卫形状沿用 Δ140/Δ141 已验证的那一套：
 *   读源码 → 抽出集合 → 断言集合成员被下游覆盖。
 *   并且带**下溢检测**（抽取数必须等于出现次数）——
 *   Δ141 证明扫描器会「安静地少抽」，而少抽会让这条守卫变成空断言。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const SIDECAR_RUNTIME = resolve(
  __dirname,
  '../../../../../clawdao/src/server/pi-runtime.ts',
);
const CEO_SERVICE = resolve(__dirname, '../../../stage/services/ceo-chat-service.ts');

/**
 * 剥注释统一走公共件 `test-utils/stripSourceComments`（状态机版）——
 * 本文件原先有一份自己的副本，与另两份正则实现语义不同（会在字符串里的
 * `//` 处误截断）。收敛到一份，见该模块文件头的「为什么必须是状态机」。
 *
 * 去掉注释，保留字符串字面量里的 `//` 与 `/*`。
 *
 * ⭐ 两份被扫描的文件里都有**注释引用**了事件类型字符串
 *   （例如「之前期望一个 `content` block 形状」那段），
 *   不剥注释就会被当成代码读出来。
 */

/** sidecar `mapEvent()` 会发出的事件类型。 */
function readSidecarEmittedTypes(): { types: string[]; occurrences: number } {
  // ⚠️ 必须先断言存在：路径写错时 `readFileSync` 抛 ENOENT，
  //   症状是**整个 suite 变成「no tests」**而不是一条干净的断言失败
  //   （Δ141 的 barrel 那次也是这个症状形态）。
  expect(existsSync(SIDECAR_RUNTIME), `sidecar 源文件不存在：${SIDECAR_RUNTIME}`).toBe(true);
  const src = stripComments(readFileSync(SIDECAR_RUNTIME, 'utf8'));
  const start = src.indexOf('export function mapEvent(');
  expect(start, '在 sidecar pi-runtime.ts 里找不到 mapEvent —— 换实现了吗？'
    + '本文件的扫描逻辑需要跟着改，否则下面全是空断言').toBeGreaterThan(-1);
  // 截到下一个顶层 export，避免把别的函数里的 type 也算进来。
  const rest = src.slice(start);
  const next = rest.indexOf('\nexport ', 10);
  const body = next > 0 ? rest.slice(0, next) : rest;

  // ⭐ 下溢检测的正确不变式是 **emit 位点数 == 严格匹配数**，
  //   **不是**「去重后的类型数 == 出现次数」（去重必然更小，第一版就是这么写错的，
  //   而它当场把自己抓红了）。
  //   两个模式必须**不同**：位点模式不含字符类、严格模式含 `[a-z_.]+` ——
  //   字符类一旦太窄（例如漏了数字），严格匹配数就会少，断言立刻红。
  //
  // ⭐⭐ v1.0.34 / plan 081 —— 字符类**加了 `.`**：
  //   侧写新增了 `session.turn_end`（**带点**的事件类型名）。
  //   若字符类不含 `.`，严格匹配数会少 1 ⇒ 「下溢检测」立刻红 ——
  //   那正是这条守卫**设计出来要抓**的情形（扫描器漏抽 ⇒ 断言变空）。
  //   ⇒ 修的是**扫描器**（放宽字符类），不是把断言改松。
  const emitSites = (body.match(/return \{ type: '/g) || []).length;
  const types: string[] = [];
  let strictMatches = 0;
  for (const m of body.matchAll(/return \{ type: '([a-z_.]+)'/g)) {
    strictMatches += 1;
    if (!types.includes(m[1])) types.push(m[1]);
  }
  return { types, occurrences: emitSites, strictMatches };
}

/** 客户端 `mapRawEventToCeoSessionEvent()` 显式处理的 case。 */
function readClientHandledTypes(): { types: string[]; occurrences: number } {
  expect(existsSync(CEO_SERVICE), `客户端源文件不存在：${CEO_SERVICE}`).toBe(true);
  const src = stripComments(readFileSync(CEO_SERVICE, 'utf8'));
  const start = src.indexOf('function mapRawEventToCeoSessionEvent(');
  expect(start, '在 ceo-chat-service.ts 里找不到 mapRawEventToCeoSessionEvent').toBeGreaterThan(-1);
  const rest = src.slice(start);
  const next = rest.indexOf('\nfunction ', 10);
  const body = next > 0 ? rest.slice(0, next) : rest;

  const emitSites = (body.match(/case '/g) || []).length;
  const types: string[] = [];
  let strictMatches = 0;
  // ⭐ 字符类含 `.` —— 见上面「plan 081」那段说明：
  //   `case 'session.turn_end':` 带点 ⇒ 字符类不含 `.` 时会漏抽 ⇒
  //   下溢检测立刻红（这是**设计如此**的报警，不是误报）。
  for (const m of body.matchAll(/case '([a-z_.]+)':/g)) {
    strictMatches += 1;
    if (!types.includes(m[1])) types.push(m[1]);
  }
  return { types, occurrences: emitSites, strictMatches };
}

/**
 * sidecar 发了、客户端**刻意不处理**的类型。
 *
 * ⭐ 留空清单比没有清单好：它逼你把「不处理」记成一个**决定**，
 * 而不是「忘了」—— 否则这个洞会一直隐形，而它正是 Δ141 差点漏掉的那类。
 *
 * ── 2026-10-30 / fix-44：这份清单**从 1 条变成 0 条**（决定反转）──────
 *
 * 原来登记着 `thinking`，理由是「统一 slice 已有 pushThinkingDelta，
 * legacy 再实现一份 = §10 重复；推理呈现应当随统一 slice 的迁移一起接上」。
 *
 * ⭐⭐ **那条理由的前提不成立了**，反转原因三条：
 *   ① 统一 slice（`chatSession`）受 `CLAWDAO_CHAT_UNIFIED=1` 控制、
 *      **默认关闭**、且 `services/chat/processUserInput.ts` 在生产里
 *      **没有任何调用方** ⇒ 「随迁移一起接」不是计划，是**指望**
 *      ⇒ 按旧决定执行 = 这个功能**永远不发货**。
 *   ② 用户 2026-10-30 明确要求：「执行过程与重启后的结果一致起来」
 *      ⇒ 思考内容**必须现在**就可见，不能等一次尚未启动的迁移。
 *   ③ §10 的顾虑（同一功能两套实现）**已被真正解决**，不是被绕过：
 *      累加规则现在住在**唯一**的纯函数 `services/chat/liveThinking.ts`，
 *      **两个 slice 都调用它**（legacy 的 `applyLiveEvent` 与统一 slice 的
 *      `pushThinkingDelta`）⇒ 一份实现、两个消费者
 *      —— 与 plan 077 的 exec-summary 同款做法。
 *
 * ⚠️ 本清单现在**故意为空**：留着一个空对象，是为了让下一个人看见
 *   「这里曾经登记过一条，2026-10-30 反转了」这段历史，
 *   而不是以为这个位置从来没人用过。
 */
const DELIBERATELY_UNMAPPED: Record<string, string> = {};

/**
 * ⭐ v1.0.33 / fix-44 —— **反向钉死**：`thinking` 必须被处理。
 *
 * 清单空了以后，「没人处理 thinking」这件事就没有守卫管了
 * ⇒ 这里补一条**正面**断言：一旦有人把 `case 'thinking'` 删掉
 * （= 思考内容又变回不可见），本文件会立刻红。
 */
const MUST_BE_HANDLED: string[] = ['thinking'];

describe('sidecar → 客户端 事件类型契约（Δ142）', () => {
  // 惰性读取：先让「前提」测试跑完，路径写错时得到的是**它**的断言失败，
  // 而不是后面每条测试都炸在 ENOENT 上。
  let sidecar = { types: [] as string[], occurrences: 0, strictMatches: 0 };
  let client = { types: [] as string[], occurrences: 0, strictMatches: 0 };
  let loaded = false;
  const load = () => {
    if (loaded) return;
    sidecar = readSidecarEmittedTypes();
    client = readClientHandledTypes();
    loaded = true;
  };

  it('前提：sidecar 源文件在本仓内（否则这条守卫是假的）', () => {
    expect(existsSync(SIDECAR_RUNTIME), `找不到 ${SIDECAR_RUNTIME}`).toBe(true);
  });

  it('⚠️ 自证：两边都真的抽到了东西，且**没有下溢**', () => {
    load();
    // 只写「抽到了 ≥1」防不住漏抽 —— Δ141 的 P2 变异证明扫描器会安静地少抽。
    expect(sidecar.types.length, 'sidecar 事件类型抽得太少，扫描逻辑八成坏了')
      .toBeGreaterThanOrEqual(4);
    expect(client.types.length, '客户端 case 抽得太少，扫描逻辑八成坏了')
      .toBeGreaterThanOrEqual(4);
    // 注意这里比的是 **strictMatches**（含重复），**不是**去重后的 types.length。
    expect(sidecar.strictMatches, `源码里有 ${sidecar.occurrences} 个事件 emit 位点，`
      + `但只匹配上 ${sidecar.strictMatches} 个 ⇒ 字符类太窄，扫描器漏抽了，`
      + '下面那条「都被处理或登记」就是空断言')
      .toBe(sidecar.occurrences);
    expect(client.strictMatches, `源码里有 ${client.occurrences} 个 case 位点，`
      + `但只匹配上 ${client.strictMatches} 个 ⇒ 字符类太窄，扫描器漏抽了`)
      .toBe(client.occurrences);
  });

  it('⚠️ 破坏点：sidecar 发的每个事件都必须要么被处理、要么被显式登记', () => {
    load();
    const unhandled = sidecar.types.filter(
      t => !client.types.includes(t) && !(t in DELIBERATELY_UNMAPPED),
    );
    expect(
      unhandled,
      `sidecar 会发出但客户端既没处理、也没登记的事件：${JSON.stringify(unhandled)}`
      + ' ⇒ 它们会落进兜底分支被**静默丢弃**。要么加 case，要么写进'
      + ' DELIBERATELY_UNMAPPED 并说明理由。',
    ).toEqual([]);
  });

  it('刻意不登记的事件，不得偷偷出现在处理列表里', () => {
    load();
    // 反向：登记了「不处理」却其实处理了，说明登记过期了。
    for (const code of Object.keys(DELIBERATELY_UNMAPPED)) {
      expect(client.types, `${code} 已被处理 ⇒ 本文件的「刻意不登记」说法过期了`)
        .not.toContain(code);
    }
  });

  it('⭐ v1.0.33 / fix-44：必须被处理的事件，不得悄悄退回「静默丢弃」', () => {
    load();
    // ⭐ 正面钉死：`thinking` 一旦没有 case，就又变回「界面看不到模型在想什么」
    //   （用户 2026-10-30 的原话：「执行过程中，看到的信息什么都没有」）。
    for (const code of MUST_BE_HANDLED) {
      expect(client.types, `${code} 必须被客户端处理（fix-44）⇒ 它落进兜底分支就等于`
        + '「静默丢弃」＝ 思考内容在界面上不可见').toContain(code);
    }
  });

  it('「刻意不登记」必须写明理由 —— 空理由会让下一个人以为可以随便加', () => {
    load();
    for (const [ code, why ] of Object.entries(DELIBERATELY_UNMAPPED)) {
      expect(why, `${code} 缺理由`).toBeTruthy();
      expect(why.length, `${code} 的理由太短`).toBeGreaterThan(20);
    }
  });
});
