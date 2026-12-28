/**
 * `__tests__/context-window-resolution.test.ts` —— v1.0.39 / plan 171 D1②：
 * **上下文窗口解析的唯一实现**的守卫。
 *
 * ## 覆盖（plan 171 §5）
 *
 * | # | 断言 | 为什么重要 |
 * |---|---|---|
 * | ① | 本地模型**未声明**窗口 ⇒ **保守值**（不是 128000） | D1 的核心：170 §1.3 的「假装 128k」 |
 * | ② | 本地模型**已声明**窗口 ⇒ **原值** | 用户声明优先 |
 * | ③ | **远程**模型未声明 ⇒ `undefined`（SDK 仍兜底 128000） | ⭐ **不许误伤远程**（§4.5） |
 * | ④ | 内置目录真值 / 已知模型窗口表真值优先于保守值 | 「要么真值、要么保守兜底」 |
 * | ⑤ | 源码守卫：`32768` 只出现在 `context-window.ts` | §10 单一机制：不许有第二份默认窗口 |
 * | ⑥ | 端到端：`syncModelsJson` 把保守值写进 `models.json` | 真链路（不是只测纯函数） |
 *
 * ## 量具纪律（AGENTS.md）
 *
 * - 源码守卫**先剥注释再匹配**（否则注释里提一句数字就恒绿 / 恒红）。
 * - 数值**现读真文件**，不写死历史值。
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

import {
  CONSERVATIVE_LOCAL_CONTEXT_WINDOW,
  resolveContextWindow,
} from '../context-window';
import { syncModelsJson, type SyncedProvider } from '../pi-runtime';

// ── 源码扫描 helper ────────────────────────────────────────────────────

const SERVER_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLAWDAO_SRC = resolve(SERVER_SRC, '..', '..');

/** 递归列出 .ts / .tsx 源文件（排除测试与 node_modules）。 */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__' || entry === 'dist') continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      sourceFiles(p, out);
    } else if (
      (entry.endsWith('.ts') || entry.endsWith('.tsx')) &&
      !entry.endsWith('.test.ts') &&
      !entry.endsWith('.test.tsx') &&
      !entry.endsWith('.d.ts')
    ) {
      out.push(p);
    }
  }
  return out;
}

/**
 * ⭐ 剥掉注释（**含字符串里的 `//`**，别把 URL 当注释）。
 *
 * AGENTS.md「量具纪律」：读源码的守卫**必须先剥注释再匹配**。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  type State = 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl';
  let state: State = 'code';
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && c2 === '*') { state = 'block'; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c; i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; }
      i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += '\n';
      i++; continue;
    }
    // 字符串态
    if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code';
    }
    out += c; i++;
  }
  return out;
}

/** 保守窗口的字面量（两种写法都算：32768 / 32_768）。 */
const CONSERVATIVE_LITERAL = /32_?768/;

