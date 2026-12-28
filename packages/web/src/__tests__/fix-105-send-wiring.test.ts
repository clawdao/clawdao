/**
 * __tests__/fix-105-send-wiring.test.ts — v1.0.34 / plan 105 G4
 *
 * 守卫的命题：**发送路径上的三道防线必须真的接在生产代码里**。
 *
 * ⚠️⚠️ **必须剥注释再匹配**（fix-39 M5 的教训）：
 * 「读源码的守卫」不剥注释 ⇒ 注释里写的 `sendGuard.begin(` 也会被当成
 * 真调用 ⇒ 守卫恒绿、变异直接漏过（本仓已踩三次：Δ155 / Δ164 / fix-39）。
 * ⇒ 用仓内**唯一**实现 `test-utils/stripSourceComments`。
 *
 * ⚠️ **防空抽**：先断言源文件存在且足够长，否则路径写错 / 正则失效时会
 * 「静默 0 匹配通过」（本仓的 check-file-length 脚本就有过这个病）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const SESSION_PANEL = join(__dirname, '../components/SessionPanel/index.tsx');
const AGENT_SERVER = join(__dirname, '../services/adapters/agent-server.ts');

function readSource(file: string): string {
  return readFileSync(file, 'utf8');
}

/** 取 `const handleSendMessage` 那一段的源码（到下一个顶层 `const ` 为止）。 */
function sliceFunction(src: string, marker: string): string {
  const start = src.indexOf(marker);
  expect(start, `源码里找不到 ${marker}`).toBeGreaterThan(-1);
  const rest = src.slice(start + marker.length);
  const next = rest.search(/\n {2}const \w/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('plan 105 G4 —— 发送路径接线守卫（源码级，剥注释）', () => {
  it('⭐⭐ 防空抽：源文件存在且足够长', () => {
    const panel = readSource(SESSION_PANEL);
    expect(panel.length).toBeGreaterThan(100_000);
    const adapter = readSource(AGENT_SERVER);
    expect(adapter.length).toBeGreaterThan(10_000);
  });

  it('⭐⭐⭐ 幂等闸门**真的被调用**（sendGuard.begin）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    expect(src).toContain('sendGuard.begin(');
    // ⭐ 而且必须**看结果**（只 begin 不判重 = 闸门形同虚设）
    expect(src).toContain('guardDecision.proceed');
  });

  it('⭐⭐⭐ 输入框在**第一个 await 之前**就被清空（箭头立刻变 STOP 的前提）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    const fn = sliceFunction(src, 'const handleSendMessage');
    const clearIdx = fn.indexOf("setMessageInput('')");
    const firstAwaitIdx = fn.search(/\bawait\b/);
    expect(clearIdx, 'handleSendMessage 里找不到清空输入框').toBeGreaterThan(-1);
    expect(firstAwaitIdx, 'handleSendMessage 里找不到 await').toBeGreaterThan(-1);
    // ⭐ 清空必须**早于**第一个 await
    expect(clearIdx).toBeLessThan(firstAwaitIdx);
  });

  it('⭐⭐⭐ 「正在派发」参与 ChatInput 的 isProcessing', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    expect(src).toContain('isProcessing={isChatProcessing || isSending}');
  });

  it('⭐⭐⭐ 发送入口**返回**流水线 Promise（目标延续的 await 仍然有效）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    const fn = sliceFunction(src, 'const handleSendMessage');
    // ⚠️ 若改成 `void (async () => {...})()` ⇒ `await handleSendMessage(steering)`
    // 立刻返回 ⇒ 目标延续的 inflight 闸门失效 ⇒ 可能自旋烧 token。
    expect(fn).toContain('return (async () => {');
  });

  it('⭐⭐⭐ 同内容重发判据真的被调用（hasLiveTurnWithFingerprint）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    expect(src).toContain('chatTaskRegistry.hasLiveTurnWithFingerprint(');
  });

  it('⭐⭐⭐ 角色路径用 beginTurn（**不是** register 的「覆盖」语义）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    const fn = sliceFunction(src, 'const chatWithCharacter');
    expect(fn).toContain('chatTaskRegistry.beginTurn({');
    // ⭐ 角色路径里**不许**再出现 register（它会杀掉上一轮 + 顶掉占位）
    expect(fn).not.toContain('chatTaskRegistry.register({');
  });

  it('⭐⭐⭐ 角色路径的 moduleKey **每轮唯一**（带 placeholderId）', () => {
    const src = stripSourceComments(readSource(SESSION_PANEL));
    const fn = sliceFunction(src, 'const chatWithCharacter');
    const idx = fn.indexOf('const charModuleKey =');
    expect(idx).toBeGreaterThan(-1);
    const line = fn.slice(idx, fn.indexOf('\n', idx));
    expect(line).toContain('${placeholderId}');
  });

  it('⭐⭐⭐ prompt 载荷封顶真的接在 FE → sidecar 的**唯一出口**上', () => {
    const src = stripSourceComments(readSource(AGENT_SERVER));
    // ⭐ 出线只调一个入口（剥 + 预算都在 `promptBudget.ts` 里）
    expect(src).toContain('applyPromptBudget(');
    // ⭐ 而那个入口**必须**真的两道闸都做（防止有人把它掏空成空函数）
    const budget = stripSourceComments(
      readSource(join(__dirname, '../services/chat/promptBudget.ts')),
    );
    expect(budget).toContain('stripInlineDataUrls(text ?? \'\')');
    expect(budget).toContain('enforcePromptBudget(stripped.text, maxChars)');
  });

  it('⭐⭐ 大图不再被内联进正文（attachmentPrompt 有上限）', () => {
    const src = stripSourceComments(
      readSource(join(__dirname, '../services/chat/attachmentPrompt.ts')),
    );
    expect(src).toContain('ATTACHMENT_IMAGE_INLINE_MAX_CHARS');
    // ⭐ 内联分支必须**带上限判断**
    expect(src).toMatch(/att\.data\.length\s*<=\s*ATTACHMENT_IMAGE_INLINE_MAX_CHARS/);
  });
});
