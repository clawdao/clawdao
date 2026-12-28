/**
 * sessionRuntimePrefs.test.ts — v1.0.27-pi follow-up.
 *
 * 思考深度（thinkingLevel）与 reasoningOn 联动契约：
 *   - setSessionThinkingLevel / setCeoThinkingLevel 写入 thinkingLevel
 *     并把 reasoningOn 同步为 (level !== 'off')，旧字段保持兼容。
 *   - 新会话默认 thinkingLevel='off'、reasoningOn=false。
 */
import { describe, it, expect } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

import sessionReducer, {
  createSession,
  setSessionThinkingLevel,
} from '../sessionSlice';
import ceoChatReducer, {
  setCeoThinkingLevel,
} from '../slices/ceoChat.slice';

describe('sessionSlice thinkingLevel (v1.0.27-pi)', () => {
  it('setSessionThinkingLevel 联动 reasoningOn', async () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    const created = (await store.dispatch(createSession({ title: 't' }))) as unknown as { payload: { id: string } };
    const id = created.payload.id;
    store.dispatch(setSessionThinkingLevel({ sessionId: id, level: 'high' }));
    const session = (store.getState() as any).session.sessions.find((s: any) => s.id === id);
    expect(session.thinkingLevel).toBe('high');
    expect(session.reasoningOn).toBe(true);
    store.dispatch(setSessionThinkingLevel({ sessionId: id, level: 'off' }));
    const after = (store.getState() as any).session.sessions.find((s: any) => s.id === id);
    expect(after.thinkingLevel).toBe('off');
    expect(after.reasoningOn).toBe(false);
  });
});

describe('ceoChat.slice thinkingLevel (v1.0.27-pi)', () => {
  it('setCeoThinkingLevel 联动 reasoningOn', () => {
    const store = configureStore({ reducer: { ceoChat: ceoChatReducer } });
    const state0 = store.getState() as any;
    const id = state0.ceoChat.activeSessionId;
    store.dispatch(setCeoThinkingLevel({ sessionId: id, level: 'medium' }));
    const session = (store.getState() as any).ceoChat.sessions.find((s: any) => s.id === id);
    expect(session.thinkingLevel).toBe('medium');
    expect(session.reasoningOn).toBe(true);
    store.dispatch(setCeoThinkingLevel({ sessionId: id, level: 'off' }));
    const after = (store.getState() as any).ceoChat.sessions.find((s: any) => s.id === id);
    expect(after.thinkingLevel).toBe('off');
    expect(after.reasoningOn).toBe(false);
  });
});
