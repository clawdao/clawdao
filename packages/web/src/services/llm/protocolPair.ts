/**
 * protocolPair.ts — 「协议 ↔ 端点」必须成对（**渲染层**那一侧）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 * 2026-10-21 用户实测：老板窗口报 `404 404 page not found`（Go net/http 的
 * 默认页 ⇒ 上游路径不存在）。根因链见
 * `docs/plans/v1/v1.0.33/fix-13-model-management-compute-source-and-config-propagation.md`：
 *
 *   端点 `https://api.minimax.cn/v1`（OpenAI 族）+ 协议 `anthropic-messages`
 *   （Anthropic 族）⇒ Anthropic SDK 在 baseUrl 后拼 `/v1/messages`
 *   ⇒ `https://api.minimax.cn/v1/v1/messages` ⇒ **404**
 *
 * sidecar 侧已有 `pi-chat-utils.reconcileProtocolWithEndpoint`（fix-13）。
 * **渲染层这一侧必须有同一份判据** —— 否则用户在设置页存下一个注定 404 的
 * 组合，界面不提示、错误只在下一轮对话里以裸 404 的形式冒出来。
 *
 * ── 单一机制的边界（coding-standards §10）──────────────────────────────
 * 两端各有一份实现（渲染层 / sidecar），**判据必须逐字一致** ——
 * 由 `services/llm/__tests__/protocolPair.parity.test.ts` 跨文件比对，
 * 两边不同步就会红。
 *
 * ── 判据：谁是地面真相 ────────────────────────────────────────────────
 * **端点**是地面真相（一台服务器只讲一种端点布局）；「协议」是客户端的说法。
 * ⇒ 冲突时**改协议、保留端点**。
 *
 * @module services/llm/protocolPair
 */

export type ProtocolFamily = 'openai' | 'anthropic' | 'unknown';

/**
 * 从 baseUrl 推断它服务哪一族协议。
 *
 *  · openai 族：baseUrl 以 `/v1` 结尾 ⇒ SDK 再拼 `/chat/completions` 或 `/responses`
 *  · anthropic 族：baseUrl 以 `/anthropic` 结尾 ⇒ SDK 再拼 `/v1/messages`
 *
 * 识别不出时返回 `'unknown'` ⇒ **放行**（宁可放行，也不要因为猜不出来
 * 就拦下用户的显式配置）。
 */
export function baseUrlProtocolFamily(baseUrl: string | undefined): ProtocolFamily {
  const u = (baseUrl ?? '').trim().replace(/\/+$/, '').toLowerCase();
  if (!u) return 'unknown';
  if (u.endsWith('/anthropic')) return 'anthropic';
  if (/\/v\d+$/.test(u)) return 'openai';
  return 'unknown';
}

/** 从 wire api 推断它需要哪一族端点。识别不出时返回 `'unknown'`（放行）。 */
export function apiProtocolFamily(api: string | undefined): ProtocolFamily {
  if (!api) return 'unknown';
  if (api === 'anthropic-messages') return 'anthropic';
  if (api.startsWith('openai-')) return 'openai';
  return 'unknown';
}

/**
 * 端点与协议是否配套。
 *
 * 认不出任一侧 ⇒ **放行**。只有「两边都认得出、且族不同」才判为不配套。
 */
export function isEndpointCompatibleWithApi(
  api: string | undefined,
  baseUrl: string | undefined,
): boolean {
  const a = apiProtocolFamily(api);
  const b = baseUrlProtocolFamily(baseUrl);
  if (a === 'unknown' || b === 'unknown') return true;
  return a === b;
}

/**
 * 把**不成对**的 (协议, 端点) 修正成成对的。
 *
 * · 端点 `/anthropic` ⇒ 协议 `anthropic-messages`
 * · 端点 `/v1`        ⇒ 协议 `openai-completions`
 *   （OpenAI 族里最通用的一种；`openai-responses` 同族但并非所有厂商都实现）
 *
 * 认不出端点族 ⇒ **不修改**（放行用户的显式配置）。
 *
 * ⚠️ `api` 为空（用户没显式选协议）时**不算冲突** —— 协议缺失是「让目录
 * 决定」，不是「配错了」。sidecar 的同名函数同口径。
 */
export function reconcileProtocolWithEndpoint(
  api: string | undefined,
  baseUrl: string | undefined,
): { api: string | undefined; changed: boolean; reason?: string } {
  if (!baseUrl) return { api, changed: false };
  if (!api) return { api, changed: false };
  if (isEndpointCompatibleWithApi(api, baseUrl)) return { api, changed: false };
  const endpointFamily = baseUrlProtocolFamily(baseUrl);
  const apiFamily = apiProtocolFamily(api);
  if (endpointFamily === 'unknown' || apiFamily === 'unknown') {
    return { api, changed: false };
  }
  const corrected = endpointFamily === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
  return {
    api: corrected,
    changed: true,
    reason:
      `协议 ${api}（${apiFamily} 族）与端点 ${baseUrl}（${endpointFamily} 族）不成对 ` +
      `⇒ 按端点族改用 ${corrected}，避免拼出 404 路径`,
  };
}
