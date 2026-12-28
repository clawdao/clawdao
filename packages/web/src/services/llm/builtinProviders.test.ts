/**
 * builtinProviders.test.ts —— 厂商目录的**结构纪律**守卫（v1.0.40 / plan 196 P2-8）
 *
 * ## 为什么需要它
 *
 * P2-8 给目录加了两样东西，两样都会**静默失效**：
 *
 *   1. 新分组 `china-compat`（pi-ai 没有、我们自带的国内 OpenAI 兼容厂商）。
 *      分组顺序曾在 `ApiProviderConfigForm` 里硬编码 ⇒ 新分组会**整组消失**
 *      （条目在，但没有分组头就渲染不出来），测试全绿、用户看不到。
 *   2. `modelWindows`（自带窗口）。漏写一个模型 ⇒ 该模型落 SDK 的 128k 兜底 /
 *      `pi-chat` 合成兜底的 32k ⇒ 窗口错配，**不报错**、只是行为不对。
 *
 * 所以这里的每条判据都钉在「静默失效」上，而不是「类型对不对」（类型由 tsc 管）。
 *
 * ## 量具纪律（AGENTS.md）
 *
 * - 真值**现读** pi-ai 实际安装的目录 JSON，不写死历史值；
 *   读不到就**失败**（不许跳过 —— 跳过等于量具失效）。
 * - 源码级判据**先剥注释**再匹配（否则守卫恒绿）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  BUILTIN_PROVIDERS,
  BUILTIN_PROVIDERS_BY_ID,
  PROVIDER_GROUP_LABELS,
  PROVIDER_GROUP_ORDER,
  builtinModelMeta,
  type BuiltinProvider,
} from './builtinProviders';

/** 仓库根（…/packages/web/src/services/llm → 上溯 5 级）。 */
const REPO_ROOT = resolve(__dirname, '../../../../..');
const PI_DATA_DIR = resolve(
  REPO_ROOT,
  'node_modules/@earendil-works/pi-ai/dist/providers/data',
);
const FORM_SOURCE = resolve(
  REPO_ROOT,
  'packages/web/src/components/model-management/ApiProviderConfigForm.tsx',
);

/** 剥注释 —— 注释里会提到旧写法（解释历史），不参与判据。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 从 pi-ai 实际安装的目录 JSON 现读真值（结构：{ api: { 'chat:<id>': Model } }）。 */
function readPiCatalog(file: string): { ids: Set<string>; baseUrls: Set<string> } {
  const path = resolve(PI_DATA_DIR, file);
  expect(
    existsSync(path),
    `读不到 pi-ai 目录真值（量具失效，不许跳过）：${path}`,
  ).toBe(true);
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as Record<
    string,
    Record<string, { id?: string; baseUrl?: string }>
  >;
  const ids = new Set<string>();
  const baseUrls = new Set<string>();
  for (const group of Object.values(raw)) {
    for (const [key, model] of Object.entries(group)) {
      ids.add(model?.id ?? key.replace(/^chat:/, ''));
      if (model?.baseUrl) baseUrls.add(model.baseUrl);
    }
  }
  return { ids, baseUrls };
}

const chinaCompat = BUILTIN_PROVIDERS.filter((p) => p.group === 'china-compat');

describe('厂商目录 · 分组结构', () => {
  it('① 分组顺序与标签互相覆盖，且覆盖目录里出现过的每个 group', () => {
    const orderSet = new Set(PROVIDER_GROUP_ORDER);
    expect(orderSet.size, 'PROVIDER_GROUP_ORDER 里有重复项').toBe(
      PROVIDER_GROUP_ORDER.length,
    );
    for (const group of PROVIDER_GROUP_ORDER) {
      expect(
        PROVIDER_GROUP_LABELS[group],
        `分组 ${group} 在顺序里但没有标签 ⇒ 侧栏会渲染出空标题`,
      ).toBeTruthy();
    }
    const used = new Set(BUILTIN_PROVIDERS.map((p) => p.group));
    for (const group of used) {
      expect(
        orderSet.has(group),
        `有条目用了分组 ${group}，但它不在 PROVIDER_GROUP_ORDER 里 ⇒ 整组不显示`,
      ).toBe(true);
    }
    // 反向：顺序里的每个分组都真的有条目（否则是死分组）。
    for (const group of PROVIDER_GROUP_ORDER) {
      expect(used.has(group), `分组 ${group} 没有任何条目`).toBe(true);
    }
  });

  it('② providerId / displayName 唯一（displayName 是 providerIdFromDisplayName 的精确键）', () => {
    const ids = BUILTIN_PROVIDERS.map((p) => p.providerId);
    const names = BUILTIN_PROVIDERS.map((p) => p.displayName);
    expect(new Set(ids).size, `providerId 重复：${ids.join(', ')}`).toBe(ids.length);
    expect(new Set(names).size, `displayName 重复：${names.join(', ')}`).toBe(names.length);
    // BY_ID 索引必须与数组一致（重复 id 会让后写覆盖先写）。
    expect(Object.keys(BUILTIN_PROVIDERS_BY_ID).length).toBe(BUILTIN_PROVIDERS.length);
  });

  it('③ 新分组必须真的存在（防止整组被误删后守卫跟着变绿）', () => {
    expect(
      chinaCompat.length,
      'china-compat 分组一条都没有 ⇒ P2-8 的「国内主流（OpenAI 兼容）」没落地',
    ).toBeGreaterThan(0);
  });
});

