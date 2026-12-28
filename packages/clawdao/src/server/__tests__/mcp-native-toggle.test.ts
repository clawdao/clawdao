/**
 * mcp-native-toggle.test.ts —— v1.0.39 / plan 172 W2-5 守卫（假能力收口）。
 *
 * 守的是「`CLAWDAO_PI_NATIVE_MCP=0` ⇒ 提示词里**不出现** MCP 工具目录」。
 *
 * ── 假能力的形态（M10）──────────────────────────────────────────────────
 *
 * 渲染侧把「MCP 工具目录」拼进 systemPrompt；sidecar 在原生 MCP 关掉时
 * **不注册** MCP 桥接 ⇒ 会话里一个 `mcp__*` 工具都没有
 * ⇒ 提示词却还在列那些工具 ⇒ 模型以为「有」→ 真去调 → 没有 ⇒ **假能力**。
 *
 * ── 单一机制（coding-standards §10）────────────────────────────────────
 *
 * 「原生 MCP 开没开」**全仓只有一处判定** = `shared/mcp-native-toggle.ts`。
 * ⛔ 守卫会**扫源码**：`pi-runtime.ts` 里不许再出现字面量
 *   `CLAWDAO_PI_NATIVE_MCP === '0'`（那正是「两处各判一次」的形态）。
 *
 * @module server/__tests__/mcp-native-toggle
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './helpers/strip-comments';
import {
  isNativeMcpEnabled,
  stripMcpToolCatalog,
  wrapMcpToolCatalog,
  MCP_CATALOG_BEGIN,
  MCP_CATALOG_END,
  NATIVE_MCP_ENV_KEY,
} from '../../shared/mcp-native-toggle';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, '..');

// ⭐ 统一用仓内唯一的剥注释实现（状态机；正则版会被字符串里的 // 误截断
//   ⇒ 守卫恒绿、变异漏过 —— 本仓已在同坑栽过 3 次）。

describe('plan 172 W2-5 —— 原生 MCP 开关的单一判定', () => {
  it('⭐ 只有显式 "0" 才算关掉（其它取值都算开着）', () => {
    expect(isNativeMcpEnabled({})).toBe(true);
    expect(isNativeMcpEnabled({ [NATIVE_MCP_ENV_KEY]: '1' })).toBe(true);
    expect(isNativeMcpEnabled({ [NATIVE_MCP_ENV_KEY]: 'true' })).toBe(true);
    expect(isNativeMcpEnabled({ [NATIVE_MCP_ENV_KEY]: '0' })).toBe(false);
  });

  it('⭐ 剔除工具目录：标记区块整段消失，其它内容不动', () => {
    const prompt = [
      '前面的话',
      wrapMcpToolCatalog('## MCP 工具目录\n\n### server-a — 某服务'),
      '后面的话',
    ].join('\n\n');

    const stripped = stripMcpToolCatalog(prompt);
    expect(stripped).not.toContain('MCP 工具目录');
    expect(stripped).not.toContain(MCP_CATALOG_BEGIN);
    expect(stripped).not.toContain(MCP_CATALOG_END);
    expect(stripped).toContain('前面的话');
    expect(stripped).toContain('后面的话');
  });

  it('⭐ 没有目录的提示词原样返回（不误伤）', () => {
    const prompt = '普通提示词，没有 MCP 目录';
    expect(stripMcpToolCatalog(prompt)).toBe(prompt);
  });

  it('⭐ 目录标记缺失结束标记 ⇒ 剔到末尾（宁可多剔，不留半截目录）', () => {
    const prompt = `前面\n\n${MCP_CATALOG_BEGIN}\n## MCP 工具目录\n### 半截`;
    const stripped = stripMcpToolCatalog(prompt);
    expect(stripped).not.toContain('MCP 工具目录');
    expect(stripped).toContain('前面');
  });
});

describe('plan 172 W2-5 —— sidecar 的装配处真的用了同一个判据', () => {
  const src = stripComments(readFileSync(join(SERVER_DIR, 'pi-runtime.ts'), 'utf-8'));

  it('⭐ pi-runtime 用 `isNativeMcpEnabled(process.env)` 决定要不要注册 MCP 桥接', () => {
    expect(src).toContain('isNativeMcpEnabled(process.env)');
  });

  it('⭐ pi-runtime 用 `stripMcpToolCatalog` 把工具目录从提示词里剔掉', () => {
    expect(src).toContain('stripMcpToolCatalog');
  });

  it('⭐⭐ 全仓只有这一处判定：pi-runtime 里不许再出现字面量 `=== \'0\'`', () => {
    expect(
      src.includes("CLAWDAO_PI_NATIVE_MCP === '0'"),
      'pi-runtime 里又写了一次字面量判定 ⇒ 单一机制被打破（改一处、另一处漂）',
    ).toBe(false);
  });

  it('⭐ 关掉 ⇒ 装配后的提示词里零 MCP 目录（端到端口径）', () => {
    // 模拟渲染侧送来的提示词（带目录）+ sidecar 的剔除逻辑。
    const incoming = `你是 ClawDao 的 CEO。\n\n${wrapMcpToolCatalog(
      '## MCP 工具目录（自动调用 — Pi 原生多轮）\n\n### tencent-docs — 腾讯文档',
    )}\n\n其它内容`;
    const off = isNativeMcpEnabled({ [NATIVE_MCP_ENV_KEY]: '0' })
      ? incoming
      : stripMcpToolCatalog(incoming);
    expect(off).not.toContain('MCP 工具目录');
    expect(off).not.toContain('tencent-docs');
    expect(off).toContain('其它内容');

    // 开着 ⇒ 原样保留（不能误剔）。
    const on = isNativeMcpEnabled({}) ? incoming : stripMcpToolCatalog(incoming);
    expect(on).toContain('MCP 工具目录');
  });
});
