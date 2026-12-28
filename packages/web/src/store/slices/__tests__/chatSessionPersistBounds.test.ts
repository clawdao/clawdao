/**
 * chatSessionPersistBounds.test.ts — v1.0.33 / fix-35 守卫
 *
 * 现场（2026-10-27 安装版 WKWebView LocalStorage）：
 *   `clawdao.chatSession.sessions.v1` = 3,599,202 字节 / 7 会话 / **1,016 条
 *   execSteps** / 0 条 messages；单条最贵的是 `output`（854 KB）与
 *   `argsPreview`（648 KB）。localStorage sqlite 已 5.2 MB（配额 ~5 MB）。
 *
 * ⇒ 只修「什么时候写」不够，还要修「写多大」。这里钉住投影契约：
 *   G4 每会话 steps ≤ 200；G5 全局 ≤ 400；G6 单条 output/argsPreview 截断；
 *   G7 未超限的会话**原样复用**（保证序列化缓存命中）；
 *   G8 启动时能把历史大包压缩下来（否则它会永远占着配额）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildPersistableSessions,
  compactPersistedChatSessionStorage,
  persistChatSession,
  CHAT_SESSION_PERSIST_KEY,
  PERSIST_MAX_EXEC_STEPS_PER_SESSION,
  PERSIST_MAX_EXEC_STEPS_TOTAL,
  PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS,
  PERSIST_MAX_STEP_OUTPUT_CHARS,
  _resetDroppedSessionKeys,
} from '../chatSession.slice';
import type { ChatSessionStateData } from '../chatSession.slice';
import type { ChatSession, ExecStep } from '../../../../services/chat/types';

function makeStep(key: string, i: number, outputChars: number, argsChars: number): ExecStep {
  return {
    id: `tc-${i}`,
    callId: `call-${i}`,
    kind: 'bash',
    command: 'bash',
    argsPreview: `{"command":"${'a'.repeat(Math.max(0, argsChars - 14))}"}`,
    output: 'o'.repeat(outputChars),
    messageId: `m-${i}`,
    status: 'completed',
    startedAt: '2026-10-27T00:00:00.000Z',
    finishedAt: '2026-10-27T00:00:01.000Z',
  };
}

function makeSession(
  key: string,
  stepCount: number,
  opts: { outputChars?: number; argsChars?: number; updatedAt: string },
): ChatSession {
  return {
    id: key,
    title: key,
    role: 'employee',
    projectId: null,
    messages: [],
    meta: {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      citations: [],
      execSteps: Array.from({ length: stepCount }, (_, i) =>
        makeStep(key, i, opts.outputChars ?? 20_000, opts.argsChars ?? 2_000),
      ),
    },
    createdAt: opts.updatedAt,
    updatedAt: opts.updatedAt,
  };
}

function makeState(sessions: Record<string, ChatSession>): ChatSessionStateData {
  return { sessions, runningMessages: {}, schemaVersion: 1 };
}

let store: Record<string, string>;

beforeEach(() => {
  _resetDroppedSessionKeys();
  store = {};
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
    clear: () => { for (const k of Object.keys(store)) delete store[k]; },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildPersistableSessions —— 体积投影', () => {
  it('G4 单会话 steps 只留尾部 200 条（最新的是尾部）', () => {
    const state = makeState({
      s1: makeSession('s1', 500, { updatedAt: '2026-10-27T10:00:00.000Z' }),
    });
    const projected = buildPersistableSessions(state);
    const steps = projected.s1.meta.execSteps!;
    expect(steps).toHaveLength(PERSIST_MAX_EXEC_STEPS_PER_SESSION);
    // 尾部 = 最新的：500 条里最后一条是 index 499。
    expect(steps[steps.length - 1].callId).toBe('call-499');
    // 内存里的原会话不受影响（投影是纯函数）。
    expect(state.sessions.s1.meta.execSteps).toHaveLength(500);
  });

  it('G5 多会话全局只留 400 条，且优先给 updatedAt 最新的会话', () => {
    const state = makeState({
      old: makeSession('old', 300, { updatedAt: '2026-01-01T00:00:00.000Z' }),
      mid: makeSession('mid', 300, { updatedAt: '2026-06-01T00:00:00.000Z' }),
      new: makeSession('new', 300, { updatedAt: '2026-10-27T10:00:00.000Z' }),
    });
    const projected = buildPersistableSessions(state);
    const total =
      projected.old.meta.execSteps!.length +
      projected.mid.meta.execSteps!.length +
      projected.new.meta.execSteps!.length;
    expect(total).toBeLessThanOrEqual(PERSIST_MAX_EXEC_STEPS_TOTAL);
    // 最新的先拿预算：200 条。
    expect(projected.new.meta.execSteps).toHaveLength(PERSIST_MAX_EXEC_STEPS_PER_SESSION);
    // 最老的那条被挤到 0 条（它的消息/标题仍然保留）。
    expect(projected.old.meta.execSteps).toHaveLength(0);
    expect(projected.old.title).toBe('old');
  });

  it('G6 单条 output / argsPreview 超长会被截断（并留可见尾注）', () => {
    const state = makeState({
      s1: makeSession('s1', 3, {
        outputChars: 50_000,
        argsChars: 9_000,
        updatedAt: '2026-10-27T10:00:00.000Z',
      }),
    });
    const step = buildPersistableSessions(state).s1.meta.execSteps![0];
    expect(step.output!.length).toBeLessThan(PERSIST_MAX_STEP_OUTPUT_CHARS + 80);
    expect(step.output).toContain('缓存已截断');
    expect(step.argsPreview!.length).toBeLessThan(PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS + 10);
  });

  it('G7 未超限的会话 / 步骤原样复用（序列化缓存才有意义）', () => {
    const session = makeSession('s1', 2, {
      outputChars: 10,
      argsChars: 10,
      updatedAt: '2026-10-27T10:00:00.000Z',
    });
    const projected = buildPersistableSessions(makeState({ s1: session }));
    expect(projected.s1).toBe(session);
    expect(projected.s1.meta.execSteps![0]).toBe(session.meta.execSteps![0]);
  });
});

describe('persistChatSession —— 落盘体积', () => {
  it('G8 现场量级（5 会话 × 300 步 × 20KB 输出）写出来 < 1 MB', () => {
    const sessions: Record<string, ChatSession> = {};
    for (let i = 0; i < 5; i++) {
      sessions[`s${i}`] = makeSession(`s${i}`, 300, {
        updatedAt: `2026-10-2${i}T10:00:00.000Z`,
      });
    }
    persistChatSession(makeState(sessions));

    const raw = store[CHAT_SESSION_PERSIST_KEY];
    expect(raw).toBeTruthy();
    // 修复前：5 × 300 × 20KB ≈ 30 MB（必然全量配额失败 + 反复 trim）。
    expect(raw.length).toBeLessThan(1_000_000);
  });

  it('G9 历史大包在启动时被压缩（compactPersistedChatSessionStorage）', () => {
    // 模拟老版本写下的 ~3 MB 大包：400 步 × 8KB 输出。
    const legacy = makeSession('legacy', 400, {
      outputChars: 8_000,
      argsChars: 1_000,
      updatedAt: '2026-10-20T10:00:00.000Z',
    });
    store[CHAT_SESSION_PERSIST_KEY] = JSON.stringify({ legacy });
    const before = store[CHAT_SESSION_PERSIST_KEY].length;
    expect(before).toBeGreaterThan(800_000);

    const result = compactPersistedChatSessionStorage(makeState({ legacy }));
    expect(result).not.toBeNull();
    expect(result!.after).toBeLessThan(result!.before);

    const after = JSON.parse(store[CHAT_SESSION_PERSIST_KEY]).legacy;
    expect(after.meta.execSteps).toHaveLength(PERSIST_MAX_EXEC_STEPS_PER_SESSION);
    expect(store[CHAT_SESSION_PERSIST_KEY].length).toBeLessThan(400_000);
  });

  it('G10 大包小于阈值时不做无谓重写（启动零额外写盘）', () => {
    store[CHAT_SESSION_PERSIST_KEY] = '{"s1":{}}';
    const result = compactPersistedChatSessionStorage(makeState({}));
    expect(result).toBeNull();
    expect(store[CHAT_SESSION_PERSIST_KEY]).toBe('{"s1":{}}');
  });
});
