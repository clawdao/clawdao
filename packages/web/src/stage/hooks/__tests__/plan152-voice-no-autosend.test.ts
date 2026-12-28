// @vitest-environment jsdom
/**
 * stage/hooks/__tests__/plan152-voice-no-autosend.test.ts — v1.0.37 / plan 152
 *
 * 守的是**「语音识别结束 ≠ 自动发送」**这条产品契约。
 *
 * ⭐ 用户 2026-11-26 报的第一条：
 *   「语音一停止就自动提交发送」；截图里那句
 *   `「你怎么能自动提交，呢是我没让你自动提交。啊。」`
 *   **本身就是被自动提交上去的** —— 最好的复现证据。
 *
 * ⇒ 旧实现：`useStageVoiceChat` 的 transcript effect 只要看到
 *   「不聆听且不处理中」就 `dispatch(addUserMessage(text))`
 *   ⇒ 用户按「停止」等于用户按「发送」。
 *
 * ⇒ 现在：识别结果**写进 CEO 页输入框（草稿）**，发送权回到用户手里。
 *
 * ⚠️ 本文件是**行为级**守卫（渲染真实 hook + 真实 redux store）：
 *   源码级「有没有 addUserMessage 这个字符串」的守卫恒绿、变异直接漏过
 *   （本仓已踩同款坑 3 次，AGENTS.md「量具纪律」明确要求）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';

import { store } from '../../../store';

// ── 可脚本化的假 STT ───────────────────────────────────────────────────────
const sttMock = {
  transcript: '',
  interimTranscript: '',
  isListening: false,
  isProcessing: false,
  error: null,
  statusMessage: '',
  notice: null,
  isVADListening: false,
  isRecording: false,
  startListening: vi.fn(async () => {}),
  stopListening: vi.fn(),
  clearTranscript: vi.fn(),
};

vi.mock('../../../hooks/useSTT', () => ({ useSTT: () => sttMock }));

vi.mock('../../../hooks/useTTS', () => ({
  useTTS: () => ({
    isSpeaking: false,
    currentText: null,
    currentMessageId: null,
    speak: vi.fn(async () => {}),
    stop: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useWakeWord', () => ({
  useWakeWord: () => ({
    isListening: false,
    lastDetection: null,
    error: null,
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(async () => {}),
    toggleListening: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useResolvedVoiceConfig', () => ({
  useResolvedVoiceConfig: () => ({
    effectiveVoiceSettings: {},
    sttOptions: { provider: 'web-speech-api', language: 'zh-CN' },
    ttsOptions: {},
    stopCommands: [],
    wakeWord: '',
    enableWakeWord: false,
  }),
}));

vi.mock('../../../hooks/useVoiceSession', () => ({
  useVoiceSession: () => ({
    sessionState: 'inactive',
    sessionSource: null,
    setState: vi.fn(async () => {}),
  }),
}));

vi.mock('@/services/tauri', () => ({
  listen: vi.fn(async () => () => {}),
  invoke: vi.fn(async () => undefined),
  isTauriMode: () => false,
}));

vi.mock('../../services/live-chat-adapter', () => ({
  LiveChatAdapter: class {
    startPolling() {}
    stopPolling() {}
  },
}));

vi.mock('../../services/ceo-chat-service', () => ({
  getCeoEmployee: () => null,
  runMemoryFallback: async () => ({ handled: false }),
}));

vi.mock('../../services/intent-classifier', () => ({
  classifyIntent: vi.fn(async () => ({ reply: 'ok' })),
}));

// ── 草稿追加通道（被 spy，但仍是真模块）──────────────────────────────────
const appendChatDraftMock = vi.fn(() => true);
vi.mock('../../../hooks/useChatDraft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/useChatDraft')>();
  return { ...actual, appendChatDraft: (...args: any[]) => appendChatDraftMock(...(args as [any, any])) };
});

import { useStageVoiceChat } from '../useStageVoiceChat';

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(Provider, { store }, children);
}

describe('plan152 —— 语音识别结束不再自动发送', () => {
  let dispatchedTypes: string[];

  // ⭐ 必须在**任何 spy 之前**抓住原始 dispatch：
  //   否则第二次 beforeEach 里 `store.dispatch.bind(store)` 抓到的是**上一次
  //   的 mock** ⇒ mock 调 mock ⇒ 爆栈。
  const originalDispatch = store.dispatch;

  beforeEach(() => {
    sttMock.transcript = '';
    sttMock.interimTranscript = '';
    sttMock.isListening = false;
    sttMock.isProcessing = false;
    appendChatDraftMock.mockClear();
    dispatchedTypes = [];
    vi.spyOn(store, 'dispatch').mockImplementation(((action: any) => {
      if (action && typeof action.type === 'string') dispatchedTypes.push(action.type);
      return originalDispatch(action);
    }) as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('G1 ⭐ 识别出文字 ⇒ **不** dispatch addUserMessage（不自动发送）', async () => {
    const { rerender } = renderHook(() => useStageVoiceChat(), { wrapper });

    await act(async () => {
      sttMock.transcript = '今天天气不错';
      rerender();
    });

    expect(dispatchedTypes).not.toContain('ceoChat/addUserMessage');
    expect(dispatchedTypes).not.toContain('ceoChat/addCeoMessage');
  });

  it('G2 ⭐ 识别出文字 ⇒ 写进 CEO 输入框（草稿），由用户自己点发送', async () => {
    const { rerender } = renderHook(() => useStageVoiceChat(), { wrapper });

    await act(async () => {
      sttMock.transcript = '今天天气不错';
      rerender();
    });

    expect(appendChatDraftMock).toHaveBeenCalledTimes(1);
    const [sessionId, text] = appendChatDraftMock.mock.calls[0] as any[];
    expect(text).toBe('今天天气不错');
    // 会话 id 必须是 CEO 当前会话（与 ceo-chat.tsx 读的是同一个选择器）
    expect(sessionId).toBe(store.getState().ceoChat.activeSessionId);
  });

  it('G3 ⭐ 语音停止指令（「关闭」）不写草稿 —— 它是控制指令，不是内容', async () => {
    const { rerender } = renderHook(() => useStageVoiceChat(), { wrapper });

    await act(async () => {
      sttMock.transcript = '关闭';
      rerender();
    });

    expect(appendChatDraftMock).not.toHaveBeenCalled();
    expect(dispatchedTypes).not.toContain('ceoChat/addUserMessage');
  });
});
