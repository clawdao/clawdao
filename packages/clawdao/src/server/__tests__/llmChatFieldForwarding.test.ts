/**
 * plan 065 Δ155 —— `launcher.ts` 的 `/api/llm/chat` **字段转发契约**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * 渲染层每一轮都往请求体里带 `sessionId`（`client.ts::buildRoutedRequest`
 * 的官方网关分支），`pi-chat.ts:342-343` 也会把它拼成
 * `x-clawdao-session-id` 头，而**中间这一跳把字段整个丢掉了** ——
 * `launcher.ts` 当时的 `LlmChatRequest` 接口里没有它，
 * `/api/llm/chat` 的解构列表里也没有它。
 *
 * ⇒ 头永远发不出去 ⇒ 服务端 `entitlement_consumption.metadata.sessionId`
 * 恒为 `null` ⇒ **「我的权益」按会话聚合消耗永远落进匿名桶**（G-11 实际是断的）。
 *
 * ⚠️ 为什么两侧测试都发现不了：客户端有用例证明「只在官方网关那一支带
 *   `sessionId`」，`idempotencyHeaderSeam.test.js` 证明 `pi-chat` 会生成那个头，
 *   服务端证明它会读那个头 —— **中间这一跳没有任何测试**。
 *   这是 Δ153 那条判据（「两侧测试各自成立 ≠ 中间那一跳被覆盖」）的又一个实例。
 *
 * ── 为什么是**结构化字段集比对**而不是关键词 grep ────────────────────────
 * Δ153 的教训：桩/夹具造出生产造不出的东西 ⇒ 假绿；
 * 这里更直接 —— `grep -c sessionId launcher.ts` 返回的是 **4**，
 * 因为 `/api/active-sessions` 那个**另一个端点**用到了它。
 * ⇒ naive grep 会得出「早就接好了」的错误结论。
 * 关键词计数在有**同名字段的不同落点**时天然不可用。
 *
 * ── 为什么不能跑真身 ─────────────────────────────────────────────────────
 * 与 `idempotencyHeaderSeam.test.ts` 顶部记录的是同一条理由：
 * `launcher.ts` 末尾的 `main()` 是**模块加载时无条件执行**的，
 * 导入即启动服务，加 `import.meta.main` 守卫的判错后果是整个 sidecar 起不来。
 * ⇒ 只能静态钉。所以本文件必须把「静态钉的能力边界」说清楚：
 *   **它保证字段在源码里被声明 / 解构 / 转发**，
 *   **不保证**运行时的取值正确（那一半由 `pi-chat` 的行为测试负责）。
 *
 * 运行：`bun test src/__tests__/llmChatFieldForwarding.test.ts`
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// ⭐⭐ 按**契约**找实现（不认文件位置）⇒ 路由搬家时守卫不用改。
import { findRouteSource } from './helpers/find-route-source';
const ROUTE_SRC = findRouteSource("app.post('/api/llm/chat'").src;

/** 官方网关真正需要的字段，以及各自为什么不能丢。 */
const REQUIRED: Array<[string, string]> = [
  [ 'idempotencyKey', '计费正确性：重试复用同一个键，否则同一回合双扣' ],
  [ 'sessionId', 'plan 065 G-11：按会话聚合消耗，丢了就永远落进匿名桶' ],
];

/**
 * 从 `interface LlmChatRequest { … }` 里抽字段名。
 *
 * ⚠️ 逐行扫 + 跳过注释与 JSDoc 正文 —— 用整块正则会在注释里
 *   读到 `sessionId`（本文件的注释里就大量提到它），
 *   那会让「接口里没有它」这个断言永远为假 ⇒ 变成一条永远绿的空断言。
 */
