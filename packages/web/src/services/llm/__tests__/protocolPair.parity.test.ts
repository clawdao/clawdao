/**
 * protocolPair — 「协议 ↔ 端点」成对判定（渲染层）+ **跨边界一致性**守卫。
 *
 * ── 为什么要有跨边界守卫 ────────────────────────────────────────────────
 * 渲染层（`services/llm/protocolPair.ts`）与 sidecar
 * （`agent-server/src/pi-chat-utils.ts`）**各有一份实现** ——
 * 它们在两个不同的运行时里（浏览器 / Bun），互相 import 不到。
 *
 * 而这两份判据**必须逐字一致**：渲染层按它修正用户配置，sidecar 按它兜底。
 * 一旦漂移，就会出现「界面说配好了、运行时仍拼出 404 路径」这种
 * **最难查**的错：两边各自都自洽，合起来是错的。
 *
 * ⇒ 本守卫**直接 import sidecar 那份源码**（它只有 type-only 依赖，
 * 浏览器侧可以加载），对同一张用例表逐条比对两边的输出。
 * 漂移即红。
 *
 * ── 用例表怎么来的 ──────────────────────────────────────────────────────
 * 实测（本机真 key，2026-10-21）：
 *   openai-responses   @ https://api.minimax.cn/v1         ⇒ 200
 *   openai-completions @ https://api.minimax.cn/v1         ⇒ 200
 *   anthropic-messages @ https://api.minimaxi.com/anthropic ⇒ 200
 *   anthropic-messages @ https://api.minimax.cn/v1         ⇒ SDK 拼
 *       `…/v1/v1/messages` ⇒ **404 page not found**（用户实测报错原文）
 *
 * Run with: yarn vitest run src/services/llm/__tests__/protocolPair.parity.test.ts
 */
import { describe, it, expect } from 'vitest';

import {
  apiProtocolFamily,
  baseUrlProtocolFamily,
  isEndpointCompatibleWithApi,
  reconcileProtocolWithEndpoint,
} from '../protocolPair';
// ⚠️ 直接加载 sidecar 那份实现做**行为比对**（不是抄一份到测试里）。
import {
  apiProtocolFamily as sidecarApiFamily,
  baseUrlProtocolFamily as sidecarBaseUrlFamily,
  isEndpointCompatibleWithApi as sidecarCompatible,
  reconcileProtocolWithEndpoint as sidecarReconcile,
} from '../../../../../clawdao/src/server/pi-chat-utils';

type Case = { api?: string; baseUrl?: string };

