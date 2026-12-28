/**
 * services/chat/__tests__/fix44-live-equals-reload.test.ts — v1.0.33 / fix-44
 *
 * ⭐⭐⭐ 这个文件守的是**用户 2026-10-30 的原话**：
 *
 *   「执行过程中，看到的信息什么都没有，也没有任务列表了，甚至根本不知道已经派工了」
 *   「期望执行过程与重启后的结果一致起来」
 *
 * ── 为什么必须是「同构断言」而不是「字段存在性断言」────────────────────
 *   「字段存在」只能证明「有东西显示」；
 *   「同构」才能证明「**实时看到的 = 重启后看到的**」——
 *   这正是用户的诉求，也是本轮唯一值得钉死的不变式。
 *
 * ── 量具口径（重要）─────────────────────────────────────────────────────
 *   本文件**不**直接调组件，而是对拍两条**生产路径的产物**：
 *     ① 实时：侧写原始帧 → `mapRawEventToCeoSessionEvent`（stage 层真函数）
 *              → `projectLiveEvent`/`applyLiveEffect`（纯函数）
 *     ② 重载：Pi SDK 的 JSONL entries → `bucketEntries`（真函数）
 *   ⇒ 任何一侧的规则漂移，这条断言都会红。
 *
 * @module services/chat/__tests__/fix44-live-equals-reload
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { configureStore } from '@reduxjs/toolkit';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { bucketEntries } from '../hydrateFromSidecar';
import { foldLiveEvents, projectLiveEvent } from '../liveEventProjection';
import { mapRawEventToCeoSessionEvent } from '../../../stage/services/ceo-chat-service';
import type { CeoSessionEvent } from '../../im/ceoSessionEvents';
import ceoChatReducer, {
  addCeoMessage,
  applyLiveEvent,
  updateCeoMessage,
} from '../../../store/slices/ceoChat.slice';
import {
  buildSummaryLine,
  deriveExecStepKind,
  summarizeStep,
} from '../summarizeStep';
import type { ExecStep } from '../types';

// ── 夹具：同一轮 CEO 回合的两种表示 ──────────────────────────────────

/**
 * 读仓库里的一个文件（从当前工作目录**向上**找）。
 *
 * ⚠️ 不用 `import.meta.url` —— jsdom 环境下它是 http URL，
 *   `readFileSync` 会报「The URL must be of scheme file」。
 */
function readRepoFile(rel: string): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    const p = join(dir, rel);
    if (existsSync(p)) return readFileSync(p, 'utf8');
    dir = dirname(dir);
  }
  throw new Error(`readRepoFile: 找不到 ${rel}（cwd=${process.cwd()}）`);
}

/** ① 重载侧：Pi SDK 落在磁盘上的 JSONL entries。 */
const ENTRIES = [
  {
    type: 'message',
    id: 'm-user',
    parentId: null,
    timestamp: '2026-10-30T00:23:25.198Z',
    message: { role: 'user', content: '做 PPT' },
  },
  {
    type: 'message',
    id: 'm-a1',
    parentId: 'm-user',
    timestamp: '2026-10-30T00:23:31.932Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '先看看文件。' },
        { type: 'text', text: '我先看一下这个文件的实际状态。' },
        { type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'ls -la' } },
      ],
    },
  },
  {
    type: 'message',
    id: 'm-t1',
    parentId: 'm-a1',
    timestamp: '2026-10-30T00:23:32.015Z',
    message: {
      role: 'toolResult',
      toolCallId: 'call_1',
      toolName: 'bash',
      isError: false,
      content: [{ type: 'text', text: 'a.html b.html' }],
    },
  },
  {
    type: 'message',
    id: 'm-a2',
    parentId: 'm-t1',
    timestamp: '2026-10-30T00:23:46.831Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '派给 Lisa。' },
        { type: 'text', text: '明白，先派工。' },
      ],
    },
  },
] as never[];

