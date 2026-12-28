/**
 * plan 065 Δ186 —— **官方网关的流式错误分类能工作，这件事只靠一个巧合活着。**
 *
 * ── 取证结论（与最初假设相反，记录在此以免下一个人重走）─────────────────
 * 我原本假设「流式路径丢掉了 `code`」⇒ **被实测证伪**。
 *
 * 实测（真 SSE 帧 + 真 `client.streamChat` + 真 `resolveGatewayFailure`）：
 * ```
 * chunks      : ["你"]
 * thrown msg  : 402: {"message":"算力不足","type":"insufficient_quota","param":null,
 *                     "code":"daily_cap_reached","status":402}
 * resolve     : { isGuided: true, reason: 'daily-cap' }   ← 分类成功
 * ```
 *
 * 为什么能成：sidecar 流式取的 `finalEvent.error.errorMessage`
 * （`pi-chat.ts:402`）与它非流式取的 `err.message`（`pi-chat.ts:354`）
 * **在 pi-ai 内部是同一个表达式的产物** ——
 * `dist/api/openai-completions.js:389`
 *     output.errorMessage = formatProviderError(normalizeProviderError(error));
 * 而 `formatProviderError` 在无 prefix 时产出 `${status}: ${JSON.stringify(body)}`
 * ⇒ `code` 字面量**恰好**被卷进字符串，于是客户端那条 `message.includes(code)`
 * 的兜底快路径就能命中。
 *
 * ── 那缺陷在哪 ──────────────────────────────────────────────────────
 * ⭐⭐ **整条链没有任何一条测试钉住那个巧合**：
 *   · 客户端侧守卫只测 `extractErrorCode`（喂的是**自己构造**的串）；
 *   · Δ171 的 wire 测试测的是**解析器**；
 *   · ⭐ **没有任何一条测试跨越「pi-ai 流式 errorMessage → SSE error 帧 →
 *     client 抛的 Error → classifyGatewaySessionFailure」**。
 * ⇒ 若哪天 pi-ai 把流式那条改成只放人话摘要（一个 provider 换 formatter
 * 就够），**13 个码的快路径在主路径上同时失效，一条测试都不会红**。
 *
 * ⇒ 本文件把那个巧合变成「一旦不成立就红」。**这是守卫的第三种形态**
 * （前两种：防空抽、防下溢）。
 *
 * ⚠️ **两条守卫的分工必须说清，否则会误判其中一条「没用」**：
 *   · 「逐码判别格」测的是**链尾三跳**（SSE 帧 → Error → reason）——
 *     它用**自己构造**的 wire 串，⭐ **因此它抓不到那个巧合**
 *     （把 pi-ai 改成人话摘要，它照样全绿）。
 *   · 「源级那一跳」是**唯一**能抓住巧合的守卫。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { GATEWAY_ERROR_REASONS, resolveGatewayFailure } from '../llmSetupPrompt';
import { extractErrorCode } from '../retry';

// ⭐ plan 076 S1.1：核心主程序搬到 `packages/clawdao/`（原
//   `apps/desktop/src-tauri/resources/embedded/agent-server/`）。
//   从 `packages/web/src/services/llm/__tests__` 上溯 5 级到 `packages/`。
//
// ⭐ pi-ai 的 dist 路径**不能**再靠 `<服务目录>/node_modules/...` 拼：
//   核心主程序现在是 yarn workspace 成员，pi-ai 可能被 hoist 到**仓库根**的
//   node_modules ⇒ 改用**包解析**（走 pi-ai 的 exports 映射），与 hoisting 无关。
const AGENT_SERVER = path.resolve(
  __dirname, '../../../../../clawdao',
);
/**
 * 找某个 npm 包在磁盘上的目录 —— **向上找 node_modules**，与 hoisting 布局无关。
 *
 * ⭐ 为什么不用 `import.meta.resolve`：
 *   vitest 1.6 的 SSR 变换把 `import.meta` 换成了 `__vite_ssr_import_meta__`，
 *   它**没有** `resolve` 方法 ⇒ 直接调用会抛
 *   `TypeError: __vite_ssr_import_meta__.resolve is not a function`。
 *   （bun 侧那个同名守卫用的是 `import.meta.resolve`，因为 bun 支持。）
 * ⭐ 为什么不用 `require.resolve`：
 *   pi-ai 的 package.json `exports` 只声明了 `import` 条件，
 *   CJS 的 `require.resolve` 会因 `ERR_PACKAGE_PATH_NOT_EXPORTED` 失败。
 */
