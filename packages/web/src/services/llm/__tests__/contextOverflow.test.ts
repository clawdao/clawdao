/**
 * ⭐⭐ v1.0.38（真机 2026-12-08）—— **上下文溢出必须说人话**的守卫。
 *
 * ## 真机现场
 *
 * 空间 AI 整理：649 个候选 ⇒ 任务说明 ≈ 18.3 万 token ⇒ 本地 ollama（窗口 65536）报
 *
 * ```
 * 处理失败: Gateway error: 500 Internal Server Error — {"error":"上下文恢复失败：
 * Context overflow recovery failed: Summarization failed: ollama API error (400):
 * {"message":"request (183253 tokens) exceeds the available context size (65536 tokens),
 * try increasing it","type":"invalid_request_error","param":null,"code":null}"}
 * ```
 *
 * 用户原话：「这个错误直接输出 JSON 不对，请输出小白用户能看得懂的错误信息」。
 *
 * ## 判据要点
 *
 * - 必须**认出**这是上下文溢出（而不是网关故障 / 没配模型）；
 * - 文案里**不许**出现 JSON、`invalid_request_error`、token 数字这类技术黑话；
 * - 必须给**可执行动作**（清临时目录 / 换大上下文模型 / 删一部分清单）；
 * - `isGuided` 必须是 false：它与配置无关，**不该弹「去配模型」引导**。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractGatewayErrorText,
  resolveChatFailure,
} from '../llmSetupPrompt';
import { CONTEXT_OVERFLOW_COPY, isContextOverflowText } from '../contextOverflow';
// ⭐ 直接引**共享实现**（sidecar 也引这一份）⇒ 断言「同源」不是靠肉眼。
import * as shared from '@clawdao/clawdao/shared/context-overflow';

/** 任意形态 → 文本 → 判定（与 `resolveChatFailure` 内部同一条路径）。 */
const isContextOverflowError = (input: unknown): boolean =>
  isContextOverflowText(extractGatewayErrorText(input));

/** 真机原样报错（一个字符都没改）。 */
const REAL_MACHINE_ERROR =
  'Gateway error: 500 Internal Server Error — {"error":"上下文恢复失败：' +
  'Context overflow recovery failed: Summarization failed: ollama API error (400): ' +
  '{"message":"request (183253 tokens) exceeds the available context size (65536 tokens), ' +
  'try increasing it","type":"invalid_request_error","param":null,"code":null}"}';

describe('⭐ 上下文溢出 ⇒ 人话（真机 2026-12-08）', () => {
  it('认得出真机那条报错', () => {
    expect(isContextOverflowError(REAL_MACHINE_ERROR)).toBe(true);
    expect(isContextOverflowError({ message: REAL_MACHINE_ERROR })).toBe(true);
    expect(isContextOverflowError(new Error(REAL_MACHINE_ERROR))).toBe(true);
  });

  it('⭐ resolveChatFailure 给的是人话，且不弹配置引导', () => {
    for (const attribution of ['official-gateway', 'other-provider'] as const) {
      const r = resolveChatFailure(REAL_MACHINE_ERROR, attribution);
      expect(r.isGuided, '上下文溢出与配置无关，不该弹引导').toBe(false);
      expect(r.copy).toBe(CONTEXT_OVERFLOW_COPY);
      // ⭐ 不许把技术黑话甩给用户
      expect(r.copy).not.toContain('invalid_request_error');
      expect(r.copy).not.toContain('183253');
      expect(r.copy).not.toContain('Gateway error');
      expect(r.copy).not.toContain('{');
      // ⭐ 必须说清「发生了什么」+「能做什么」
      expect(r.copy).toMatch(/内容太多/);
      expect(r.copy).toMatch(/上下文/);
      expect(r.copy).toMatch(/1\./);
      expect(r.copy).toMatch(/模型/);
    }
  });

  it('其它形态的上下文溢出也认得（各家措辞不同）', () => {
    for (const text of [
      'context_length_exceeded',
      'This model\'s maximum context length is 8192 tokens',
      'prompt is too long',
      '上下文超限',
    ]) {
      expect(isContextOverflowError(text), text).toBe(true);
    }
  });

  it('⚠️ 不能误伤：普通失败仍然如实显示原文（不许一律改写成人话）', () => {
    expect(isContextOverflowError('Gateway error: 500 Internal Server Error')).toBe(false);
    expect(isContextOverflowError('no api key')).toBe(false);
    expect(isContextOverflowError('')).toBe(false);
    expect(isContextOverflowError(undefined)).toBe(false);

    const r = resolveChatFailure('some unknown failure', 'other-provider');
    expect(r.isGuided).toBe(false);
    expect(r.copy).toBe('处理失败: some unknown failure');
  });
});