/** ② 实时侧：侧写通过 SSE 发出的**原始帧**（形状取自 `pi-runtime.ts` 的 mapEvent）。 */
const RAW_FRAMES = [
  { type: 'unknown', payload: { event: { type: 'message_start', message: { role: 'assistant' } } } },
  { type: 'thinking', payload: { text: '先看看文件。' } },
  { type: 'text', payload: { text: '我先看一下这个文件的实际状态。' } },
  // ⭐ 工具结果消息**也有** message_start / message_end
  //   （SDK 的 `emitToolResultMessage`）⇒ 边界规则必须按角色区分。
  { type: 'unknown', payload: { event: { type: 'message_start', message: { role: 'toolResult' } } } },
  {
    type: 'tool_event',
    payload: {
      kind: 'tool_call',
      data: { toolName: 'bash', args: { command: 'ls -la' }, toolCallId: 'call_1' },
    },
  },
  {
    type: 'tool_event',
    payload: {
      kind: 'tool_result',
      data: { toolName: 'bash', result: 'a.html b.html', isError: false, toolCallId: 'call_1' },
    },
  },
  { type: 'unknown', payload: { event: { type: 'message_end', message: { role: 'toolResult' } } } },
  { type: 'unknown', payload: { event: { type: 'message_end', message: { role: 'assistant' } } } },
  { type: 'unknown', payload: { event: { type: 'message_start', message: { role: 'assistant' } } } },
  { type: 'thinking', payload: { text: '派给 Lisa。' } },
  { type: 'text', payload: { text: '明白，先派工。' } },
  { type: 'unknown', payload: { event: { type: 'message_end', message: { role: 'assistant' } } } },
] as never[];

/** 把侧写原始帧走一遍**生产映射** ⇒ 契约事件。 */
function toContractEvents(frames: readonly unknown[]): CeoSessionEvent[] {
  return frames.map((f) => mapRawEventToCeoSessionEvent(f));
}

/** 重载侧：助手消息们（按出现顺序）。 */
function reloadedAssistantMessages() {
  const result = bucketEntries(ENTRIES);
  return result.messages.filter((m) => m.role === 'assistant');
}

// ── G3 ⭐ 核心：实时 ≡ 重载 ──────────────────────────────────────────

describe('⭐ G3 fix-44：实时视图与重载视图**同构**（用户诉求的直接编码）', () => {
  it('正文：实时最后一段 == 重载最后一条助手消息', () => {
    const live = foldLiveEvents(toContractEvents(RAW_FRAMES));
    const reloaded = reloadedAssistantMessages();
    const last = reloaded[reloaded.length - 1];

    expect(last).toBeTruthy();
    // ⭐ 重载路径是「一条助手消息 = 一个气泡」；实时路径只有一个占位气泡，
    //   回合结束时被 `result.reply`（= 最后一条助手消息的正文）覆盖。
    expect(live.content).toBe(last.text);
  });

  it('思考：实时分块数与内容 == 重载所有助手消息的思考块', () => {
    const live = foldLiveEvents(toContractEvents(RAW_FRAMES));
    const reloaded = reloadedAssistantMessages();

    const reloadedThinking = reloaded.flatMap((m) => m.thinkingBlocks.map((b) => b.text));
    expect(live.thinkingBlocks.map((b) => b.text)).toEqual(reloadedThinking);
    // ⭐ 两条助手消息 ⇒ 两段思考（不是「全部塞进一段」）
    expect(live.thinkingBlocks).toHaveLength(2);
  });

  it('思考块必须有内容（修之前恒为空数组 ⇒ 界面上「思考」不可见）', () => {
    const live = foldLiveEvents(toContractEvents(RAW_FRAMES));
    expect(live.thinkingBlocks.length).toBeGreaterThan(0);
    expect(live.thinkingBlocks.every((b) => b.text.length > 0)).toBe(true);
  });
});

// ── G1 / G2：映射与规则 ──────────────────────────────────────────────