function findPackageDir(pkgName: string, from: string): string | undefined {
  let dir = from;
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, 'node_modules', pkgName);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

const PI_AI_PKG = findPackageDir('@earendil-works/pi-ai', __dirname);
const PI_AI = PI_AI_PKG
  ? path.join(PI_AI_PKG, 'dist/api/openai-completions.js')
  : path.join(__dirname, '<未找到 @earendil-works/pi-ai>');
const PI_CHAT = path.join(AGENT_SERVER, 'src/server/pi-chat.ts');

/** ⭐ 形状取自 Δ171 的**实测**（真 openai-completions 解析器 + 真 openai SDK），
 *  不是从 pi-ai 源码推的。守卫只验「命中之后的行为」，不验「厂商会不会这么说」。
 *
 * ⚠️⚠️ `message` 刻意用**中性英文**，不是中文：
 *   第一版硬编码「算力不足」，而那句话在 `classifyGatewaySessionFailure` 的
 *   **中文兜底正则**里映射到 `balance-exhausted` ⇒ 一旦结构化快路径失效（M65），
 *   兜底会抢先命中，于是**每个非额度码都被报成 `balance-exhausted`**。
 *   那不是被测行为，是夹具自己踩了另一条路（与 Δ165「夹具掩护了缺陷」同族，
 *   方向相反：那次是量具掩护了缺陷，这次是**夹具抢了别人的活**）。
 *   ⇒ 本条守卫只验「结构化码」那一路；中文兜底由分类器自己的守卫负责。
 *   （要验兜底就换中性 message，ⓘ 别把两件事塞进同一条断言。） */
const wireError = (code: string, status = 402) =>
  `${status}: {"message":"provider rejected the request","type":"${code}","param":null,"code":"${code}","status":${status}}`;