// ⭐⭐⭐ v1.0.39 / plan 171 D3 / §5 —— **判定必须与 sidecar 同源**。
//
// 取证（plan 171 §1 E4）：本仓曾有**两份**超窗判定 ——
// SDK 的 25 条正则（`pi-ai/dist/utils/overflow.js`）+ 渲染层的 8 条
// （`services/llm/contextOverflow.ts`）⇒ 两份各自漂移。
//
// ⇒ 现在唯一实现在 `@clawdao/clawdao/shared/context-overflow`，
//   渲染层只做 re-export ⇒ 「不可能再有两份」。
describe('⭐ plan 171 — 超窗判定只有一份（渲染层 = sidecar 同源）', () => {
  it('渲染层导出的常量 / 函数 **就是** shared 模块的那一个（同一个引用）', () => {
    expect(isContextOverflowText).toBe(shared.isContextOverflowText);
    expect(CONTEXT_OVERFLOW_COPY).toBe(shared.CONTEXT_OVERFLOW_COPY);
  });

  it('⭐ 源码守卫：超窗正则**只出现在 shared 模块里**', () => {
    // __tests__ → llm → services → src（3 级）
    const webSrc = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    // __tests__ → llm → services → src → web → packages（5 级）→ clawdao/src/shared
    const clawdaoShared = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '..', '..', '..', '..', '..', 'clawdao', 'src', 'shared',
    );
    const owner = join(clawdaoShared, 'context-overflow.ts');

    // ⭐ 挑一个**只有 shared 里才有**的措辞（ollama 真机命中那条）。
    const SENTINEL = 'exceeds the available context size';

    const offenders: string[] = [];
    for (const file of listSourceFiles(webSrc)) {
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue;
      const src = stripComments(readFileSync(file, 'utf-8'));
      if (!src.includes(SENTINEL)) continue;
      offenders.push(file.replace(webSrc, 'packages/web/src'));
    }
    for (const file of listSourceFiles(clawdaoShared)) {
      if (file === owner) continue;
      const src = stripComments(readFileSync(file, 'utf-8'));
      if (!src.includes(SENTINEL)) continue;
      offenders.push(file.replace(clawdaoShared, 'packages/clawdao/src/shared'));
    }

    expect(
      offenders,
      '超窗判定的措辞只允许出现在 shared/context-overflow.ts —— ' +
        '别的地方再写一份就会漂移（§10 单一机制）',
    ).toEqual([]);
  });

  it('shared 模块里的判定覆盖真机那条报错（与渲染层一致）', () => {
    expect(shared.isContextOverflowText(REAL_MACHINE_ERROR)).toBe(true);
    expect(shared.isContextOverflowText('no api key')).toBe(false);
  });
});

/** 递归列出 .ts / .tsx 源文件（排除 node_modules / __tests__）。 */
function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      listSourceFiles(p, out);
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(p);
    }
  }
  return out;
}

/** 剥掉注释（先剥再匹配 ⇒ 注释里提一句不算「第二份实现」）。 */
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
    if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code';
    }
    out += c; i++;
  }
  return out;
}
