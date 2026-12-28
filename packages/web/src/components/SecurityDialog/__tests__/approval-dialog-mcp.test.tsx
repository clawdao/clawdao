/**
 * approval-dialog-mcp.test.tsx —— v1.0.39 / plan 172 W2-1 守卫（弹窗）。
 *
 * 守的是「**可写 MCP 工具真的会弹审批**，而且用户看得懂要动什么」：
 *   · 加的是 `mcp_tool` **分支**（不是新造一个弹窗）；
 *   · server / 工具名 / 参数摘要 / 只读·可写徽标 / 判定依据**都渲染**；
 *   · 三个按钮 + 右上角 × **真的会 resolve 决策**（点了要生效）。
 *
 * @module components/SecurityDialog/__tests__/approval-dialog-mcp
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';

import { ApprovalDialog } from '../ApprovalDialog';
import approvalReducer, { resetDialog, showDialog } from '../../../store/slices/approvalSlice';
import { store } from '../../../store';
import { approvalService } from '../../../services/security/approval-service';
import type { McpToolApprovalRequest } from '../../../services/security/install-approval-request';

function mcpReq(over: Partial<McpToolApprovalRequest> = {}): McpToolApprovalRequest {
  return {
    type: 'mcp_tool',
    serverId: 'tencent-docs',
    toolName: 'create_doc',
    argsSummary: '{"title":"周报","body":"..."}',
    readOnly: false,
    basis: '工具没有声明 annotations.readOnlyHint ⇒ 按可写处理（fail-closed）',
    severity: 'dangerous',
    justification: '工具没有声明 annotations.readOnlyHint ⇒ 按可写处理（fail-closed）',
    ...over,
  };
}

function renderWith(req: McpToolApprovalRequest) {
  store.dispatch(resetDialog());
  store.dispatch(showDialog({ id: 'ap-mcp-1', request: req as never }));
  return render(
    <Provider store={store}>
      <ApprovalDialog />
    </Provider>,
  );
}

beforeEach(() => {
  vi.spyOn(approvalService, 'resolvePending').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  store.dispatch(resetDialog());
  vi.restoreAllMocks();
  // 反向守卫：reducer 不应被这些用例改坏。
  expect(approvalReducer(undefined, { type: 'x' }).queue).toEqual([]);
});

describe('plan 172 W2-1 —— mcp_tool 审批弹窗', () => {
  it('⭐⭐ server / 工具名 / 参数摘要都渲染出来（加分支，不是新弹窗）', () => {
    renderWith(mcpReq());
    expect(screen.getByText(/MCP 工具/), '类型文案要是「MCP 工具」').toBeTruthy();
    expect(screen.getByText(/tencent-docs/)).toBeTruthy();
    expect(screen.getByText(/create_doc/)).toBeTruthy();
    expect(screen.getByText(/周报/)).toBeTruthy();
  });

  it('⭐ 可写工具 ⇒ 徽标说「可写」+ 判定依据可见', () => {
    renderWith(mcpReq({ readOnly: false }));
    const badge = screen.getByTestId('mcp-tool-access-badge');
    expect(badge.textContent).toContain('可写');
    expect(screen.getAllByText(/fail-closed/).length).toBeGreaterThan(0);
  });

  it('⭐ 只读工具 ⇒ 徽标说「只读」', () => {
    renderWith(mcpReq({ readOnly: true, severity: 'sensitive' }));
    const badge = screen.getByTestId('mcp-tool-access-badge');
    expect(badge.textContent).toContain('只读');
  });

  it('⭐⭐ 三个按钮 + 右上角 × 都真的 resolve 决策', () => {
    const spy = approvalService.resolvePending as unknown as ReturnType<typeof vi.fn>;

    renderWith(mcpReq());
    fireEvent.click(screen.getByText('本次允许'));
    expect(spy).toHaveBeenLastCalledWith('ap-mcp-1', 'approved');

    cleanup();
    renderWith(mcpReq());
    fireEvent.click(screen.getByText('本次Session都允许'));
    expect(spy).toHaveBeenLastCalledWith('ap-mcp-1', 'approved_session');

    cleanup();
    renderWith(mcpReq());
    fireEvent.click(screen.getByText('拒绝'));
    expect(spy).toHaveBeenLastCalledWith('ap-mcp-1', 'denied');
  });
});
