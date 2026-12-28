/**
 * SelectOrgModal.test.tsx — 组织选择弹窗「选中态可见」回归。
 *
 * 病根（2026-12-19 用户真机截图）：组件曾引用本仓主题**不存在**的
 * `--color-border-tertiary / --color-background-info / --color-border-primary /
 * --color-text-info` 四个变量 —— var() 无定义且无 fallback 时整条声明
 * invalid at computed-value time ⇒ radio 圆点、行分隔线、选中高亮底色全部
 * 不渲染 ⇒ 点击组织行后 state 更新了但视觉零反馈，用户无法判断选没选中。
 *
 * 本用例钉住三件事：
 *   ① 点击行 ⇒ 即时选中态（aria-checked + 高亮底色 + 实心圆点），改选互斥；
 *   ② 「使用此组织」禁用/可用与选中态联动，提交 payload 正确；
 *   ③ 样式 token 必须来自弹窗家族真实主题（--pop-* / --claude-accent），
 *     不许再出现未定义的 --color-* 引用（根因回归守卫）。
 * 键盘可达性：行仍是原生 button，focus + Enter 必须能选中。
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

// 提交会走 bridge → 真 sidecar HTTP ⇒ 替换掉（本用例只断言调用参数）。
vi.mock('../../services/bus/selectOrgBridge', () => ({
  submitSelectOrgAnswer: vi.fn(async () => true),
}));

import { SelectOrgModal } from './SelectOrgModal';
import { submitSelectOrgAnswer } from '../../services/bus/selectOrgBridge';
import {
  selectOrgReducer,
  pushSelectOrg,
  type SelectOrgRequest,
} from '../../store/slices/selectOrg.slice';

const REQUEST: SelectOrgRequest = {
  callId: 'call-org-1',
  sessionKey: 'clawdao:boss:session-1',
  options: [
    { daoId: 'dao-a', daoName: '区块链教育 DAO', roleLabel: 'DAO创建者' },
    { daoId: 'dao-b', daoName: '亿检智能体', roleLabel: 'DAO管理员' },
  ],
  receivedAt: new Date().toISOString(),
};

/** 弹窗底座是 portal ⇒ DOM 断言一律用 baseElement，不用 container。 */
function renderModal() {
  const store = configureStore({ reducer: { selectOrg: selectOrgReducer } });
  store.dispatch(pushSelectOrg(REQUEST));
  return render(
    <Provider store={store}>
      <SelectOrgModal />
    </Provider>,
  );
}

const orgRow = (name: string) => screen.getByRole('radio', { name: new RegExp(name) });
const radioDot = (row: HTMLElement) =>
  row.querySelector('span[aria-hidden="true"]') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('SelectOrgModal 选中态可见性（真机截图回归）', () => {
  it('点击组织行立即出现选中态：aria-checked + 高亮底色 + 实心圆点', () => {
    renderModal();
    const rowB = orgRow('亿检智能体');
    expect(rowB).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(rowB);

    expect(rowB).toHaveAttribute('aria-checked', 'true');
    expect(orgRow('区块链教育 DAO')).toHaveAttribute('aria-checked', 'false');
    // 选中行高亮底色（与 AskUserQuestionModal 选中 tint 同款）。
    expect(rowB.style.background).toBe('rgba(217, 119, 87, 0.08)');
    // 选中圆点：accent 实心 + accent 描边（jsdom 不解析 var()，直接钉 token 来源）。
    expect(radioDot(rowB).style.background).toContain('--claude-accent');
    expect(radioDot(rowB).style.border).toContain('--claude-accent');
    // 未选中行的圆点也必须可见（真实主题变量 --pop-muted，而非未定义变量）。
    expect(radioDot(orgRow('区块链教育 DAO')).style.border).toContain('--pop-muted');
  });

  it('改选互斥：点另一行替换选中，不叠加', () => {
    renderModal();
    fireEvent.click(orgRow('区块链教育 DAO'));
    fireEvent.click(orgRow('亿检智能体'));
    expect(orgRow('区块链教育 DAO')).toHaveAttribute('aria-checked', 'false');
    expect(orgRow('亿检智能体')).toHaveAttribute('aria-checked', 'true');
  });

  it('「使用此组织」未选中禁用、选中后可用，并提交选中的 daoId', () => {
    renderModal();
    const submitBtn = screen.getByRole('button', { name: '使用此组织' });
    expect(submitBtn).toBeDisabled();

    fireEvent.click(orgRow('亿检智能体'));
    expect(submitBtn).toBeEnabled();

    fireEvent.click(submitBtn);
    expect(submitSelectOrgAnswer).toHaveBeenCalledWith('call-org-1', {
      kind: 'selected',
      daoId: 'dao-b',
      daoName: '亿检智能体',
    });
  });

  it('键盘可达：行是原生 button，focus + Enter 能选中', async () => {
    const user = userEvent.setup();
    renderModal();
    const rowB = orgRow('亿检智能体');
    expect(rowB.tagName).toBe('BUTTON');
    rowB.focus();
    await user.keyboard('{Enter}');
    expect(rowB).toHaveAttribute('aria-checked', 'true');
  });

  it('根因守卫：样式只引用弹窗家族真实 token，不再出现未定义的 --color-* 变量', () => {
    const { baseElement } = renderModal();
    // 选中后 accent 才会渲染（圆点实心 + 提交按钮可用态）⇒ 先选再钉 token。
    fireEvent.click(orgRow('亿检智能体'));
    expect(baseElement.innerHTML).not.toContain('--color-');
    expect(baseElement.innerHTML).toContain('--pop-border');
    expect(baseElement.innerHTML).toContain('--claude-accent');
  });
});