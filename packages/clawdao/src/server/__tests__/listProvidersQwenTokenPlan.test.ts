/**
 * listProvidersQwenTokenPlan.test.ts —— plan 196 / P2-8（收录 qwen-token-plan-cn）
 *
 * ## 守的是什么
 *
 * `pi-chat.listProviders()` 的 `KNOWN_FALLBACK` 是「探测 pi-ai 已知 provider」
 * 的**白名单**：不在里面的 id 根本不会被 `getModels()` 试一次。
 *
 * pi-ai 1.3.0 起就内置了 `qwen-token-plan-cn`（阿里云百炼 Token Plan，19 个
 * 模型），但我们一直没收录 ⇒ `/api/llm/providers` 带不出它 ⇒ picker 只能显示
 * 渲染层静态表里的几个代表模型，用户也拿不到 pi-ai 目录里的窗口 / 思考格式。
 *
 * ## ⚠️ 为什么行为判据必须走**子进程**
 *
 * 本仓有测试文件用 `mock.module('@earendil-works/pi-ai/compat', …)` 桩掉整个
 * pi-ai compat 模块（`idempotencyHeaderSeam.test.ts`），而 bun 的 module mock 是
 * **进程级**的 ⇒ 同一次 `bun test` 里，排在它后面的任何「真调 `listProviders()`」
 * 都会读到**桩**（`getModels: () => [MODEL]`）。
 *
 * 实测（2026-12-18）：本文件第一版直接在测试进程里调 `listProviders()`，
 * 单跑绿、全量门禁**红**（桩里没有 `qwen4-max`）—— 被测对象是对的，坏的是量具。
 *
 * ⇒ 行为判据放到**子进程**里跑（干净模块图），本进程只做源码级 + 目录真值判据。
 *   不做「检测到桩就跳过」—— 那是「量具失效就跳过」，本仓明令禁止。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { stripComments } from './helpers/strip-comments';

/** `packages/clawdao`（`src/server/__tests__` → 上溯 3 级）。 */
const PKG_ROOT = resolve(import.meta.dir, '../../..');
const PI_CHAT_SRC = join(PKG_ROOT, 'src/server/pi-chat.ts');
const QWEN_DATA = join(
  PKG_ROOT,
  'deps/node_modules/@earendil-works/pi-ai/dist/providers/data/qwen-token-plan-cn.json',
);

/** 子进程探针：干净模块图里真调一次 `listProviders()`，只往 stdout 打一行 JSON。 */
const PROBE = `
const m = await import('./src/server/pi-chat.ts');
const ps = m.listProviders();
console.log(JSON.stringify(ps.map((p) => ({
  id: p.id,
  isLocal: p.isLocal,
  ids: p.models.map((x) => x.id),
}))));
`;

interface Probed {
  id: string;
  isLocal: boolean;
  ids: string[];
}

async function probeProviders(): Promise<Probed[]> {
  const proc = Bun.spawn(['bun', '--eval', PROBE], {
    cwd: PKG_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(code, `子进程探针失败：\n${stderr}`).toBe(0);
  const line = stdout.trim().split('\n').filter(Boolean).pop();
  expect(line, `子进程没有输出 JSON：\n${stdout}\n${stderr}`).toBeDefined();
  return JSON.parse(line!) as Probed[];
}

describe('listProviders · qwen-token-plan-cn', () => {
  test('① 源码级：KNOWN_FALLBACK 必须收录它（剥注释后判）', () => {
    const src = stripComments(readFileSync(PI_CHAT_SRC, 'utf-8'));
    const block = src.match(/KNOWN_FALLBACK[^=]*=\s*\[([\s\S]*?)\]/);
    expect(block, 'pi-chat.ts 里找不到 KNOWN_FALLBACK 数组（判据失去对象）').not.toBeNull();
    expect(
      block![1].includes("'qwen-token-plan-cn'"),
      'KNOWN_FALLBACK 里没有 qwen-token-plan-cn',
    ).toBe(true);
  });

  test('② 目录真值：sidecar 实际安装的 pi-ai 确实带这个 provider 与代表模型', () => {
    const raw = JSON.parse(readFileSync(QWEN_DATA, 'utf-8')) as Record<
      string,
      Record<string, { id?: string }>
    >;
    const ids = new Set<string>();
    for (const group of Object.values(raw)) {
      for (const [key, model] of Object.entries(group)) {
        ids.add(model?.id ?? key.replace(/^chat:/, ''));
      }
    }
    expect(ids.size, 'pi-ai 目录读不到模型（量具失效，不许跳过）').toBeGreaterThan(0);
    expect(ids.has('qwen4-max'), `pi-ai 目录里没有 qwen4-max：${[...ids].join(', ')}`).toBe(true);
  });

  test('③ 行为（子进程，干净模块图）：收录后真的带得出模型', async () => {
    const providers = await probeProviders();
    const hit = providers.find((p) => p.id === 'qwen-token-plan-cn');
    expect(hit, 'listProviders() 没有返回 qwen-token-plan-cn').toBeDefined();
    expect(hit!.isLocal).toBe(false);
    expect(hit!.ids.length, '收录了但一个模型都带不出来').toBeGreaterThan(0);
    expect(hit!.ids.includes('qwen4-max'), '代表模型没带出来').toBe(true);
  });

  test('④ 边界：我们自带的 OpenAI 兼容厂商不出现在 sidecar 列表里（真值在渲染层静态目录）', async () => {
    const ids = new Set((await probeProviders()).map((p) => p.id));
    for (const id of ['siliconflow', 'tencent-hunyuan', 'huawei-maas', 'baidu-qianfan', 'iflytek-spark']) {
      expect(ids.has(id), `${id} 不该出现在 sidecar 的 provider 列表里`).toBe(false);
    }
  });
});