describe('G1/G2 fix-44：原始帧 ⇒ 契约事件 ⇒ 效果', () => {
  it('侧写的 thinking 帧 ⇒ thinking_delta（修之前落进 unknown）', () => {
    const evt = mapRawEventToCeoSessionEvent({ type: 'thinking', payload: { text: '推理中' } });
    expect(evt.type).toBe('thinking_delta');
    expect(projectLiveEvent(evt)).toEqual({ kind: 'thinking_delta', delta: '推理中' });
  });

  it('侧写的 text 帧 ⇒ text_delta ⇒ 追加正文', () => {
    const evt = mapRawEventToCeoSessionEvent({ type: 'text', payload: { text: '正文' } });
    expect(evt.type).toBe('text_delta');
    expect(projectLiveEvent(evt)).toEqual({ kind: 'text_delta', delta: '正文' });
  });

  it('message_start ⇒ 正文重开一段（否则一轮里的多段正文会串成一段）', () => {
    const evt = mapRawEventToCeoSessionEvent({
      type: 'unknown',
      payload: { event: { type: 'message_start', message: { role: 'assistant' } } },
    });
    expect(projectLiveEvent(evt)).toEqual({ kind: 'text_reset' });
  });

  it('message_end ⇒ 收尾当前思考块（下一段思考另起一块）', () => {
    const evt = mapRawEventToCeoSessionEvent({
      type: 'unknown',
      payload: { event: { type: 'message_end', message: { role: 'assistant' } } },
    });
    expect(projectLiveEvent(evt)).toEqual({ kind: 'thinking_finish' });
  });

  it('⭐ 工具结果消息的起止帧**不得**驱动边界（否则每次工具调用都抹掉正文）', () => {
    // ⭐ SDK 的 `emitToolResultMessage` 对工具结果也发这两个帧。
    const start = mapRawEventToCeoSessionEvent({
      type: 'unknown',
      payload: { event: { type: 'message_start', message: { role: 'toolResult' } } },
    });
    const end = mapRawEventToCeoSessionEvent({
      type: 'unknown',
      payload: { event: { type: 'message_end', message: { role: 'toolResult' } } },
    });
    expect(projectLiveEvent(start)).toEqual({ kind: 'none' });
    expect(projectLiveEvent(end)).toEqual({ kind: 'none' });
  });

  it('不认得的事件 ⇒ none（**不猜**）', () => {
    const evt = mapRawEventToCeoSessionEvent({ type: 'whatever' });
    expect(projectLiveEvent(evt)).toEqual({ kind: 'none' });
  });
});

// ── G6：契约不许再退化 ───────────────────────────────────────────────

describe('G6 fix-44：`CeoSessionEvent` 契约里有 thinking_delta', () => {
  it('联合类型里有 thinking_delta 这一项', () => {
    const evt: CeoSessionEvent = { type: 'thinking_delta', text: 'x' };
    expect(evt.type).toBe('thinking_delta');
  });
});

// ── G5：回合结束的 reply 是**覆盖**不是追加 ──────────────────────────

describe('G5 fix-44：正文不重复（回合结束的 reply 覆盖流式内容）', () => {
  it('流式累加后被 reply 覆盖 ⇒ 最终只有一份正文', () => {
    const store = configureStore({
      reducer: { ceoChat: ceoChatReducer },
      preloadedState: undefined as never,
    });
    store.dispatch(addCeoMessage('', undefined, 'pending-1'));

    // 流式：两段正文（中间夹一次 message_start ⇒ 正文重开）
    store.dispatch(applyLiveEvent({ id: 'pending-1', effect: { kind: 'text_delta', delta: '第一段' } }));
    store.dispatch(applyLiveEvent({ id: 'pending-1', effect: { kind: 'text_reset' } }));
    store.dispatch(applyLiveEvent({ id: 'pending-1', effect: { kind: 'text_delta', delta: '第二段' } }));

    // 回合结束：reply 覆盖
    store.dispatch(updateCeoMessage({ id: 'pending-1', content: '第二段' }));

    const msg = store.getState().ceoChat.messages.find((m) => m.id === 'pending-1');
    expect(msg?.content).toBe('第二段');
    expect(msg?.content).not.toContain('第一段');
  });

  it('思考块在覆盖正文时**不受影响**（思考是独立的通道）', () => {
    const store = configureStore({
      reducer: { ceoChat: ceoChatReducer },
      preloadedState: undefined as never,
    });
    store.dispatch(addCeoMessage('', undefined, 'pending-2'));
    store.dispatch(applyLiveEvent({ id: 'pending-2', effect: { kind: 'thinking_delta', delta: '推理内容' } }));
    store.dispatch(updateCeoMessage({ id: 'pending-2', content: '最终正文' }));

    const msg = store.getState().ceoChat.messages.find((m) => m.id === 'pending-2');
    expect(msg?.content).toBe('最终正文');
    expect(msg?.thinkingBlocks?.[0]?.text).toBe('推理内容');
  });
});

