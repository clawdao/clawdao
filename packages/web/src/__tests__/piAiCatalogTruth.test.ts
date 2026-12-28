/**
 * piAiCatalogTruth.test.ts —— 硬编码的 deepseek 模型 id 必须与 pi-ai catalog 对账
 *
 * v1.0.36 —— 真机事故链：
 *   pi-ai 0.75.5 的 deepseek 条目是 `deepseek-v4-flash` / `deepseek-v4-pro`；
 *   1.3.0 把前者**改名**为 `deepseek-flash`，而渲染层多处硬编码没跟上
 *   （`deepseek-chat` / `deepseek-v4-flash`）⇒ pin 到 sidecar 后目录 miss，
 *   定时任务报 `Pinned model not found`。
 *
 * 守卫策略：从 **实际安装的 pi-ai 目录 JSON** 现读真值（不写死历史值，
 * 遵守 AGENTS.md 量具纪律），扫描生产源码里的硬编码 id 并逐一对账。
 * 以后 pi-ai 再升级，漂移会立刻让本测试变红，而不是等用户报障。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILTIN_PROVIDERS } from '../services/llm/builtinProviders';

const ROOT = resolve(__dirname, '../../../..');
const CATALOG = resolve(
  ROOT,
  'node_modules/@earendil-works/pi-ai/dist/providers/data/deepseek.json',
);

/** 从 catalog JSON 现读真值（结构：{ api: { 'chat:<id>': Model } }）。 */
function readTruthIds(): Set<string> {
  const raw = JSON.parse(readFileSync(CATALOG, 'utf-8')) as Record<
    string,
    Record<string, { id?: string }>
  >;
  const ids = new Set<string>();
  for (const group of Object.values(raw)) {
    for (const [key, model] of Object.entries(group)) {
      ids.add(model?.id ?? key.replace(/^chat:/, ''));
    }
  }
  return ids;
}

/** 剥注释——注释里提到旧名是为了解释历史，不参与对账。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const readSrc = (rel: string) =>
  stripComments(readFileSync(resolve(ROOT, rel), 'utf-8'));

/** 生产源码里所有出现 deepseek 模型 id 的位置（排除 URL 与文档链接）。 */
const SOURCES = [
  'packages/web/src/services/llm/builtinProviders.ts',
  'packages/web/src/services/llm/providerFactory.ts',
  'packages/web/src/config.ts',
  'packages/shared-utils/src/providerCatalog.ts',
  'apps/desktop/bundled/config-templates/providers.json.example',
] as const;

/**
 * ⭐ v1.0.40 / plan 196 P2-8 —— `builtinProviders.ts` **不再整文件扫正则**。
 *
 * ## 为什么改
 *
 * 目录里现在有「**别的厂商也提供 deepseek 模型**」的条目：
 *   - `qwen-token-plan-cn`（pi-ai 内置，模型 id 里有 `deepseek-v4.1-flash-1017`）
 *   - `siliconflow` / `huawei-maas`（我们自带的 OpenAI 兼容厂商）
 * 它们的 id **本来就不属于** `deepseek.json`（那是 DeepSeek 官方端点的目录），
 * 整文件正则会把它们误判成「漂移」。
 *
 * ## 判据没有变弱
 *
 * 原来要防的事故是「**我们自己的 deepseek 条目**用了 pi-ai 已改名的 id」。
 * 现在改成按条目判：`providerId === 'deepseek'` 的条目，其 `models` 必须
 * 全部属于 `deepseek.json` 真值 —— 恰好就是那一条链路，而且更准
 * （不再误伤别的厂商）。其余源码文件仍走整文件正则（它们没有多厂商目录）。
 */
const BUILTIN_CATALOG_SOURCE = 'packages/web/src/services/llm/builtinProviders.ts';

/**
 * 目录里 `providerId === 'deepseek'` 条目的越界模型 id（② 与 ②b 共用同一实现，
 * 避免「守卫用一份判据、自证用另一份判据」⇒ 自证恒绿）。
 */