describe('厂商目录 · china-compat（自带端点 + 自带窗口）', () => {
  it('④ 每个条目都是 OpenAI 兼容、https 端点、且至少一个模型', () => {
    for (const p of chinaCompat) {
      expect(p.defaultApi, `${p.providerId} 必须显式声明 openai-completions`).toBe(
        'openai-completions',
      );
      expect(
        p.baseUrl.startsWith('https://'),
        `${p.providerId} 的 baseUrl 不是 https：${p.baseUrl}`,
      ).toBe(true);
      expect(p.models.length, `${p.providerId} 没有预置模型`).toBeGreaterThan(0);
      expect(p.docUrl, `${p.providerId} 缺 docUrl`).toBeTruthy();
    }
  });

  it('⑤ 每个预置模型都必须自带窗口（漏一个 = 静默落 128k / 32k 兜底）', () => {
    for (const p of chinaCompat) {
      const windows = p.modelWindows ?? {};
      for (const modelId of p.models) {
        expect(
          windows[modelId],
          `${p.providerId}/${modelId} 没有预置窗口 ⇒ 用户会被兜底窗口静默坑到`,
        ).toBeDefined();
      }
    }
  });

  it('⑥ 窗口值必须是正整数，且 maxTokens ≤ contextWindow', () => {
    for (const p of chinaCompat) {
      for (const [modelId, win] of Object.entries(p.modelWindows ?? {})) {
        const where = `${p.providerId}/${modelId}`;
        expect(Number.isInteger(win.contextWindow), `${where} contextWindow 非整数`).toBe(true);
        expect(win.contextWindow, `${where} contextWindow 必须 > 0`).toBeGreaterThan(0);
        if (win.maxTokens !== undefined) {
          expect(Number.isInteger(win.maxTokens), `${where} maxTokens 非整数`).toBe(true);
          expect(win.maxTokens, `${where} maxTokens 必须 > 0`).toBeGreaterThan(0);
          expect(
            win.maxTokens,
            `${where} maxTokens(${win.maxTokens}) > contextWindow(${win.contextWindow})`,
          ).toBeLessThanOrEqual(win.contextWindow);
        }
      }
    }
  });

  it('⑦ 只有 china-compat 能声明 modelWindows（其余是 pi-ai 真值，不许覆盖）', () => {
    const offenders = BUILTIN_PROVIDERS.filter(
      (p) => p.group !== 'china-compat' && p.modelWindows !== undefined,
    ).map((p) => p.providerId);
    expect(
      offenders,
      `这些厂商 pi-ai 目录里有真值，显式窗口会覆盖它（providerSync 的显式值优先）：${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('⑧ builtinModelMeta：没有预置 ⇒ undefined（不许用空对象冒充「声明过」）', () => {
    const withWindows = chinaCompat[0];
    expect(builtinModelMeta(withWindows)).toBeDefined();
    // 拷贝语义：改返回值不能污染目录。
    const meta = builtinModelMeta(withWindows)!;
    const firstId = Object.keys(meta)[0];
    const before = meta[firstId].contextWindow;
    meta[firstId].contextWindow = 1;
    expect(builtinModelMeta(withWindows)![firstId].contextWindow).toBe(before);

    const withoutWindows: BuiltinProvider = { ...withWindows, modelWindows: undefined };
    expect(builtinModelMeta(withoutWindows)).toBeUndefined();
  });
});

describe('厂商目录 · qwen-token-plan-cn 与 pi-ai 真值对账', () => {
  const entry = BUILTIN_PROVIDERS_BY_ID['qwen-token-plan-cn'];

  it('⑨ 条目存在（pi-ai 1.10.0 内置，用户不该再手工加 Aliyun 端点）', () => {
    expect(entry, 'builtinProviders 里没有 qwen-token-plan-cn').toBeDefined();
  });

  it('⑩ baseUrl 与模型 id 必须属于 pi-ai 实际安装的目录（防升级漂移）', () => {
    const truth = readPiCatalog('qwen-token-plan-cn.json');
    expect(truth.ids.size, 'pi-ai 目录读不到模型').toBeGreaterThan(0);
    expect(
      truth.baseUrls.has(entry.baseUrl),
      `baseUrl 与 pi-ai 真值不符：${entry.baseUrl}（真值：${[...truth.baseUrls].join(', ')}）`,
    ).toBe(true);
    const offenders = entry.models.filter((id) => !truth.ids.has(id));
    expect(
      offenders,
      `这些模型 id 不在 pi-ai 目录里（请按真值更新）：${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('⑪ 不许给它写 modelWindows（pi-ai 真值优先，显式值会覆盖它）', () => {
    expect(entry.modelWindows).toBeUndefined();
  });
});

describe('厂商目录 · 表单不再硬编码分组顺序', () => {
  it('⑫ ApiProviderConfigForm 必须消费 PROVIDER_GROUP_ORDER', () => {
    const src = stripComments(readFileSync(FORM_SOURCE, 'utf-8'));
    expect(
      src.includes('PROVIDER_GROUP_ORDER'),
      '表单没有引用 PROVIDER_GROUP_ORDER ⇒ 新分组会整组不显示',
    ).toBe(true);
    expect(
      /\[(['"]global['"]\s*,\s*['"]china['"]\s*,\s*['"]cloud['"]\s*,\s*['"]local['"])\]/.test(src),
      '表单里又出现了硬编码的分组数组 ⇒ 与 PROVIDER_GROUP_ORDER 构成第二份真值',
    ).toBe(false);
  });
});
