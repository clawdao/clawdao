/**
 * vision-capability-e2e.test.ts —— **端到端**证明「图片真的会进模型」（用户批注 #1）。
 *
 * ## 为什么不能只测纯函数（量具纪律）
 *
 * 上一轮已经给 `resolveSyncedModelInput` 写了单测，它是绿的 —— 但用户看到的
 * 仍然是「我的模型不能直接看图」（批注 #1）。因为单测**只证明那个函数自己
 * 怎么算**，没证明「算出来的值真的被 SDK 收下并让图片活下来」。判据与被测
 * 对象共用同一个口径 ⇒ 错误互相抵消（AGENTS.md 量具纪律）。
 *
 * ⇒ 本文件故意走**真实链路**，只在磁盘上放配置、让 SDK 自己去读：
 *
 * ```
 * syncModelsJson(渲染层推来的 provider 列表)      ← 我们唯一写 models.json 的出口
 *   → ~/.clawdao/models.json（input 字段落盘）
 *   → ModelRuntime.create(...).getModel()          ← SDK 的 modelFromJson
 *   → getOrCreateEmployeeSession(...).session.model.input
 * ```
 *
 * 若有人把 `input` 的落盘去掉（或又把「不知道」写成 `['text']`），这条会红。
 *
 * 隔离：HOME / CLAWDAO_HOME 指向临时目录、PI_OFFLINE=1 关掉 SDK 的网络目录
 * 刷新、原生 MCP / 技能扩展关掉（与 `sessionModelRepin.test.ts` 同一套手法）。
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  getOrCreateEmployeeSession,
  needsCapabilityRepin,
  resolvePinnedModel,
  setModelRuntimeForTests,
  syncModelsJson,
} from '../pi-runtime';

let tmpHome: string;
let configHome: string;
let tmpCwd: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'HOME',
  'CLAWDAO_HOME',
  'CLAWDAO_CONFIG_HOME',
  'CLAWDAO_PI_NATIVE_MCP',
  'CLAWDAO_PI_NATIVE_SKILLS',
  'MINIMAX_API_KEY',
  'MINIMAX_CN_API_KEY',
] as const;

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-vision-e2e-'));
  configHome = join(tmpHome, '.clawdao');
  tmpCwd = mkdtempSync(join(tmpdir(), 'clawdao-vision-e2e-cwd-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
  process.env.CLAWDAO_CONFIG_HOME = configHome;
  // ⚠️ `syncModelsJson` 只写不建目录（生产上目录总已存在）⇒ 测试自己建，
  //   否则全量跑时会被别的文件留下的路径状态影响。
  mkdirSync(configHome, { recursive: true });
  process.env.PI_OFFLINE = '1';
  process.env.CLAWDAO_PI_NATIVE_MCP = '0';
  process.env.CLAWDAO_PI_NATIVE_SKILLS = '0';
  process.env.MINIMAX_API_KEY = 'test-key';
  process.env.MINIMAX_CN_API_KEY = 'test-key';
});

afterAll(() => {
  setModelRuntimeForTests(null);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k]!;
  }
  rmSync(tmpHome, { recursive: true, force: true });
  rmSync(tmpCwd, { recursive: true, force: true });
});

/** 一个 pi-ai 内置目录里**不存在**、渲染层也没声明能力的模型（= 无元数据）。 */
const NO_METADATA_MODEL = 'clawdao-test-no-metadata-model';
/** 一个渲染层**明确声明纯文本**的模型。 */
const TEXT_ONLY_MODEL = 'clawdao-test-text-only-model';

