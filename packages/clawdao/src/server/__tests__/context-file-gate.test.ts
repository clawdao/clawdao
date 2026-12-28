/**
 * context-file-gate.test.ts — v1.0.35
 *
 * 钉住「SDK 上下文文件注入闸门」（`server/context-file-gate.ts`）。
 *
 * ## 背景（2026-11-17 真机事故）
 *
 * 用户报「我这是开启的新会话，怎么出现上下文达到上限？」
 * ⇒ 取证（只读真机）：`~/ClawDao/sessions/employee:6f0f0b76-…:fe2c6592-….jsonl`
 * 那个**全新**员工会话（只有 1 条 user 消息）的**第一轮**
 * `usage.input = 114,893` tokens ⇒ **一次性占掉 128k 窗口的 89.8%**。
 *
 * 根因：Pi SDK 的 `resource-loader.js` → `loadContextFileFromDir()` 对
 * 项目上下文文件（`AGENTS.md`）是 **`readFileSync` 全文，无任何长度上限**
 * ⇒ 注入进 `system.sections.project_context`（当时 232,993 字符）。
 *
 * ⇒ 本闸门是**治本**的那一刀（压住固定前缀），而不是靠压缩救场
 * （压缩明确排除 system 消息，压不动前缀）。
 *
 * ## 守卫设计上的两条纪律
 *
 * 1. ⭐ **源码级判据必须先剥注释** —— 否则守卫会命中「注释里解释为什么要这么改」
 *    的字面量 ⇒ 恒绿 / 假红。本仓已踩同款坑 3 次（Δ155 / Δ164 / fix-39 M5）。
 * 2. ⭐ **量具只证明它声称的那件事** —— 每个断言都要能被一次**定向变异**打红。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  DEFAULT_MAX_CONTEXT_FILE_CHARS,
  buildTruncationNotice,
  gateContextFiles,
  getLastContextFileGateStats,
  truncateContextFileContent,
} from '../context-file-gate';
import { stripComments } from './helpers/strip-comments';

/** 仓库根（`packages/clawdao/src/server/__tests__` → 上溯 5 层）。 */
const REPO_ROOT = resolve(import.meta.dir, '../../../../..');
const PI_RUNTIME_SRC = join(REPO_ROOT, 'packages/clawdao/src/server/pi-runtime.ts');
const AGENTS_MD = join(REPO_ROOT, 'AGENTS.md');

describe('context-file-gate · 截断语义', () => {
  test('未超限的文件原样返回（一个字节都不改）', () => {
    const file = { path: '/tmp/AGENTS.md', content: 'x'.repeat(100) };
    const out = truncateContextFileContent(file, 200);
    expect(out).toEqual(file);
    expect(out.content).toBe(file.content);
  });

  test('恰好等于上限 ⇒ 不截断', () => {
    const content = 'y'.repeat(200);
    const out = truncateContextFileContent({ path: '/tmp/A.md', content }, 200);
    expect(out.content).toBe(content);
  });

  test('超限 ⇒ 保留前 limitChars + 追加指引块', () => {
    const content = 'z'.repeat(500);
    const out = truncateContextFileContent({ path: '/tmp/A.md', content }, 200);
    expect(out.content.startsWith('z'.repeat(200))).toBe(true);
    expect(out.content.length).toBeGreaterThan(200);
    expect(out.content.length).toBeLessThan(content.length);
  });

  test('⭐ 指引块必须写明「完整版在哪」+「先 read/grep」——不许静默丢信息', () => {
    const notice = buildTruncationNotice('/repo/AGENTS.md', 232_993, 24_000);
    // 路径
    expect(notice).toContain('/repo/AGENTS.md');
    // 原始规模与保留规模
    expect(notice).toContain('232,993');
    expect(notice).toContain('24,000');
    // 明确指引「去取全文」，而不是让模型误以为已读完
    expect(notice).toContain('read');
    expect(notice).toContain('grep');
    expect(notice).toContain('索引，不是全文');
  });

  test('⭐ 截断后必须**同时**保留原路径（模型要能自己找到完整版）', () => {
    const out = truncateContextFileContent({ path: '/abs/path/AGENTS.md', content: 'a'.repeat(400) }, 100);
    expect(out.content).toContain('/abs/path/AGENTS.md');
  });
});

