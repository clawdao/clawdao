/**
 * endpointProtocolPairing.test.ts — 端点与协议必须成对（2026-10-21 用户实测）。
 *
 * ## 现场
 *
 * 用户实测报错：
 *
 * ```
 * Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败: 404 404 page not found"}
 * ```
 *
 * 裸文本 404（Go net/http 的默认页）⇒ **不是** ddn-hub 的 `model_not_found`
 * JSON（那个已被 plan 070 覆盖），而是**上游路径不存在**。
 *
 * ## 根因链（逐段实测，非推断）
 *
 * 1. 渲染层 `llm-handler.ts:154-155` 下发 `modelApi: entry.api` /
 *    `modelBaseUrl: entry.baseUrl`；**用户没显式选协议时 `entry.api` 是
 *    undefined** ⇒ 渲染层只带 baseUrl。
 * 2. sidecar `resolvePinnedModel` / `resolveModel` 过去**独立地**覆盖
 *    baseUrl 与 api ⇒ 只带 baseUrl 时，目录模型的 api 保持不变、端点却被
 *    换掉 ⇒ **混搭**。
 * 3. 混搭的具体形态（minimax-cn / MiniMax-M3）：
 *    - 目录真值：`anthropic-messages` @ `https://api.minimaxi.com/anthropic`
 *    - 渲染层给的端点：`https://api.minimax.cn/v1`（OpenAI 族）
 *    - Anthropic SDK 在 baseUrl 后拼 `/v1/messages`
 *      ⇒ `https://api.minimax.cn/v1/messages` ⇒ **404 page not found**
 * 4. 同族搭配都实测 200 OK（用真 key）：
 *    - `anthropic-messages` @ `https://api.minimaxi.com/anthropic` ⇒ 200
 *    - `anthropic-messages` @ `https://api.minimax.cn/anthropic`   ⇒ 200
 *    - `openai-completions` @ `https://api.minimax.cn/v1`          ⇒ 200
 *
 * ## 修法
 *
 * `pi-chat-utils.isEndpointCompatibleWithApi` 判「协议族 ↔ 端点族」；
 * **只换一半**时先验族，不配套就保持目录原值（不混搭）。
 * 三处出口共用同一守卫（coding-standards §10 单一机制）。
 *
 * 关联：plan 072 A1（目录真值被同步抹掉）—— 同一个家族的问题，
 * 这次被抹掉的是**端点**，且被渲染层的 baseUrl 覆盖反向混搭。
 *
 * Run with `bun test src/__tests__/endpointProtocolPairing.test.ts`
 * from the agent-server root.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { needsModelRepin, resolvePinnedModel } from '../pi-runtime';
import {
  apiProtocolFamily,
  baseUrlProtocolFamily,
  isEndpointCompatibleWithApi,
} from '../pi-chat-utils';

let tmpHome: string;
let savedHome: string | undefined;
let savedClawdaoHome: string | undefined;
let savedPiOffline: string | undefined;

beforeAll(() => {
  savedHome = process.env.HOME;
  savedClawdaoHome = process.env.CLAWDAO_HOME;
  savedPiOffline = process.env.PI_OFFLINE;
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-endpoint-family-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
  process.env.PI_OFFLINE = '1';
});

afterAll(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedClawdaoHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedClawdaoHome;
  if (savedPiOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedPiOffline;
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('协议族判定（纯函数）', () => {
  test('baseUrl 的族：/v1 结尾 ⇒ openai；/anthropic 结尾 ⇒ anthropic', () => {
    expect(baseUrlProtocolFamily('https://api.minimax.cn/v1')).toBe('openai');
    expect(baseUrlProtocolFamily('https://api.minimax.cn/v1/')).toBe('openai');
    expect(baseUrlProtocolFamily('https://api.minimaxi.com/anthropic')).toBe('anthropic');
    expect(baseUrlProtocolFamily('http://localhost:1234/v1')).toBe('openai');
  });

  test('识别不出的端点 ⇒ unknown（不阻断）', () => {
    expect(baseUrlProtocolFamily('https://api.deepseek.com')).toBe('unknown');
    expect(baseUrlProtocolFamily('http://localhost:1234')).toBe('unknown');
    expect(baseUrlProtocolFamily('')).toBe('unknown');
  });

  test('api 的族：anthropic-messages ⇒ anthropic；openai-* ⇒ openai', () => {
    expect(apiProtocolFamily('anthropic-messages')).toBe('anthropic');
    expect(apiProtocolFamily('openai-completions')).toBe('openai');
    expect(apiProtocolFamily('openai-responses')).toBe('openai');
    expect(apiProtocolFamily('some-future-api')).toBe('unknown');
  });

  test('只有「两边都认得出且族不同」才判不配套', () => {
    // 不配套（本次 404 的形态）
    expect(isEndpointCompatibleWithApi('anthropic-messages', 'https://api.minimax.cn/v1')).toBe(false);
    // 配套
    expect(isEndpointCompatibleWithApi('anthropic-messages', 'https://api.minimaxi.com/anthropic')).toBe(true);
    expect(isEndpointCompatibleWithApi('openai-responses', 'https://api.minimax.cn/v1')).toBe(true);
    // 认不出 ⇒ 放行
    expect(isEndpointCompatibleWithApi('openai-completions', 'https://api.deepseek.com')).toBe(true);
    expect(isEndpointCompatibleWithApi('some-future-api', 'https://api.minimax.cn/v1')).toBe(true);
  });
});

describe('resolvePinnedModel — 端点与协议成对（本次 404 的直接修法）', () => {
  test('只带 baseUrl 且与目录 api 不配套 ⇒ 保持目录端点（不混搭）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      baseUrl: 'https://api.minimax.cn/v1',
    });
    // ⚠️ 修复前这里会是 baseUrl='https://api.minimax.cn/v1' + api='anthropic-messages'
    //    ⇒ SDK 拼出 https://api.minimax.cn/v1/messages ⇒ 404 page not found
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  test('显式给出 api+baseUrl 一对 ⇒ 照用（用户的显式搭配不二次审判）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      api: 'openai-responses',
      baseUrl: 'https://api.minimax.cn/v1',
    });
    expect(model.api).toBe('openai-responses');
    expect(model.baseUrl).toBe('https://api.minimax.cn/v1');
  });

  test('同族的 baseUrl 覆盖照常生效（自建 / 代理端点不能被误拦）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  test('openai 协议 + /v1 端点 ⇒ 覆盖生效（deepseek 自定义代理场景）', async () => {
    const model = await resolvePinnedModel('deepseek', 'deepseek-chat', {
      baseUrl: 'http://127.0.0.1:8080/v1',
    });
    expect(model.api).toBe('openai-completions');
    expect(model.baseUrl).toBe('http://127.0.0.1:8080/v1');
  });
});

describe('needsModelRepin — 判据必须与覆盖规则一致', () => {
  test('不配套的 baseUrl 不应触发重钉（否则每轮都重建 session）', () => {
    const current = {
      provider: 'minimax-cn',
      id: 'MiniMax-M3',
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    };
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://api.minimax.cn/v1',
      }),
    ).toBe(false);
  });

  test('配套的 baseUrl 变化仍然触发重钉', () => {
    const current = {
      provider: 'minimax-cn',
      id: 'MiniMax-M3',
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    };
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://api.minimaxi.com/anthropic',
      }),
    ).toBe(false);
    // 同族但不同主机（换端点）⇒ 需要重钉
    expect(
      needsModelRepin(current, 'minimax-cn', 'MiniMax-M3', {
        baseUrl: 'https://api.minimax.cn/anthropic',
      }),
    ).toBe(true);
  });
});