describe('⭐ 用户批注 #1 —— 无能力元数据的模型也要能读图（端到端）', () => {
  test('syncModelsJson 把「不知道」落成 fail-open，而不是 SDK 的 ["text"]', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          name: 'MiniMax',
          api: 'anthropic-messages',
          baseUrl: 'https://api.minimaxi.com/anthropic',
          models: [{ id: NO_METADATA_MODEL }, { id: TEXT_ONLY_MODEL, input: ['text'] }],
        },
      ],
      { configHome },
    );
    const written = JSON.parse(readFileSync(join(configHome, 'models.json'), 'utf-8'));
    const models = written.providers['minimax-cn'].models as Array<{
      id: string;
      input?: string[];
    }>;
    const unknown = models.find((m) => m.id === NO_METADATA_MODEL);
    const textOnly = models.find((m) => m.id === TEXT_ONLY_MODEL);
    // 「不知道」≠「不支持」⇒ 显式写 ['text','image']
    expect(unknown?.input).toEqual(['text', 'image']);
    // 声明过的真值逐字尊重（不做无差别加 image）
    expect(textOnly?.input).toEqual(['text']);
  });

  test('⭐ SDK 侧真的把 image 收下（modelFromJson 不再兜底 ["text"]）', async () => {
    const runtime = await ModelRuntime.create({
      authPath: join(configHome, 'auth.json'),
      modelsPath: join(configHome, 'models.json'),
    });
    // ⭐ `_modelRuntime` 是**进程级单例**，全量跑时已被先跑的文件绑在它的
    //   临时目录 ⇒ 往自己 temp 写的 models.json 对单例不可见。这里显式注入
    //   一个绑定到本文件 configHome 的 runtime（与 `SyncModelsOptions.runtime`
    //   同一手法），否则本文件会「单跑绿 / 全量红」。
    setModelRuntimeForTests(runtime);
    const vision = runtime.getModel('minimax-cn', NO_METADATA_MODEL) as
      | { input?: readonly string[] }
      | undefined;
    expect(vision).toBeDefined();
    // ⭐ 这就是「图片会不会被 downgradeUnsupportedImages() 丢掉」的判据
    expect(vision?.input).toContain('image');

    const textOnly = runtime.getModel('minimax-cn', TEXT_ONLY_MODEL) as
      | { input?: readonly string[] }
      | undefined;
    expect(textOnly?.input).not.toContain('image');
  });

  test('⭐ 会话拿到的模型对象也带 image（read 工具/图片附件走的就是它）', async () => {
    const entry = await getOrCreateEmployeeSession(
      'vision-e2e-employee',
      [],
      tmpCwd,
      'minimax-cn',
      NO_METADATA_MODEL,
    );
    const input = (entry.session.model as { input?: readonly string[] } | undefined)?.input;
    expect(input).toContain('image');
  });

  test('声明纯文本的模型不会被偷偷升级成能读图（fail-open 不得连坐）', async () => {
    const entry = await getOrCreateEmployeeSession(
      'vision-e2e-text-employee',
      [],
      tmpCwd,
      'minimax-cn',
      TEXT_ONLY_MODEL,
    );
    const input = (entry.session.model as { input?: readonly string[] } | undefined)?.input;
    expect(input).not.toContain('image');
  });
});

/**
 * ⭐ 目录 miss 的**另一条路径**（`resolvePinnedModel` path 2：合成兜底）。
 *
 * 真机最可能的形态：当前模型既不在 pi-ai 内置目录、也没同步进 models.json
 * ⇒ `ModelRuntime.getModel()` 返回 `undefined`（**不抛错**）⇒ path 2
 * `synthesizeModel()`。而它当时写死 `input: ['text']` ⇒ 图片被静默丢掉。
 */
describe('⭐ resolvePinnedModel path 2（合成兜底）也必须能读图', () => {
  test('目录 miss + 渲染层给了 baseUrl ⇒ 合成模型仍声明 image', async () => {
    const model = await resolvePinnedModel('clawdao-test-virtual-provider', 'unknown-model', {
      baseUrl: 'https://example.com/v1',
    });
    expect(model.input).toContain('image');
  });
});

/**
 * ⭐ 会话缓存里的**模型对象**能力漂移也要能重钉（否则会话会一直沿用
 * 修好之前那一条 `input: ['text']`，直到进程重启）。
 */
describe('needsCapabilityRepin —— 能力漂移判据', () => {
  test('会话模型读不了图 + 钉定模型能读 ⇒ 重钉', () => {
    expect(needsCapabilityRepin(['text'], ['text', 'image'])).toBe(true);
    expect(needsCapabilityRepin(undefined, ['text', 'image'])).toBe(true);
  });

  test('会话模型已能读图 ⇒ 不重钉（不白花一次解析）', () => {
    expect(needsCapabilityRepin(['text', 'image'], ['text', 'image'])).toBe(false);
  });

  test('钉定模型也读不了图 ⇒ 不重钉（能力没变）', () => {
    expect(needsCapabilityRepin(['text'], ['text'])).toBe(false);
    expect(needsCapabilityRepin(['text'], undefined)).toBe(false);
  });
});