function deepseekEntryOffenders(
  ids: Set<string>,
  providers: ReadonlyArray<{ providerId: string; models: readonly string[] }>,
): string[] {
  const offenders: string[] = [];
  for (const provider of providers) {
    if (provider.providerId !== 'deepseek') continue;
    for (const modelId of provider.models) {
      if (!ids.has(modelId)) offenders.push(`${BUILTIN_CATALOG_SOURCE}[deepseek]: ${modelId}`);
    }
  }
  return offenders;
}

/** 这些旧名只允许作为 chat.ts 归一化映射的**输入键**（历史持久化值）。 */
const LEGACY_ALIAS_SOURCE = 'packages/web/src/services/llm/chat.ts';
const LEGACY_ALIASES = new Set(['deepseek-chat', 'deepseek-reasoner']);

describe('pi-ai catalog 真值对账（防止升级漂移）', () => {
  it('① catalog 必须提供 deepseek 真值（读不到就是量具失效，不许跳过）', () => {
    const ids = readTruthIds();
    expect(ids.size, `pi-ai catalog 读不到模型：${CATALOG}`).toBeGreaterThan(0);
    expect(ids.has('deepseek-flash'), `pi-ai 目录已变，请同步更新硬编码表：${[...ids]}`).toBe(true);
  });

  it('② 生产源码里的 deepseek 模型 id 必须属于 catalog（旧名仅允许在归一化映射里）', () => {
    const ids = readTruthIds();
    const offenders: string[] = [];
    for (const rel of [...SOURCES, LEGACY_ALIAS_SOURCE]) {
      if (rel === BUILTIN_CATALOG_SOURCE) {
        offenders.push(...deepseekEntryOffenders(ids, BUILTIN_PROVIDERS));
        continue;
      }
      const src = readSrc(rel);
      const found = src.match(/deepseek-[a-z][a-z0-9.-]*/g) ?? [];
      for (const hit of new Set(found)) {
        if (ids.has(hit)) continue;
        if (rel === LEGACY_ALIAS_SOURCE && LEGACY_ALIASES.has(hit)) continue;
        offenders.push(`${rel}: ${hit}`);
      }
    }
    expect(
      offenders,
      `pi-ai 目录里没有这些 id（请按 catalog 真值更新，不要让陈旧名再进 pin）：\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('②b 自证：deepseek 条目一旦用了 pi-ai 已改名的旧 id，判据必须报出来', () => {
    const ids = readTruthIds();
    const mutated = [
      { providerId: 'deepseek', models: ['deepseek-flash', 'deepseek-chat'] },
      { providerId: 'siliconflow', models: ['deepseek-ai/DeepSeek-V3'] },
    ];
    const offenders = deepseekEntryOffenders(ids, mutated);
    expect(
      offenders,
      '判据没有牙齿：deepseek 条目里的旧名 deepseek-chat 必须被判为越界',
    ).toEqual([`${BUILTIN_CATALOG_SOURCE}[deepseek]: deepseek-chat`]);
    // 反向自证：**别的厂商**条目里的 deepseek 模型不算越界（这正是 P2-8 改判据的原因）。
    expect(
      deepseekEntryOffenders(ids, [{ providerId: 'siliconflow', models: ['deepseek-ai/DeepSeek-V3'] }]),
      '非 deepseek 条目被误判 ⇒ 又回到「整文件扫正则」的老毛病',
    ).toEqual([]);
  });

  it('③ 硬编码的 deepseek 端点不得再带已失效的 /v1 或 /anthropic 后缀', () => {
    const offenders: string[] = [];
    for (const rel of SOURCES) {
      const src = readSrc(rel);
      const bad = src.match(/https:\/\/api\.deepseek\.com\/(?:v1|anthropic)/g) ?? [];
      if (bad.length) offenders.push(`${rel}: ${[...new Set(bad)].join(', ')}`);
    }
    expect(offenders, `pi-ai 1.3.0 真值是 https://api.deepseek.com：\n${offenders.join('\n')}`).toEqual([]);
  });
});