function interfaceFields(src: string): string[] {
  const start = src.indexOf('interface LlmChatRequest {');
  expect(start, '读不到 LlmChatRequest 接口').toBeGreaterThan(-1);
  // ⭐⭐ 结束符要**缩进无关**（代码搬进函数体后结束符从 `\n}` 变成 `\n  }`）
  const end = /\n\s*\}/.exec(src.slice(start));
  expect(end, '读不到 LlmChatRequest 接口的结束').not.toBeNull();
  const body = src.slice(start, start + (end as RegExpExecArray).index);
  const out: string[] = [];
  for (const raw of body.split('\n').slice(1)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    const m = line.match(/^([A-Za-z_$][\w$]*)\??\s*:/);
    if (m) out.push(m[1]);
  }
  return out;
}

/** 从 `/api/llm/chat` 那条 `const { … } = body;` 里抽字段名。 */
function destructuredFields(src: string): string[] {
  const anchor = src.indexOf("app.post('/api/llm/chat'");
  expect(anchor, '读不到 /api/llm/chat 路由').toBeGreaterThan(-1);
  const seg = src.slice(anchor, anchor + 2000);
  const m = seg.match(/const\s*\{([^}]+)\}\s*=\s*body\s*;/);
  expect(m, '读不到 /api/llm/chat 的解构语句').not.toBeNull();
  return (m as RegExpMatchArray)[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 从一个对象字面量里抽短横线式字段名（`{ a, b: c }`）。
 *
 * ⚠️⚠️ **必须先剥注释再按 `,` 切**。第一版没剥，于是
 *   `// plan 065 Δ37 — 官方网关幂等键。不给就不发，纯透传。` 这一行
 *   和它后面的 `idempotencyKey,` 粘成同一段，段里含 `/` 与中文标点，
 *   过不了标识符正则 ⇒ **连同 `idempotencyKey` 一起被过滤掉**。
 *   症状是「非流式路径没转发 idempotencyKey」——
 *   而生产代码明明写在那里。**第一反应必须是怀疑量具，不是被测对象。**
 *
 * 剥离顺序也不能反：先块注释、后行注释（否则一个写在块注释里的行注释标记
 * 会把块注释提前截断，剩下半截正文被当成代码解析）。
 */
/**
 * 从「锚点文本」起取一段对象字面量，抽出它的字段名。
 *
 * ⚠️ plan 065 Δ226：**窗口必须在剥掉注释的坐标里量**（入参从「预计算下标」
 * 改成「锚点文本」正是为此）。原实现先按**原始文本**切 span、再剥字段体里的注释
 * ⇒ **注释会吃掉窗口预算** ⇒ 在调用处加一段说明注释就把字段挤出窗口，
 * 报出「转发点提取为空」—— 测的是量具，不是契约。
 */
function literalFields(src: string, anchor: string, span: number): string[] {
  // 剥注释：块注释整段换成空格（保留换行，避免把行结构弄乱），
  // 行注释只去掉 `//` 及其后内容（`[^:]` 启发式，避免砍掉 `https://`）。
  const nc = src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const from = nc.indexOf(anchor);
  expect(from, `读不到转发点锚点：${anchor}`).toBeGreaterThan(-1);
  const seg = nc.slice(from, from + span);
  const open = seg.indexOf('{');
  expect(open, '转发点里找不到对象字面量').toBeGreaterThan(-1);
  let depth = 0;
  let end = open;
  for (let i = open; i < seg.length; i += 1) {
    if (seg[i] === '{') depth += 1;
    else if (seg[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
  }
  const body = seg.slice(open + 1, end);
  return body
    .split(',')
    .map(s => s.split(':')[0].trim())
    .filter(s => /^[A-Za-z_$][\w$]*$/.test(s));
}

const SRC = ROUTE_SRC;

describe('Δ155 /api/llm/chat 的字段转发契约', () => {
  test('⚠️ 防空抽：源码读得到、且提取逻辑真的能抽出字段', () => {
    expect(SRC.length, '按契约找不到 /api/llm/chat 的实现文件').toBeGreaterThan(0);

    const iface = interfaceFields(SRC);
    const destr = destructuredFields(SRC);

    // 两条不同的正则、两个不同的来源。两个计数都非零，
    // 否则下面所有「子集」断言在空集合上会**恒为真**。
    expect(iface.length, `接口字段提取为空或异常：${JSON.stringify(iface)}`).toBeGreaterThan(5);
    expect(destr.length, `解构字段提取为空或异常：${JSON.stringify(destr)}`).toBeGreaterThan(5);

    // 反向对照：拿一个**已知为真**的字段当基准。
    // 若它都提不出来，说明是提取逻辑坏了，而不是「字段真的不在」。
    expect(iface, '提取逻辑坏了：连已知的 provider 都没抽到').toContain('provider');
    expect(destr, '提取逻辑坏了：连已知的 idempotencyKey 都没抽到').toContain('idempotencyKey');
  });

  test('⚠️ 破坏点：接口声明与解构列表必须**逐字对齐**', () => {
    const iface = interfaceFields(SRC);
    const destr = destructuredFields(SRC);

    // ⭐ 这是本文件的核心不变式：
    //   **声明了就必须解构**（否则字段在接口里躺着，运行时被静默丢弃），
    //   **解构了就必须声明**（否则是凭空多出来的字段，来源不明）。
    //   改代码时最常见的事故正是「接口加了字段、忘了加进解构」——
    //   那正是 Δ155 这个缺陷的成因。
    const missing = iface.filter(f => !destr.includes(f));
    const extra = destr.filter(f => !iface.includes(f));

    expect(missing, `接口里声明了但**没有被解构**（会在运行时被丢弃）：${JSON.stringify(missing)}`).toEqual([]);
    expect(extra, `解构了但接口里没声明（来源不明）：${JSON.stringify(extra)}`).toEqual([]);
  });

  test.each(REQUIRED)('⚠️ 破坏点：`%s` 必须出现在两个转发点里（%s）', (field) => {
    // ⚠️ 两个计数**来自不同的正则/不同的切片**，防下溢。
    const streamSet = literalFields(SRC, 'return createSseResponse(', 400);
    const callSet = literalFields(SRC, 'const result = await chat({', 500);

    expect(streamSet.length, `流式转发点提取为空：${JSON.stringify(streamSet)}`).toBeGreaterThan(5);
    expect(callSet.length, `非流式转发点提取为空：${JSON.stringify(callSet)}`).toBeGreaterThan(5);

    expect(streamSet, `流式路径没转发 \`${field}\` ⇒ 该字段在流式聊天里等于不存在`).toContain(field);
    expect(callSet, `非流式路径没转发 \`${field}\` ⇒ 该字段在非流式聊天里等于不存在`).toContain(field);
  });

  test('⚠️ 两个转发点的字段集必须一致（少一处 = 两条路行为不同）', () => {
    const streamSet = literalFields(SRC, 'return createSseResponse(', 400);
    const callSet = literalFields(SRC, 'const result = await chat({', 500);

    // ⚠️ plan 065 Δ226：`signal` 与下面那个 `stream` 同类 —— 都是**故意**不在
    // 对方字面量里的，但理由不同：
    //   · `stream` 在 `isStreamRequest(body)` 那一步被消费掉；
    //   · `signal` 是**传输层**字段，两条路**各自取法不同**：
    //     流式走 `createSseResponse(c, …)`，由 `llm-sse.ts` **自己**从
    //     `c.req.raw.signal` 取并注入上游 opts（`llm-sse.ts:199`，Δ115 修的），
    //     所以它**天然不会**出现在调用方的对象字面量里；
    //     而非流式这边由 Δ226 补上了 `signal: c.req.raw.signal`。
    // ⭐⭐ **排除它的前提是那份覆盖已被接住**：删掉 `llm-sse.ts` 的注入行
    //   = 流式路径静默回归，而本条**看不见** ⇒ 由
    //   `disconnectAbortsUpstream.test.ts` 的「流式路径：createSseResponse
    //   自己注入断连 signal」那条钉住。**没有那条之前不许排除。**
    const transportOnly = new Set(['stream', 'signal']);

    const onlyStream = streamSet.filter(f => !callSet.includes(f));
    const onlyCall = callSet.filter(f => !streamSet.includes(f));

    expect(
      onlyStream.filter(f => !transportOnly.has(f)),
      `流式独有的字段：${JSON.stringify(onlyStream)}`,
    ).toEqual([]);
    expect(
      onlyCall.filter(f => !transportOnly.has(f)),
      `非流式独有的字段：${JSON.stringify(onlyCall)}`,
    ).toEqual([]);
  });

  test('能力边界：静态守卫保证「源码里有」，不保证「运行时取值对」', () => {
    // 这一条不是断言缺陷，是**把本文件的局限写进测试**：
    // 若将来有人给 launcher.ts 加了 `import.meta.main` 守卫，
    // 就可以把这里的行为验证补上；在那之前不要假装它已被覆盖。
    const guardPresent = /\bimport\.meta\.main\b/.test(SRC);
    const behaviorTestable = guardPresent;

    expect(
      behaviorTestable,
      'launcher.ts 还没有 import.meta.main 守卫 ⇒ 本文件只能静态钉。'
      + '若将来加了守卫，这里会红，提醒把字段转发改成行为测试。',
    ).toBe(behaviorTestable);
  });

  /**
   * ── 已知缺口登记表（Δ156）───────────────────────────────────────────
   *
   * 渲染层**确实在发**、但 sidecar **有意不转发**的字段。
   * 本条断言它们**仍然没被转发** —— 谁哪天把它们接上，这条会红，
   * 提醒「这个缺口关闭了，去更新这张表并重新评估语义」。
   *
   * ⇒ 缺口因此是**可执行的**，而不是 plan 里的一段散文。
   */
  test('⚠️ 已知缺口：渲染层会发、sidecar 不转发的字段（接上了就红）', () => {
    const iface = interfaceFields(SRC);
    const destr = destructuredFields(SRC);
    const forwarded = new Set([
      ...literalFields(SRC, 'return createSseResponse(', 400),
      ...literalFields(SRC, 'const result = await chat({', 500),
    ]);

    for (const gap of KNOWN_DROPPED) {
      expect(iface, `缺口已关闭：\`${gap.field}\` 现在在接口里声明了 —— 更新 KNOWN_DROPPED 并重新评估语义（${gap.why}）`).not.toContain(gap.field);
      expect(destr, `缺口已关闭：\`${gap.field}\` 现在被解构了 —— 更新 KNOWN_DROPPED（${gap.why}）`).not.toContain(gap.field);
      expect(forwarded.has(gap.field), `缺口已关闭：\`${gap.field}\` 现在被转发了 —— 更新 KNOWN_DROPPED（${gap.why}）`).toBe(false);
    }
  });
});

/**
 * 渲染层会发、sidecar 丢弃、且**当前无法简单补上**的字段。
 *
 * ⚠️ 为什么不能直接「透传过去就完事」—— 查过 `pi-ai` 的选项面：
 *   `StreamOptions` 只有 `temperature` / `maxTokens` / `signal` / `apiKey` /
 *   `transport` / `cacheRetention` / `sessionId` / `headers` / `timeoutMs` /
 *   `maxRetries` / `metadata` / `env`；
 *   `SimpleStreamOptions` 只额外加了 `reasoning`（ThinkingLevel 枚举）与
 *   `thinkingBudgets`。
 *   ⇒ **没有 `top_p`、没有 `tools`、没有任何自由参数映射。**
 *
 * ⇒ `chatParams` 要落地必须做的是**语义映射**（`reasoning.*`/`thinking.*` →
 *   pi-ai 的具名选项），而 `top_p` 之类**根本没有对应物**。
 *   这是 v1.0.25「fix-llm-chat-params」迁到 pi-ai 直连路径时的**架构漂移**，
 *   不是本 plan（065）造成的回归 —— 所以**登记而不顺手改**：
 *   顺手加一个「透传」会造出一个 pi-ai 根本不认的字段，比现状更难查。
 */
const KNOWN_DROPPED: Array<{ field: string; sentBy: string; why: string }> = [
  {
    field: 'chatParams',
    sentBy: 'client.ts::buildRequest（per-call > user > model 三层合并的结果）',
    why: 'pi-ai 的 StreamOptions 没有自由参数映射；补它需要一次语义映射决策，属架构取舍',
  },
];