// ── G7：接线不许被悄悄拆掉 ──────────────────────────────────────────

describe('G7 fix-44：CEO 回合的事件包里有 onEvent 接线', () => {
  it('useCeoChat 把 onEvent 接到了 events 包上（否则上面全部规则都是死的）', () => {
    const src = readRepoFile('packages/web/src/stage/hooks/useCeoChat.ts');
    // ⭐ 读源码的守卫必须**先剥注释**再匹配 ——
    //   否则注释里写一句「onEvent」就恒绿，变异直接漏过（本仓已踩过两次）。
    const code = stripSourceComments(src);
    expect(code).toMatch(/onEvent\s*:/);
    expect(code).toMatch(/projectLiveEvent\s*\(/);
    expect(code).toMatch(/applyLiveEvent\s*\(/);
  });
});

// ── G4：派工必须看得见 ───────────────────────────────────────────────

describe('G4 fix-44：派工在摘要条与步骤行上**看得见**', () => {
  it('dispatch_to_employee 归类为 dispatch（修之前落进 other ⇒ 一个字都不提）', () => {
    expect(deriveExecStepKind('dispatch_to_employee')).toBe('dispatch');
  });

  it('摘要条出现「派工 1 次」', () => {
    const steps: ExecStep[] = [
      {
        id: 's1',
        callId: 's1',
        kind: 'dispatch',
        command: 'dispatch_to_employee',
        messageId: 'm-a1',
        status: 'completed',
        startedAt: '2026-10-30T00:23:46.831Z',
      },
    ];
    const line = buildSummaryLine(steps);
    expect(line.chips.map((c) => c.label)).toContain('派工 1 次');
  });

  it('步骤行人话是「派工给 <员工名>」（名字取自派工结果）', () => {
    const step: ExecStep = {
      id: 's2',
      callId: 's2',
      kind: 'dispatch',
      command: 'dispatch_to_employee',
      argsPreview: JSON.stringify({ employeeId: 'd7940f7b-56f5-49ac-9f12-31cc879ea4e7', task: '做 PPT' }),
      output: JSON.stringify({ ok: true, employeeId: 'd7940f7b-...', employeeName: 'Lisa' }),
      messageId: 'm-a1',
      status: 'completed',
      startedAt: '2026-10-30T00:23:46.831Z',
    };
    const sum = summarizeStep(step);
    expect(sum.title).toBe('派工给 Lisa');
    expect(sum.kind).toBe('dispatch');
  });

  it('拿不到员工名时**不编名字** ⇒ 退回 id 前缀', () => {
    const step: ExecStep = {
      id: 's3',
      callId: 's3',
      kind: 'dispatch',
      command: 'dispatch_to_employee',
      argsPreview: JSON.stringify({ employeeId: 'd7940f7b-56f5-49ac-9f12-31cc879ea4e7' }),
      messageId: 'm-a1',
      status: 'running',
      startedAt: '2026-10-30T00:23:46.831Z',
    };
    const sum = summarizeStep(step);
    expect(sum.title).toBe('派工');
    expect(sum.target).toContain('d7940f7b');
  });
});
