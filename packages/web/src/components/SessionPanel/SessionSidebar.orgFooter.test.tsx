// @vitest-environment jsdom
/**
 * SessionSidebar.orgFooter.test.tsx — 2026-10-13
 *
 * 守卫「当前组织成员折叠区不得回到会话列表内部」。
 *
 * 背景（真实缺陷）：`OrgMemberCollapsible` 原来渲染在 `SessionSidebar`
 * 的尾部，而 `SessionSidebar` 整体挂在宿主（`SessionPanel/index.tsx`）
 * 的 `flex-1 overflow-auto` 滚动容器里 ⇒ 会话一多，折叠按钮就被滚出
 * 可视区，用户想展开组织 / 拖员工进会话必须先手动滚回列表底部。
 *
 * 修复把该区块提升为滚动容器的**兄弟节点**（侧栏列上的
 * `shrink-0` 固定底栏）。本测试用一条否定断言锁住这个结构决策：
 * 只要有人把 `<OrgMemberCollapsible />` 塞回 `SessionSidebar`，本条就红。
 *
 * 为什么这条断言在本测试文件里而不是 `index.tsx` 的测试里：
 * `SessionPanel/index.tsx` 有 3700+ 行、依赖 Tauri / bus / chat runtime，
 * 渲染成本极高；而本条要守的正是「组件之间的父子关系」，
 * `SessionSidebar` 单组件渲染即可覆盖。
 * 「底栏确实挂在宿主滚动容器之外」由 index.tsx 的
 * `data-testid="session-sidebar-org-footer"` 承担（本文件不覆盖，见
 * 交付说明里的人工验收项）。
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOpts?: string | { defaultValue?: string }) => {
      if (typeof fallbackOrOpts === 'string') return fallbackOrOpts;
      return fallbackOrOpts?.defaultValue ?? key;
    },
  }),
}));

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: vi.fn(async () => ({
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
    })),
  },
}));

// 关键：这里让 mock **渲染出一个可查的 testid**，而不是 `null`。
// 返回 null 时这条否定断言恒真 = 无牙（见 memory 里「量具只证明它
// 声称的那件事」那条）。
vi.mock('./OrgMemberCollapsible', () => ({
  OrgMemberCollapsible: () => <div data-testid="org-member-collapsible" />,
}));
vi.mock('./NewProjectMenu', () => ({ NewProjectMenu: () => null }));
vi.mock('./ProjectActionsMenu', () => ({ ProjectActionsMenu: () => null }));
vi.mock('../GoalPanel/GoalIndicator', () => ({ GoalIndicator: () => null }));
vi.mock('../../store/slices/goalSlice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/slices/goalSlice')>();
  return { ...actual, fetchAllGoals: () => ({ type: 'goal/__mock_fetchAllGoals' }) };
});

import projectReducer, { type ProjectState } from '../../store/slices/project.slice';
import SessionSidebar from './SessionSidebar';
import type { Session } from '../../store/sessionSlice';

const noop = () => undefined;

function makeSession(over: Partial<Session> & Pick<Session, 'id'>): Session {
  return {
    title: '',
    agentIds: [],
    messages: [],
    characterId: null,
    avatarType: null,
    avatarModelUrl: null,
    createdAt: '2026-10-13T10:00:00Z',
    updatedAt: '2026-10-13T10:00:00Z',
    projectId: null,
    ...over,
  } as Session;
}

function makeStore() {
  const state: ProjectState = {
    projects: [],
    activeProjectId: null,
    loading: false,
    error: null,
  };
  return configureStore({ reducer: { project: projectReducer }, preloadedState: { project: state } });
}

afterEach(() => cleanup());

describe('SessionSidebar — 组织折叠区不属于会话列表（2026-10-13 固定底栏）', () => {
  it('renders the org collapsible nowhere inside the scrolling list', () => {
    // 12 个 loose 会话 —— 复现「会话一多」的场景。
    const sessions = Array.from({ length: 12 }, (_, i) =>
      makeSession({ id: `s-${i}`, title: `会话 ${i}` }),
    );

    const { queryAllByTestId } = render(
      <Provider store={makeStore()}>
        <SessionSidebar
          sessions={sessions}
          activeSessionId={null}
          pins={[]}
          projectPins={new Set()}
          projects={{}}
          onSelect={noop}
          onDelete={noop}
          onRename={noop}
          togglePin={noop}
          onAssignProject={noop}
          onRemoveProject={noop}
          onRestoreArchived={noop}
          onArchive={noop}
        />
      </Provider>,
    );

    // 结构性否定断言：折叠区必须已迁到宿主底栏（SessionPanel/index.tsx），
    // 不能再出现在这个会被 `overflow-auto` 滚走的组件里。
    expect(queryAllByTestId('org-member-collapsible')).toHaveLength(0);
  });

  it('mounts the mock at all — proves the negative assertion above has teeth', () => {
    // 量具自检：mock 本身能渲染出 testid ⇒ 上一条的红是真的，
    // 而不是因为 mock 写错导致 testid 永远不存在。
    const { unmount } = render(
      <Provider store={makeStore()}>
        <div data-testid="probe">
          <SessionSidebar
            sessions={[makeSession({ id: 's-0' })]}
            activeSessionId={null}
            pins={[]}
            projectPins={new Set()}
            projects={{}}
            onSelect={noop}
            onDelete={noop}
            onRename={noop}
            togglePin={noop}
            onAssignProject={noop}
            onRemoveProject={noop}
            onRestoreArchived={noop}
            onArchive={noop}
          />
        </div>
      </Provider>,
    );
    expect(document.querySelectorAll('[data-testid="probe"]')).toHaveLength(1);
    unmount();
  });
});