describe('context-file-gate · 逐文件判定', () => {
  test('一个超限、一个不超 ⇒ 只动超限那个', () => {
    const small = { path: '/a/CLAUDE.md', content: 'small' };
    const big = { path: '/a/AGENTS.md', content: 'b'.repeat(1000) };
    const out = gateContextFiles({ agentsFiles: [small, big] }, 200);
    expect(out.agentsFiles[0].content).toBe('small');
    expect(out.agentsFiles[1].content).not.toBe(big.content);
    expect(out.agentsFiles[1].content.length).toBeLessThan(big.content.length);
  });

  test('⚠️ 契约形状与 SDK 的 `agentsFilesOverride` 一致', () => {
    const out = gateContextFiles({ agentsFiles: [] });
    expect(Object.keys(out)).toEqual(['agentsFiles']);
    expect(Array.isArray(out.agentsFiles)).toBe(true);
  });

  test('空输入不炸', () => {
    expect(gateContextFiles({ agentsFiles: [] }).agentsFiles).toEqual([]);
    expect(gateContextFiles({ agentsFiles: [] as never }).agentsFiles).toEqual([]);
  });

  test('统计口径：truncated / passedThrough / 前后总量', () => {
    const out = gateContextFiles(
      { agentsFiles: [{ path: '/a/AGENTS.md', content: 'b'.repeat(1000) }, { path: '/a/CLAUDE.md', content: 'ok' }] },
      200,
    );
    const stats = getLastContextFileGateStats();
    expect(stats).toBeDefined();
    expect(stats!.truncated).toHaveLength(1);
    expect(stats!.truncated[0].path).toBe('/a/AGENTS.md');
    expect(stats!.truncated[0].originalChars).toBe(1000);
    expect(stats!.passedThrough).toEqual(['/a/CLAUDE.md']);
    expect(stats!.originalTotalChars).toBe(1002);
    expect(stats!.gatedTotalChars).toBe(
      out.agentsFiles.reduce((s, f) => s + f.content.length, 0),
    );
    expect(stats!.gatedTotalChars).toBeLessThan(stats!.originalTotalChars);
  });
});

describe('context-file-gate · 真机回归（防复发）', () => {
  test('⭐ 仓库当前的 AGENTS.md 必须**低于**闸门上限 ⇒ 不触发截断', () => {
    const real = readFileSync(AGENTS_MD, 'utf-8');
    expect(real.length).toBeLessThanOrEqual(DEFAULT_MAX_CONTEXT_FILE_CHARS);
  });

  test('⭐ 事故体积（366KB / 232,993 字符）喂进去 ⇒ 必须被压到上限内', () => {
    // 复刻事故现场：修 3 之前 clawdao/AGENTS.md 的真实规模
    const historical = 'x'.repeat(232_993);
    const out = gateContextFiles({ agentsFiles: [{ path: '/repo/AGENTS.md', content: historical }] });
    const kept = out.agentsFiles[0].content.length;
    expect(kept).toBeLessThanOrEqual(DEFAULT_MAX_CONTEXT_FILE_CHARS + 600);
    // 至少压掉 89%（89.8% 是事故当天的真实占比）
    expect(kept / historical.length).toBeLessThan(0.11);
  });

  test('⭐ 修 1 必须真的接在 SDK 的资源加载钩子上（源码级，先剥注释）', () => {
    const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    // ⚠️ 判据必须是「**赋值**」而不是「字符串存在」——
    //    否则 `import { gateContextFiles }` 这一行就能让守卫恒绿（ABAB M2 已证）。
    expect(src).toMatch(/agentsFilesOverride\s*:\s*gateContextFiles/);
  });

  test('⭐ 不许退回 `noContextFiles: true`（那会把项目规范整段删掉）', () => {
    const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    expect(src).not.toContain('noContextFiles');
  });
});