describe('plan 171 D1② — 上下文窗口解析（唯一实现）', () => {
  test('① 本地模型未声明窗口 ⇒ 保守值（**不是** 128000）', () => {
    const r = resolveContextWindow({ providerKind: 'local' });
    expect(r.source).toBe('conservative');
    expect(r.contextWindow).toBe(CONSERVATIVE_LOCAL_CONTEXT_WINDOW);
    // ⭐ 破坏点：回到「假装 128k」⇒ 未声明的本地模型又被当成 128k
    expect(r.contextWindow).not.toBe(128_000);
  });

  test('② 本地模型已声明窗口 ⇒ 原值（用户声明优先）', () => {
    const r = resolveContextWindow({ declaredContextWindow: 65_536, providerKind: 'local' });
    expect(r.source).toBe('declared');
    expect(r.contextWindow).toBe(65_536);
  });

  test('③ ⭐ 远程模型未声明 ⇒ undefined（SDK 仍兜底 128000 ⇒ 远程逐字不变）', () => {
    for (const providerKind of ['api', 'cloud', 'remote', undefined] as const) {
      const r = resolveContextWindow({ providerKind });
      expect(r.source, String(providerKind)).toBe('unknown');
      expect(r.contextWindow, String(providerKind)).toBeUndefined();
    }
  });

  test('④ 内置目录真值 / 已知模型窗口表真值 **优先于** 保守值', () => {
    const fromBuiltin = resolveContextWindow({
      providerKind: 'local',
      builtinContextWindow: 262_144,
    });
    expect(fromBuiltin.source).toBe('builtin');
    expect(fromBuiltin.contextWindow).toBe(262_144);

    const fromKnown = resolveContextWindow({
      providerKind: 'local',
      knownContextWindow: 1_000_000,
    });
    expect(fromKnown.source).toBe('known');
    expect(fromKnown.contextWindow).toBe(1_000_000);

    // 内置目录优先于已知表（与今天的顺序一致）。
    const both = resolveContextWindow({
      providerKind: 'local',
      builtinContextWindow: 262_144,
      knownContextWindow: 1_000_000,
    });
    expect(both.source).toBe('builtin');
    expect(both.contextWindow).toBe(262_144);
  });

  test('④b 远程命中真值时用真值（不受「保守」影响）', () => {
    const r = resolveContextWindow({ providerKind: 'remote', builtinContextWindow: 200_000 });
    expect(r.source).toBe('builtin');
    expect(r.contextWindow).toBe(200_000);
  });

  test('⑤ ⭐ 源码守卫：保守窗口的字面量只允许出现在 `context-window.ts`', () => {
    const owner = resolve(SERVER_SRC, 'context-window.ts');
    const offenders: string[] = [];
    for (const file of sourceFiles(CLAWDAO_SRC)) {
      const code = stripComments(readFileSync(file, 'utf-8'));
      if (!CONSERVATIVE_LITERAL.test(code)) continue;
      if (file === owner) continue;
      // ⭐ 只在「**谈上下文窗口**」的文件里才算违规。
      //
      //   `tool-result-truncation.ts` 里的 `maxChars: 32_768` 是**字符上限**
      //   （单条工具结果截断），与上下文窗口无关 ⇒ 不算重复实现。
      //   判据 = 剥注释后仍出现 `contextWindow`（窗口这个词）。
      if (!/contextWindow/.test(code)) continue;
      offenders.push(file.replace(CLAWDAO_SRC, 'packages/clawdao/src'));
    }
    expect(
      offenders,
      '保守窗口的默认值只允许有**一份**（server/context-window.ts）—— ' +
        '别的地方再写一份就会漂移（§10 单一机制）',
    ).toEqual([]);
  });

  test('⑤b ⭐ 源码守卫：`CONSERVATIVE_LOCAL_CONTEXT_WINDOW` 只在 `context-window.ts` 里定义', () => {
    const owner = resolve(SERVER_SRC, 'context-window.ts');
    const offenders: string[] = [];
    for (const file of sourceFiles(CLAWDAO_SRC)) {
      const code = stripComments(readFileSync(file, 'utf-8'));
      if (!/const\s+CONSERVATIVE_LOCAL_CONTEXT_WINDOW\b/.test(code)) continue;
      if (file === owner) continue;
      offenders.push(file.replace(CLAWDAO_SRC, 'packages/clawdao/src'));
    }
    expect(offenders, '保守窗口常量只能有一处定义').toEqual([]);
  });
});

describe('plan 171 D1② — 端到端（syncModelsJson → models.json）', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-ctx-window-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const NO_CATALOG = {
    lookup: () => undefined,
  } as unknown as Parameters<typeof syncModelsJson>[1] extends undefined ? never : any;

  function readModels(): { providers: Record<string, any> } {
    return JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
  }

  test('本地 provider 未声明窗口 ⇒ models.json 里落保守值', async () => {
    await syncModelsJson(
      [
        {
          id: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          category: 'local',
          models: [{ id: 'qwen3:8b' }],
        },
      ] as SyncedProvider[],
      { configHome: dir, catalog: NO_CATALOG },
    );
    const model = readModels().providers['ollama'].models[0];
    expect(model.contextWindow).toBe(CONSERVATIVE_LOCAL_CONTEXT_WINDOW);
  });

  test('⭐ 远程 provider 未声明窗口 ⇒ models.json 里**不写** contextWindow（SDK 仍兜底 128000）', async () => {
    await syncModelsJson(
      [
        {
          id: 'some-remote',
          baseUrl: 'https://api.example.com/v1',
          category: 'api',
          models: [{ id: 'remote-model' }],
        },
      ] as SyncedProvider[],
      { configHome: dir, catalog: NO_CATALOG },
    );
    const model = readModels().providers['some-remote'].models[0];
    expect(model.contextWindow).toBeUndefined();
  });

  test('远程 provider 显式声明窗口 ⇒ 原值透传', async () => {
    await syncModelsJson(
      [
        {
          id: 'some-remote',
          baseUrl: 'https://api.example.com/v1',
          category: 'api',
          models: [{ id: 'remote-model', contextWindow: 1_000_000 }],
        },
      ] as SyncedProvider[],
      { configHome: dir, catalog: NO_CATALOG },
    );
    const model = readModels().providers['some-remote'].models[0];
    expect(model.contextWindow).toBe(1_000_000);
  });
});
