/**
 * plan 100 —— 员工会话「逐 token `updateMessage`」写放大的**接线守卫**。
 *
 * ── 为什么要守「接线」而不是只守模块 ────────────────────────────────────
 * 现场（2026-11-07，生产包 1.0.34，`index-oY8igf_t.js`）：
 *   React #185 的栈底是 `SessionPanel` 的 `employeeSession.subscribe`
 *   → `dispatch(updateMessage({ content: textBuffer }))`（每个 text 增量一次）。
 *
 * `streamDispatchThrottle.ts` 早在 plan 065 就写好了，**9 条测试全绿**，
 * 但在生产里 `createStreamDispatchThrottle(` **一次都没被调用** ——
 * 模块级测试证明不了「有人用它」。本守卫守的正是这一条：
 * **生产文件必须真的把增量接到节流器上**。
 *
 * ⚠️ 读源码的守卫**必须先剥注释**：本仓 fix-39 的 M5 变异曾因
 *   判据匹配到注释里的示例而**恒绿**（`test-utils/stripSourceComments.ts`
 *   是唯一实现，不另写第三份）。
 *
 * ⚠️ 防空抽：路径写错 / 正则失效时，`toContain` 之外的索引断言会变成
 *   「-1 < -1」这种假绿 ⇒ 开头先钉死文件长度与关键锚点。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const PANEL = path.resolve(__dirname, '..', 'index.tsx');
const SRC = stripSourceComments(readFileSync(PANEL, 'utf-8'));

describe('plan 100 · 员工会话正文节流接线', () => {
  it('防空抽：面板源码读到了，且是两个已知锚点所在的文件', () => {
    expect(SRC.length).toBeGreaterThan(100_000);
    expect(SRC).toContain('chatWithCharacter');
    expect(SRC).toContain('employeeSession.subscribe');
  });

  it('生产文件真的 import 并使用了节流器（不是又一个「只测不用」的模块）', () => {
    expect(SRC).toMatch(
      /import\s*\{[^}]*\bcreateStreamDispatchThrottle\b[^}]*\}\s*from\s*['"]\.\/streamDispatchThrottle['"]/,
    );
    expect(SRC).toContain('STREAM_DISPATCH_INTERVAL_MS');
    // 两处流式路径各建一个实例：员工 SSE + streamChat fallback。
    const created = SRC.match(/createStreamDispatchThrottle\(/g) ?? [];
    expect(created.length).toBeGreaterThanOrEqual(2);
  });

  it('⭐⭐ SSE 的 text / task_output 不再逐帧 dispatch（只 push 给节流器）', () => {
    // 逐帧 dispatch 的特征：把累积变量直接塞进 action。
    // 全文件都不许再出现 —— 这比「只检查某个分支」更难被绕过。
    expect(SRC).not.toContain('content: textBuffer');
    expect(SRC).not.toContain('content: fullText');

    const pushes = SRC.match(/streamThrottleHandle\.push\(\)/g) ?? [];
    expect(pushes.length).toBeGreaterThanOrEqual(2); // text + task_output
  });

  it('⭐⭐ fallback 的 onChunk 走 push，且流结束后必须 flush（否则静默丢尾巴）', () => {
    const onChunkAt = SRC.indexOf('onChunk: (chunk) =>');
    const fallbackPushAt = SRC.indexOf('fallbackThrottleHandle.push()');
    const streamChatAt = SRC.indexOf('const chatResult = await streamChat(');
    const flushAt = SRC.indexOf('fallbackThrottleHandle.flush()');

    expect(streamChatAt).toBeGreaterThan(0);
    // onChunk 是 `streamChat({...})` 的一个选项 ⇒ 源码位置在调用之后。
    expect(onChunkAt).toBeGreaterThan(streamChatAt);
    expect(fallbackPushAt).toBeGreaterThan(onChunkAt);
    // ⭐ 这条路径没有终态 updateMessage ⇒ flush 是最终正文的唯一出口。
    expect(flushAt).toBeGreaterThan(fallbackPushAt);
  });

  it('终态 completed 之前先 dispose（终态是权威全文，不再补中间态）', () => {
    const terminalAt = SRC.indexOf('content: displayText, status: "completed"');
    const disposeAt = SRC.indexOf('streamThrottleHandle.dispose()');
    expect(terminalAt).toBeGreaterThan(0);
    expect(disposeAt).toBeGreaterThan(0);
    expect(disposeAt).toBeLessThan(terminalAt);
  });

  it('所有提前返回 / 异常路径都能 dispose（不留悬挂定时器）', () => {
    expect(SRC).toContain('streamThrottle?.dispose()');
    expect(SRC).toContain('fallbackThrottle?.dispose()');
  });
});
