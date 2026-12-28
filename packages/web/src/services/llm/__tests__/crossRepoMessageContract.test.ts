/**
 * plan 065 Δ218 — **跨仓文案契约**守卫。
 *
 * ── 缺陷（实测出来的，不是推想的）───────────────────────────────────────
 * 客户端 `llmSetupPrompt.ts` 有三条**中文兜底正则**，靠**匹配服务端 message 文案**
 * 来分类（`classifyGatewayError` 拿不到结构化 `code` 时走这条路）。
 * 服务端 `controller/ai/openaiCompat.js` 发出这些 message。
 *
 * ⭐⭐⭐ **两端都没有守卫**：把服务端那句
 *   `'你的组织尚未开放官方算力，请稍后再试'`
 * 改成 `'该社区暂未开通 ClawDao 算力服务'`（一个同样通顺、同样合法的改写）后，
 * **客户端 38 个测试文件 / 378 条全部通过** ——
 * 而这条文案已经**匹配不上客户端任何一条正则** ⇒
 * 用户会看到**裸的原始错误**（`该社区暂未开通 ClawDao 算力服务`），
 * 没有任何引导、没有任何分类。
 *
 * ⭐ 为什么这在 plan 065 里格外要紧：本功能是**两个独立发版的仓**
 *   （clawdao / ddn-hub），文案漂移不会在任何一侧的 CI 里报错。
 *
 * ── 本守卫怎么防 ────────────────────────────────────────────────────────
 * **不抄文案**（抄了就等于又建了一份真相源，Δ208 同族）：
 * 直接读**服务端源码**，用**与服务端同一份判据**（`_fail(..., code, message)`
 * 的字面量形状）抽出「code → message」，然后断言
 * **客户端的分类器对每一条真实 message 都能判出非 `null`**。
 *
 * ⚠️ 能力边界（必须先读）：
 *   它**不**证明分类结果「对」，只证明**没有掉进 `null`** ——
 *   即「不会静默退化成裸错误」。分类语义由客户端自己的用例负责。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyGatewayError } from '../llmSetupPrompt'
import { probeDdnHubFile, crossRepoUnavailable } from '../../../test-utils/ddnHubRoot';

const HERE = dirname(fileURLToPath(import.meta.url));
// src/services/llm/__tests__ → src/services/llm → src/services → src → apps/desktop
const CLIENT_ROOT = resolve(HERE, '..', '..', '..', '..');
// ⚠️ Δ291：定位与豁免都改走共享件。本文件原先是**唯一** fail-closed 的那份
//   （那是对的），但它的路径推导是**第四份**独立实现 —— 注释里记着
//   「必须是 3 级：第 4 级会落到 Hub/.. = Documents」，
//   而这种「某处必须是几级」的知识正是四份拷贝各自漂移的温床。
const SERVER_PROBE = probeDdnHubFile(CLIENT_ROOT, 'server/app/controller/platform/openaiCompat.js');
const SERVER_FILE = SERVER_PROBE.abs;
const crossRepo = it.skipIf(crossRepoUnavailable(CLIENT_ROOT, 'server/app/controller/platform/openaiCompat.js'));

/**
 * 服务端 `_fail(503, 'code', 'message')` 里的**中文**文案。
 * 只取含 CJK 的那些 —— 英文 message 不参与客户端中文兜底正则的分类。
 */
function readServerMessages(): Map<string, string> {
  const src = readFileSync(SERVER_FILE, 'utf8');
  const out = new Map<string, string>();
  const re = /_fail(?:WithoutEvent)?\(\s*(\d{3})\s*,\s*'([a-z_]+)'\s*,\s*'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const [, status, code, message] = m;
    if (!/[一-鿿]/.test(message)) continue;
    // 同一个 code 可能出现在多处（外层闸 + 内层闸）；文案相同才算一致。
    if (out.has(code) && out.get(code) !== message) {
      throw new Error(`服务端同一个 code '${code}' 有两句不同文案：'${out.get(code)}' / '${message}'`);
    }
    out.set(code, message);
  }
  return out;
}

const MESSAGES = SERVER_PROBE.available ? readServerMessages() : new Map<string, string>();

describe('Δ218 跨仓文案契约：服务端每条中文文案都必须能被客户端分类', () => {
  crossRepo('防空抽：真的读到了服务端文案（否则下面全部恒真）', () => {
    // ⚠️ 第一版这里写的是「找不到就 return（跳过）」，结果**路径少上两级**
    //   ⇒ 守卫每次都静默跳过、却显示 3 passed。
    //   ⭐⭐ **悄悄跳过的守卫比没有守卫更坏** —— 它让人以为防住了。
    //   ⇒ 找不到就是**失败**，由 `CLAWDAO_SKIP_CROSS_REPO=1` 显式豁免。
    expect(SERVER_PROBE.available, SERVER_PROBE.reason).toBe(true);
    expect(
      MESSAGES.size,
      '一条中文文案都没抽到 ⇒ 提取正则失效，下面全是恒真',
    ).toBeGreaterThanOrEqual(3);
  });

  crossRepo('每条服务端中文文案，客户端都判得出分类（不掉进 null）', () => {
    const missed: string[] = [];
    for (const [code, message] of MESSAGES) {
      // 裸 message 才是考验中文兜底正则的那条路 ——
      // 结构化 `{ code, message }` 形状有 `.code` 走精确分支，测不到它。
      const byText = classifyGatewayError(message);
      if (byText === null) missed.push(`${code} ← ${message}`);
    }
    expect(
      missed,
      '服务端改了文案，客户端的中文兜底正则匹配不上 ⇒ 用户会看到裸错误：\n'
      + missed.join('\n')
      + '\n修法：改服务端文案时同步改 client 的 classifyGatewayError 正则，'
      + '或让服务端把结构化 code 放进 wire 错误（更稳，正则不必跟着改）。',
    ).toEqual([]);
  });

  crossRepo('反向对照：确认分类器真的在工作（不是恒返回某个值）', () => {
    const distinct = new Set([...MESSAGES.values()].map((m) => classifyGatewayError(m)));
    expect(
      distinct.size,
      `所有文案都判成同一个 ${[...distinct]} ⇒ 分类器可能在恒返回`,
    ).toBeGreaterThanOrEqual(2);
  });
});
