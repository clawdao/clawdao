/**
 * fix-13 — 目录同步的两条守卫（sidecar 侧）。
 *
 * ── 缺陷 1：空 push 会把用户已同步的 provider 全删掉 ──────────────────────
 *   本机日志（2026-10-21，dev 侧 `logs/agent-server.log`）：
 *
 *     15:23:11  Starting Pi HTTP Gateway…
 *     15:23:26  [gateway] POST /api/providers/sync  {'providers': 0}   ← 冷启动
 *     15:37:51  POST /api/employee/ceo:…/prompt  modelProvider=minimax-cn
 *     15:37:52  ❌ LLM 请求失败: 404 404 page not found
 *     15:38:05  POST /api/employee/ceo:…/prompt                       ← 用户打开了「模型管理」页
 *     15:38:06  [gateway] POST /api/providers/sync  {'providers': 2}   ← 目录被重新同步
 *     15:38:12  ✅ promptEmployee returned success
 *
 *   冷启动那一次推的是**空集**（渲染层 `loadModelsThunk` 还没跑完），
 *   而 `syncModelsJson` 过去会把「上次推过、这次没推」的 provider **删掉**
 *   ⇒ models.json 被清空 ⇒ 用户自己配的端点/协议从目录里消失
 *   ⇒ 解析落进「目录 miss → 合成兜底」路径。
 *
 *   ⇒ **空 = 「我不知道」，不是「全删」。**
 *
 * ── 缺陷 2：目录 miss 的合成路径没有「端点↔协议成对」校验 ────────────────
 *   fix-11 给「目录命中」路径加了族校验，**漏掉了合成兜底那条** ——
 *   而它恰恰是冷启动必然进入的路径。
 *   混搭的形态（本机真 key 实测 404）：
 *     anthropic-messages @ https://api.minimax.cn/v1
 *       ⇒ SDK 拼 https://api.minimax.cn/v1/v1/messages ⇒ 404 page not found
 *
 * Run with: bun test src/__tests__/fix13SyncAndPairing.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolvePinnedModel, syncModelsJson } from '../pi-runtime';
import type { SyncedProvider } from '../pi-runtime';
import { apiProtocolFamily, baseUrlProtocolFamily } from '../pi-chat-utils';

let savedHome: string | undefined;
let savedClawdaoHome: string | undefined;
let savedPiOffline: string | undefined;

beforeAll(() => {
  savedHome = process.env.HOME;
  savedClawdaoHome = process.env.CLAWDAO_HOME;
  savedPiOffline = process.env.PI_OFFLINE;
  const tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-fix13-'));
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
});

/** 不带 catalog 的同步（避免真的去读内置目录）。 */
const NO_CATALOG = {
  lookup: () => undefined,
} as unknown as Parameters<typeof syncModelsJson>[1] extends undefined ? never : any;

function readModels(dir: string): any {
  return JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
}

function readState(dir: string): any {
  return JSON.parse(readFileSync(join(dir, 'models.sync-state.json'), 'utf-8'));
}

describe('fix-13 ① — 空 push 不得删除已同步的 provider', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-fix13-sync-'));
  });

  test('⚠️ 破坏点：先推 2 个，再推空集 ⇒ models.json 里的两个都还在', async () => {
    await syncModelsJson(
      [
        { id: 'minimax-cn', baseUrl: 'https://api.minimax.cn/v1', models: [{ id: 'MiniMax-M3.1-Flash' }] },
        { id: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat' }] },
      ] as SyncedProvider[],
      { configHome: dir, catalog: NO_CATALOG },
    );
    expect(Object.keys(readModels(dir).providers).sort()).toEqual(['deepseek', 'minimax-cn']);

    // ⭐ 冷启动那一次推的就是这个空集
    await syncModelsJson([] as SyncedProvider[], { configHome: dir, catalog: NO_CATALOG });

    expect(
      Object.keys(readModels(dir).providers).sort(),
      '空 push 把用户已同步的 provider 删了 ⇒ 用户配的端点/协议从目录消失',
    ).toEqual(['deepseek', 'minimax-cn']);
  });

  test('⚠️ 破坏点：空 push 不得把「上次推过谁」的状态清空', async () => {
    // 否则下一轮**非空** push 算不出差集 ⇒ 用户删掉的 provider 永远留在目录里。
    expect(readState(dir).providers.sort()).toEqual(['deepseek', 'minimax-cn']);
  });

  test('反向自证：非空 push 仍然会删除「上次推过、这次没推」的 provider', async () => {
    await syncModelsJson(
      [{ id: 'minimax-cn', baseUrl: 'https://api.minimax.cn/v1', models: [{ id: 'MiniMax-M3.1-Flash' }] }] as SyncedProvider[],
      { configHome: dir, catalog: NO_CATALOG },
    );
    expect(Object.keys(readModels(dir).providers)).toEqual(['minimax-cn']);
    expect(readState(dir).providers).toEqual(['minimax-cn']);
  });
});

describe('fix-13 ② — 目录 miss 的合成路径也必须「端点↔协议成对」', () => {
  test('⚠️ 破坏点：不成对的一对 ⇒ 合成出来的模型不得是混搭', async () => {
    // 目录 miss（provider 不存在）⇒ 走合成兜底路径。
    const model = await resolvePinnedModel('some-unknown-provider', 'some-model', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimax.cn/v1',
    });

    expect(
      apiProtocolFamily(model.api),
      '合成路径原样拼 ⇒ anthropic wire + /v1 端点 ⇒ SDK 拼出 …/v1/v1/messages ⇒ 404',
    ).toBe(baseUrlProtocolFamily(model.baseUrl));
  });

  test('端点保留不变（端点是地面真相），协议按端点族修正', async () => {
    const model = await resolvePinnedModel('some-unknown-provider', 'some-model', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimax.cn/v1',
    });
    expect(model.baseUrl).toBe('https://api.minimax.cn/v1');
    expect(model.api).toBe('openai-completions');
  });

  test('成对的一对 ⇒ 原样保留（用户的显式搭配不二次审判）', async () => {
    const model = await resolvePinnedModel('some-unknown-provider', 'some-model', {
      api: 'openai-responses',
      baseUrl: 'https://api.minimax.cn/v1',
    });
    expect(model.api).toBe('openai-responses');
    expect(model.baseUrl).toBe('https://api.minimax.cn/v1');
  });

  test('协议缺失 ⇒ 不动（让目录决定，不是「配错了」）', async () => {
    const model = await resolvePinnedModel('some-unknown-provider', 'some-model', {
      baseUrl: 'https://api.minimax.cn/v1',
    });
    expect(model.api).toBe('openai-completions'); // synthesizeModel 的默认
    expect(model.baseUrl).toBe('https://api.minimax.cn/v1');
  });
});