describe('Δ186 流式错误分类：那个巧合必须被钉住', () => {
  it('⚠️ 防空抽：码表取自源码而非抄，且必须非空', () => {
    const codes = Object.keys(GATEWAY_ERROR_REASONS);
    expect(codes.length, 'GATEWAY_ERROR_REASONS 变空了，先确认再改这条测试')
      .toBeGreaterThanOrEqual(8);
    for (const must of ['daily_cap_reached', 'insufficient_balance', 'invalid_api_key']) {
      expect(codes, `码表少了 ${must}`).toContain(must);
    }
    // ⭐ 防「夹具喂了码表外的值」：每个码自己映射到自己
    for (const [code, reason] of Object.entries(GATEWAY_ERROR_REASONS)) {
      expect(resolveGatewayFailure(wireError(code)).reason, `${code} 的 reason 不自洽`)
        .toBe(reason);
    }
  });

  it('⭐⭐ 源级那一跳：pi-ai 流式与非流式必须产出**同一个**错误串', () => {
    // ⭐ 这是**唯一**能抓住那个巧合的守卫。把 :389 改成纯人话摘要 ⇒ 这里红。
    expect(existsSync(PI_AI), `读不到 pi-ai 源码：${PI_AI}（装依赖了吗）`).toBe(true);
    const src = readFileSync(PI_AI, 'utf-8');
    expect(src.length, 'pi-ai 源码是空的').toBeGreaterThan(1000);

    // 流式的 catch 出口（HTTP 4xx/5xx 走这里）—— 官方网关的错误码就在这条路上。
    const streamCatch = src.match(
      /output\.errorMessage\s*=\s*([^;]+);/g,
    );
    expect(streamCatch, '读不到任何 `output.errorMessage = ...` 赋值 ⇒ 路径变了，先确认')
      .toBeTruthy();
    const assigns = (streamCatch as RegExpMatchArray).map(s => s.trim());
    // ⭐ 逐个赋值点断言（守卫粒度要比缺陷形态更细）：**每个**产出错误串的赋值
    // 都必须经过 provider error 归一化，否则它产出的串里没有 `code`。
    const normalized = assigns.filter(a => /formatProviderError\(\s*normalizeProviderError\(/.test(a));
    expect(normalized.length, '没有任何一个赋值点走 formatProviderError(normalizeProviderError(...))')
      .toBeGreaterThanOrEqual(1);
    // ⚠️ 明确登记那条**不含码**的出口：厂商用 `finish_reason: error` 表达失败时
    //   走的是 `finishReasonResult.errorMessage`（纯人话）。
    //   ⭐ 它不含码是**合理的** —— 额度/鉴权错误是 HTTP 层的事，不是 finish_reason。
    //   ⇒ 一旦哪天 `finishReasonResult` 开始塞码，这条也要跟着更新（反向对照）。
    expect(assigns.some(a => /finishReasonResult\.errorMessage/.test(a)),
      'finish_reason 那个出口不见了 —— 若它改成塞码了，本文件的原因注释要重写').toBe(true);
  });

  it('⚠️ 防空抽 + 边界钉：sidecar 的固定文案出口**不得**被误分类成官方码', () => {
    expect(existsSync(PI_CHAT), `读不到 sidecar 源码：${PI_CHAT}`).toBe(true);
    const src = readFileSync(PI_CHAT, 'utf-8');
    expect(src.includes('Stream ended without a done/error event'),
      'sidecar 那个固定文案出口不见了 ⇒ 先确认再改这条测试').toBe(true);

    // ⭐ 反向对照：协议异常里**没有**码 ⇒ 必须落 'unknown'，不得撞上任何官方码。
    const r = resolveGatewayFailure('Stream ended without a done/error event');
    expect(r.reason, '协议异常被误报成了官方码 ⇒ 用户会被指向一个错的引导')
      .toBe('unknown');
    expect(extractErrorCode('Stream ended without a done/error event')).toBeUndefined();
  });

  it('⚠️ 登记（可执行）：流式 SSE 协议**此刻必须仍然没有**结构化 code 字段', () => {
    // 反向断言：谁哪天给 `SsePayload` 加了 `code` 并接上，这条会红，
    // 提示「缺口已关闭 ⇒ 去重评协议，并同步 ddn-hub 的 sendStandardChatStream」。
    // ⭐ 现在分类是「从人话/JSON 串里正则抠」—— 能工作，但那是巧合（见文件头）。
    const sse = readFileSync(path.join(AGENT_SERVER, 'src/server/llm-sse.ts'), 'utf-8');
    const m = sse.match(/export interface SsePayload\s*\{([^}]+)\}/);
    expect(m, '读不到 SsePayload 类型（路径/名字变了？先确认）').not.toBeNull();
    // ⚠️ 只取**键名**（`data: unknown` → `data`）。第一版直接拿整段去 `toContain('data')`
    //   ⇒ 字段是单行 interface 时必然红 —— 又是「拿带类型的片段当键名」那类口径错。
    const fields = (m as RegExpMatchArray)[1]
      .split(/[;\n]/).map(s => s.trim()).filter(Boolean)
      .map(s => s.split(':')[0].trim());
    expect(fields, 'SsePayload 字段变了，先确认再改这条测试').toContain('data');
    expect(fields, 'ⓘ SsePayload 现在有结构化 code 字段了 —— 缺口已关闭，请重评本文件全部判据')
      .not.toContain('code');
  });
});
