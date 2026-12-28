/**
 * `SessionArtifactPill` 的交互测试 —— 补 plan 063 点名的那个缺口。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 *   plan 063（产物 smoke 清单）在 2026-09-30 核对时写下：
 *   「产物 UI 层当前**测试覆盖为 0**（只有生产端 13 例）」——
 *   原因：原来的 `ArtifactInlineList.tsx` / `ArtifactInline.tsx` 随组件一起删除，
 *   9 例 UI 测试也跟着没了，而**现役组件 `SessionArtifactPill.tsx` 一直没补测试**。
 *
 *   ⇒ 这份测试守的是「**胶囊 → 列表 → 点开**」这条**唯一的用户可见链路**：
 *     胶囊显示的文件数对不对 / 列表有没有漏 / 点一条有没有真的把 Dock 打开。
 *
 * ── 覆盖什么 ────────────────────────────────────────────────────────────
 *   ① 双轨数据源（toolCalls 派生 + artifact.entries 注册）合并去重
 *   ② **session 作用域**（别的 session 的产物不能出现在这里）
 *   ③ 只认 `status === 'done'` 的工具调用（running / error 不出产物）
 *   ④ 点列表项 ⇒ `openProductTarget(artifactId, deps)`，参数是**路径本身**
 *   ⑤ 无产物 ⇒ 胶囊不渲染
 *
 * ⭐ `openProductTarget` 被 mock 掉 —— 它要真去问 Dock / 文件系统；
 *   这里只关心「**有没有被调用、参数对不对**」。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import { SessionArtifactPill } from '../SessionArtifactPill';

const mockOpenProductTarget = vi.hoisted(() => vi.fn());

vi.mock('../../../services/appDock/dockOpener', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/appDock/dockOpener')>()),
  openProductTarget: mockOpenProductTarget,
}));

const SESSION_ID = 'ceo-2026-10-23-1';
const APP_PATH = '/Users/tester/ClawDao/projects/demo';

/** 造一个只返回给定 state 的 store（本组件不需要真实 reducer）。 */
function makeStore(state: Record<string, unknown>) {
  return configureStore({
    reducer: (s: Record<string, unknown> = state) => s,
    preloadedState: state as never,
    middleware: (gDM) => gDM({ serializableCheck: false, immutableCheck: false }),
  });
}

/** 标准 state：只有「产物为空」是默认值，各用例按需覆盖。 */
function baseState(overrides: Record<string, unknown> = {}) {
  return {
    project: { activeProjectId: 'p1', projects: [{ id: 'p1', path: APP_PATH }] },
    file: { activeScope: 'space', scopes: { space: { rootPath: '/Users/tester/ClawDao' } } },
    artifact: { entries: [] },
    ceoChat: { sessions: [], activeSessionId: SESSION_ID },
    ...overrides,
  };
}

/** 一条 write 工具调用。 */
function writeCall(id: string, path: string, status = 'done') {
  return { id, name: 'write', status, args: { file_path: path } };
}

beforeEach(() => {
  mockOpenProductTarget.mockReset();
});