/** 两边都必须给出同一个答案的用例表。 */
const CASES: Case[] = [
  // —— 用户实测那一条 ——
  { api: 'anthropic-messages', baseUrl: 'https://api.minimax.cn/v1' },
  { api: 'openai-responses', baseUrl: 'https://api.minimax.cn/v1' },
  { api: 'openai-completions', baseUrl: 'https://api.minimax.cn/v1' },
  { api: 'anthropic-messages', baseUrl: 'https://api.minimaxi.com/anthropic' },
  { api: 'anthropic-messages', baseUrl: 'https://api.minimax.cn/anthropic' },
  // —— 协议缺失（让目录决定）——
  { api: undefined, baseUrl: 'https://api.minimax.cn/v1' },
  { api: '', baseUrl: 'https://api.minimax.cn/v1' },
  // —— 端点缺失 / 认不出来 ——
  { api: 'anthropic-messages', baseUrl: undefined },
  { api: 'anthropic-messages', baseUrl: 'https://example.com' },
  { api: 'weird-protocol', baseUrl: 'https://example.com' },
  // —— 自建 / 代理端点 ——
  { api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080/v1' },
  { api: undefined, baseUrl: 'http://127.0.0.1:8080/v1' },
  // —— 大小写 / 尾斜杠 ——
  { api: 'openai-completions', baseUrl: 'https://API.Minimax.CN/v1/' },
];

describe('protocolPair（渲染层）— 族判定', () => {
  it('/anthropic 端点 ⇒ anthropic 族', () => {
    expect(baseUrlProtocolFamily('https://api.minimaxi.com/anthropic')).toBe('anthropic');
  });

  it('/v1 端点 ⇒ openai 族', () => {
    expect(baseUrlProtocolFamily('https://api.minimax.cn/v1')).toBe('openai');
    expect(baseUrlProtocolFamily('http://127.0.0.1:8080/v1/')).toBe('openai');
  });

  it('认不出来的端点 ⇒ unknown（放行，不拦用户的显式配置）', () => {
    expect(baseUrlProtocolFamily('https://example.com')).toBe('unknown');
    expect(baseUrlProtocolFamily(undefined)).toBe('unknown');
  });

  it('anthropic-messages ⇒ anthropic 族；openai-* ⇒ openai 族', () => {
    expect(apiProtocolFamily('anthropic-messages')).toBe('anthropic');
    expect(apiProtocolFamily('openai-responses')).toBe('openai');
    expect(apiProtocolFamily('openai-completions')).toBe('openai');
    expect(apiProtocolFamily(undefined)).toBe('unknown');
  });

  it('⚠️ 破坏点：不成对 ⇒ 判为不配套', () => {
    expect(isEndpointCompatibleWithApi('anthropic-messages', 'https://api.minimax.cn/v1')).toBe(false);
    expect(isEndpointCompatibleWithApi('openai-responses', 'https://api.minimax.cn/v1')).toBe(true);
    expect(isEndpointCompatibleWithApi('anthropic-messages', 'https://api.minimaxi.com/anthropic')).toBe(true);
  });
});

describe('protocolPair（渲染层）— 修正', () => {
  it('⚠️ 破坏点：anthropic 协议 + /v1 端点 ⇒ 按端点族改用 openai 族协议', () => {
    const r = reconcileProtocolWithEndpoint('anthropic-messages', 'https://api.minimax.cn/v1');
    expect(r.changed).toBe(true);
    expect(r.api).toBe('openai-completions');
    expect(r.reason).toContain('不成对');
  });

  it('/anthropic 端点 + openai 协议 ⇒ 改用 anthropic-messages', () => {
    const r = reconcileProtocolWithEndpoint('openai-completions', 'https://api.minimaxi.com/anthropic');
    expect(r.changed).toBe(true);
    expect(r.api).toBe('anthropic-messages');
  });

  it('本来就成对 ⇒ 不动', () => {
    const r = reconcileProtocolWithEndpoint('openai-responses', 'https://api.minimax.cn/v1');
    expect(r.changed).toBe(false);
    expect(r.api).toBe('openai-responses');
  });

  it('协议缺失 ⇒ 不动（协议缺失是「让目录决定」，不是「配错了」）', () => {
    const r = reconcileProtocolWithEndpoint(undefined, 'https://api.minimax.cn/v1');
    expect(r.changed).toBe(false);
    expect(r.api).toBeUndefined();
  });

  it('端点认不出来 ⇒ 不动（放行用户的显式配置）', () => {
    const r = reconcileProtocolWithEndpoint('anthropic-messages', 'https://example.com');
    expect(r.changed).toBe(false);
    expect(r.api).toBe('anthropic-messages');
  });
});

describe('⭐ 跨边界一致性（渲染层 ↔ sidecar）', () => {
  it.each(CASES)('族判定一致：api=$api baseUrl=$baseUrl', (c) => {
    expect(baseUrlProtocolFamily(c.baseUrl)).toBe(sidecarBaseUrlFamily(c.baseUrl));
    expect(apiProtocolFamily(c.api)).toBe(sidecarApiFamily(c.api));
    expect(isEndpointCompatibleWithApi(c.api, c.baseUrl)).toBe(
      sidecarCompatible(c.api, c.baseUrl),
    );
  });

  it.each(CASES)('修正结果一致：api=$api baseUrl=$baseUrl', (c) => {
    const mine = reconcileProtocolWithEndpoint(c.api, c.baseUrl);
    const theirs = sidecarReconcile(c.api, c.baseUrl);
    expect(mine.api).toBe(theirs.api);
    expect(mine.changed).toBe(theirs.changed);
  });

  it('⚠️ 破坏点：用户实测那一条，两边都判成「不成对」且都改协议', () => {
    const mine = reconcileProtocolWithEndpoint('anthropic-messages', 'https://api.minimax.cn/v1');
    const theirs = sidecarReconcile('anthropic-messages', 'https://api.minimax.cn/v1');
    expect(mine.changed).toBe(true);
    expect(theirs.changed).toBe(true);
    expect(mine.api).toBe(theirs.api);
    // 修正后必须与端点同族 —— 这才是「不会再拼出 404 路径」的保证
    expect(apiProtocolFamily(mine.api!)).toBe(baseUrlProtocolFamily('https://api.minimax.cn/v1'));
  });
});
