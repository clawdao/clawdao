/**
 * stage/components/__tests__/AskUserQuestionModal.pendingSync.test.tsx
 * —— v1.0.37 / plan 147：**待答清单 ⇒ 弹窗** 的端到端（前端侧）闭环。
 *
 * ## 病根（真机 2026-11-24）
 *
 * `ask_user_question` 的弹窗事件只发到**提问所在会话**的 topic，
 * 而桌面端只为**当前打开的会话**持有 SSE ⇒ 用户不在那个员工任务会话时
 * **收不到事件** ⇒ 弹窗不出现（员工明说「弹窗没送到你那边」，
 * 只好把 A/B/C 手写进正文）。
 *
 * ⇒ 前端拉「全局待答清单」并并进**已有的**弹窗队列 ⇒ 弹窗照常出现。
 *
 * ⭐ 关键性质：**弹窗 UI 零新增** —— `AskUserQuestionModal` 本来就全局挂载、
 *   selector 无会话过滤 ⇒ 只要问题进了队列，它就显示。
 *   本用例正是钉住这一条（不许出现「清单能拉到但弹窗不弹」的半截实现）。
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

// 提交答案会走 bridge → 真 store ⇒ 这里替换掉（本次不测提交）
vi.mock('../../../services/bus/askUserQuestionBridge', () => ({
  submitAskUserQuestionAnswer: vi.fn(async () => true),
}));

import { AskUserQuestionModal } from '../AskUserQuestionModal';
import askQuestionReducer, {
  syncPendingQuestions,
  type PendingQuestion,
} from '../../../store/slices/askQuestion.slice';

const PENDING: PendingQuestion = {
  callId: 'call-modal-1',
  sessionKey: 'clawdao:employee:emp-1:task-1',
  employeeId: 'emp-1',
  projectPath: '/work/alpha',
  question: '要按 A 还是 B？',
  header: '发布',
  options: [
    { label: 'A', description: '照现状' },
    { label: 'B', description: '改一版', recommended: true },
  ],
  multiSelect: false,
  timeoutMs: 60_000,
  createdAt: Date.now(),
  expiresAt: null,
};

afterEach(() => {
  cleanup();
});

describe('待答清单 ⇒ 弹窗（零新增 UI）', () => {
  it('清单同步进队列 ⇒ 全局弹窗自动显示那条问题', () => {
    const store = configureStore({ reducer: { askQuestion: askQuestionReducer } });
    store.dispatch(syncPendingQuestions({ questions: [PENDING] }));

    render(
      <Provider store={store}>
        <AskUserQuestionModal />
      </Provider>,
    );

    expect(screen.getByText('要按 A 还是 B？')).toBeTruthy();
    expect(screen.getByText('A')).toBeTruthy();
    expect(screen.getByText('B')).toBeTruthy();
  });

  it('清单为空 ⇒ 不弹（没有待答问题就不打扰用户）', () => {
    const store = configureStore({ reducer: { askQuestion: askQuestionReducer } });

    render(
      <Provider store={store}>
        <AskUserQuestionModal />
      </Provider>,
    );

    expect(screen.queryByText('要按 A 还是 B？')).toBeNull();
  });
});