describe('SessionArtifactPill —— 胶囊', () => {
  it('没有产物 ⇒ 不渲染胶囊', () => {
    render(
      <Provider store={makeStore(baseState())}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    expect(screen.queryByTestId('artifact-group-pill')).toBeNull();
  });

  it('有产物 ⇒ 渲染胶囊且数量对', () => {
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [
          {
            id: SESSION_ID,
            messages: [
              { toolCalls: [writeCall('t1', '/Users/tester/ClawDao/a.md')] },
              { toolCalls: [writeCall('t2', '/Users/tester/ClawDao/b.md')] },
            ],
          },
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    const pill = screen.getByTestId('artifact-group-pill');
    expect(pill.textContent).toContain('2');
  });

  it('⭐ status 不是 done 的工具调用 ⇒ 不出产物', () => {
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [
          {
            id: SESSION_ID,
            messages: [{ toolCalls: [writeCall('t1', '/Users/tester/ClawDao/a.md', 'running')] }],
          },
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    expect(screen.queryByTestId('artifact-group-pill')).toBeNull();
  });
});

describe('SessionArtifactPill —— Popover 列表', () => {
  it('⭐ 点开胶囊 ⇒ 列出文件名与所在目录', () => {
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [
          {
            id: SESSION_ID,
            messages: [
              { toolCalls: [writeCall('t1', '/Users/tester/ClawDao/projects/demo/docs/report.md')] },
            ],
          },
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('artifact-group-pill'));
    const items = screen.getAllByTestId('artifact-group-popover-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('report.md');
    expect(items[0].textContent).toContain('docs');
  });

  it('⭐ 点列表项 ⇒ 调 openProductTarget，参数是**路径本身**', () => {
    const path = '/Users/tester/ClawDao/projects/demo/docs/report.md';
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [{ id: SESSION_ID, messages: [{ toolCalls: [writeCall('t1', path)] }] }],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('artifact-group-pill'));
    fireEvent.click(screen.getAllByTestId('artifact-group-popover-item')[0]);
    expect(mockOpenProductTarget).toHaveBeenCalledTimes(1);
    expect(mockOpenProductTarget.mock.calls[0][0]).toBe(path);
  });

  it('⭐ 双轨数据源合并去重（toolCalls 与 artifact.entries 是同一个文件）', () => {
    const path = '/Users/tester/ClawDao/a.md';
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [{ id: SESSION_ID, messages: [{ toolCalls: [writeCall('t1', path)] }] }],
      },
      artifact: {
        entries: [
          {
            path,
            agentId: 'a1',
            agentName: 'CEO',
            sessionId: SESSION_ID,
            detectedAt: '2026-10-23T00:00:00Z',
            source: 'watcher',
            status: 'active',
          },
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('artifact-group-pill'));
    expect(screen.getAllByTestId('artifact-group-popover-item')).toHaveLength(1);
    expect(screen.getByTestId('artifact-group-pill').textContent).toContain('1');
  });

  it('⭐ 别的 session 的产物不出现在这里（作用域隔离）', () => {
    const state = baseState({
      ceoChat: {
        activeSessionId: SESSION_ID,
        sessions: [
          { id: SESSION_ID, messages: [{ toolCalls: [writeCall('t1', '/Users/tester/ClawDao/mine.md')] }] },
          { id: 'ceo-other', messages: [{ toolCalls: [writeCall('t2', '/Users/tester/ClawDao/other.md')] }] },
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('artifact-group-pill'));
    const items = screen.getAllByTestId('artifact-group-popover-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('mine.md');
  });

  it('⭐ artifact.entries 里**别的 session** 的条目也不出现（第二轨的作用域）', () => {
    // ⭐ 这条是「量具自证」时补的盲区：上一条只覆盖了 toolCalls 那一轨
    //   （别的 session 的 messages 根本不会被遍历）⇒ **entries 那一轨的
    //   作用域过滤没有被任何用例覆盖** ⇒ 把它去掉，测试仍然全绿。
    const entry = (sessionId: string, path: string) => ({
      path,
      agentId: 'a1',
      agentName: 'CEO',
      sessionId,
      detectedAt: '2026-10-23T00:00:00Z',
      source: 'watcher' as const,
      status: 'active' as const,
    });
    const state = baseState({
      artifact: {
        entries: [
          entry(SESSION_ID, '/Users/tester/ClawDao/mine.md'),
          entry('ceo-other', '/Users/tester/ClawDao/other.md'),
        ],
      },
    });
    render(
      <Provider store={makeStore(state)}>
        <SessionArtifactPill sessionId={SESSION_ID} />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('artifact-group-pill'));
    const items = screen.getAllByTestId('artifact-group-popover-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('mine.md');
    expect(items[0].textContent).not.toContain('other.md');
  });
});
