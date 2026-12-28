// @vitest-environment jsdom
/**
 * store/slices/__tests__/plan140-lazy-hydration.test.ts — v1.0.36 / plan 140
 *
 * 守卫「W2 惰性水合」：**启动期不拉正文**，正文**激活时**才拉。
 *
 * ── 为什么要有（plan 139 §4.4 的实测）────────────────────────────────
 *   一次启动 = **848 次** `GET /api/sessions/:key/entries` = **1073.5 MiB**
 *   ⇒ 这是「10 小时 ~6 GB」里最大的一桶 ⇒ plan 139 §2.2 登记的 W2。
 *
 * ── ⭐ 量具怎么造的（**这是本文件最要紧的部分**）───────────────────────
 *   plan 139 §4.1 已经踩过三轮「量具失明」⇒ **不在 store 层数调用次数**。
 *   本文件把计数打在**网络出口**上：
 *
 *     mock `gatewayService.getSessionEntries` ⇒ 它**就是**那条 HTTP 请求
 *     ⇒ 真实水合会经过它（`hydrateSession` 是**真的**在跑，只把网络出口替掉）
 *     ⇒ 计数器 = **真的发出去的正文请求数**
 *
 *   ⇒ 变异「`loadSessions` 里又去 hydrate」⇒ 计数从 0 变 N ⇒ 立刻打红。
 *
 * ── 守卫清单 ─────────────────────────────────────────────────────────
 *   G1 `loadSessions` ⇒ **正文请求数 = 0**（启动期零正文）
 *   G2 `loadSessions` ⇒ 会话行**一个不少**，且 title / messageCount / firstMessage 齐全
 *   G3 `switchActiveSession` ⇒ 目标会话的正文**被拉一次**
 *   G4 已有正文再切 ⇒ **不重复拉**（否则点一次会话就重拉 31 MB）
 *   G5 CEO restore ⇒ **正文请求数 = 0**，且**有消息的 CEO 会话一个不少**
 *   G6 只有元数据时，项目副标题仍能判「landed」
 *   G7 归档行的消息数取**元数据** `messageCount`（正文为空也显示真实条数）
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 网络出口替身：计数打在**真的那条请求**上 ──────────────────────────
const mockGetSessionEntries = vi.hoisted(() =>
  vi.fn(async (_key: string) => ({ entries: [] as any[] })),
);
const mockListSessions = vi.hoisted(() =>
  vi.fn(async () => ({ sessions: [] as any[] })),
);

vi.mock('../../../services/http/gatewayService', () => ({
  listSessions: mockListSessions,
  getSessionEntries: mockGetSessionEntries,
  appendSessionMessage: vi.fn(),
  deleteSessionOnDisk: vi.fn(),
}));

vi.mock('../../../services/session/sessionProjectStore', () => ({
  loadSessionProjects: vi.fn(async () => ({})),
  persistSessionProject: vi.fn(async () => undefined),
}));

vi.mock('../../../services/plan/planRefresh', () => ({
  refreshPlanFromSession: vi.fn(),
}));

// i18n：把 count 渲染出来（G7 要断言「12 条」而不是「0 条」）
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: unknown) => {
      if (typeof opts === 'string') return opts;
      const count = (opts as { count?: unknown } | undefined)?.count;
      if (typeof count === 'number') return `${key}:${count}`;
      return (opts as { defaultValue?: string } | undefined)?.defaultValue ?? key;
    },
  }),
}));

import sessionReducer, { loadSessions, switchActiveSession } from '../../sessionSlice';
import chatSessionReducer from '../../slices/chatSession.slice';
import ceoChatReducer, { restoreCeoChatFromDisk } from '../../slices/ceoChat.slice';
import { resolveProjectSubtitle, displayMessageCount } from '../../../components/SessionPanel/derive';
import { ArchivedSessionRow } from '../../../components/SessionPanel/ArchivedSessionRow';
import { CeoSessionRow } from '../../../stage/components/CeoSessionRow';
import type { Session } from '../../sessionSlice';
import type { CeoChatSession } from '../../slices/ceoChat.slice';

// ⚠️ 用 `fileURLToPath(import.meta.url)` 而不是 `import.meta.dir`
//   （后者是 Bun 专有 ⇒ vitest 下是 undefined ⇒ join 直接抛 TypeError）。
const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// ⭐ v1.0.39 / plan 195 —— 会话行从 SessionSidebar 抽到 SessionRow.tsx
//   （800 行硬阻断）⇒ G8 的源码级守卫跟着**行组件**走，判据不变。
const SIDEBAR_SRC = join(SRC_ROOT, 'components', 'SessionPanel', 'SessionRow.tsx');

/**
 * ⭐ 剥掉注释再匹配（AGENTS.md「量具纪律」）：
 *   读源码的守卫**必须先剥注释** ⇒ 否则「在注释里写一句正确的话」就恒绿
 *   ⇒ 真正的变异（把实现改回旧写法）反而漏过。
 */
const stripComments = (code: string): string =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const EMP_KEY = 'clawdao:employee:emp-1';
const CEO_KEY = 'clawdao:ceo:ceo-1';
const EMPTY_KEY = 'clawdao:employee:emp-empty';

const ROWS = [
  {
    key: EMP_KEY,
    name: '员工会话 A',
    path: '/tmp/a.jsonl',
    cwd: '/tmp',
    created: '2026-11-01T00:00:00.000Z',
    modified: '2026-11-02T00:00:00.000Z',
    messageCount: 12,
    firstMessage: '第一条用户消息',
    active: false,
    role: 'employee',
    ownerId: 'emp-1',
  },
  {
    key: CEO_KEY,
    name: '',
    path: '/tmp/ceo-1.jsonl',
    cwd: '/tmp',
    created: '2026-11-01T00:00:00.000Z',
    modified: '2026-11-03T00:00:00.000Z',
    messageCount: 7,
    firstMessage: 'CEO 第一条用户消息',
    active: false,
    role: 'ceo',
    ownerId: 'ceo',
  },
  {
    key: EMPTY_KEY,
    name: '',
    path: '/tmp/empty.jsonl',
    cwd: '/tmp',
    created: '2026-11-01T00:00:00.000Z',
    modified: '2026-11-01T00:00:00.000Z',
    messageCount: 0,
    firstMessage: '(no messages)',
    active: false,
    role: 'employee',
    ownerId: 'emp-empty',
  },
];

function makeStore() {
  return configureStore({
    reducer: {
      session: sessionReducer,
      ceoChat: ceoChatReducer,
      chatSession: chatSessionReducer,
    },
  });
}

/**
 * 等 thunk 链跑完。
 *
 * ⚠️ `switchActiveSession` 内部是 `void dispatch(...)` ⇒ 不是 await 链；
 * 而且 `ensureSessionLoaded` 里有**动态 import**（`hydrateFromSidecar`）
 * ⇒ 需要**宏任务**才能resolve ⇒ 固定次数的 microtask flush 不够
 * ⇒ 这里用轮询等到条件成立（实测 setTimeout(0) 一次不够，10 ms 够）。
 */
async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate() && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(() => {
  mockGetSessionEntries.mockReset();
  mockGetSessionEntries.mockImplementation(async (_key: string) => ({
    entries: [
      {
        type: 'message',
        id: 'm1',
        timestamp: '2026-11-02T00:00:00.000Z',
        message: { role: 'user', content: '第一条用户消息' },
      },
      {
        type: 'message',
        id: 'm2',
        timestamp: '2026-11-02T00:01:00.000Z',
        message: { role: 'assistant', content: '好的' },
      },
    ],
  }));
  mockListSessions.mockReset();
  mockListSessions.mockImplementation(async () => ({ sessions: ROWS }));
  cleanup();
});

describe('plan 140 —— W2 惰性水合', () => {
  it('G1 · loadSessions 拉 0 次正文（启动期零正文请求）', async () => {
    const store = makeStore();
    await store.dispatch(loadSessions() as never);
    expect(mockGetSessionEntries).not.toHaveBeenCalled();
  });

  it('G2 · 会话行一个不少，且 title / messageCount / firstMessage 齐全', async () => {
    const store = makeStore();
    await store.dispatch(loadSessions() as never);
    const sessions = store.getState().session.sessions;
    // ⭐ v1.0.39（2026-12-12）—— CEO 会话**已从员工列表排除** ⇒ 只剩 2 条员工会话。
    //   plan 139 §276 当初写的「不能跳过 CEO 会话」是为了「不改变可见行为」，
    //   同时把「CEO 会话该不该显示在员工会话列表」列为**待定产品语义**；
    //   用户 2026-12-12 批注给了结论：「这个是 CEO 会话吧，不能显示在『员工』页面里」
    //   ⇒ 以用户结论为准，`loadSessions` 过滤 `clawdao:ceo:*`。
    //   （守卫见 `store/__tests__/dispatch-task-session-visibility.test.tsx` G9）
    expect(sessions).toHaveLength(2);

    const emp = sessions.find((s) => s.id === EMP_KEY)!;
    expect(emp.title).toBe('员工会话 A');
    expect(emp.messageCount).toBe(12);
    expect(emp.firstMessage).toBe('第一条用户消息');
    expect(emp.messages).toHaveLength(0); // ⭐ 正文按需

    // CEO 会话**不再**进员工列表（老板页走 `ceoChat` 切片，另有一条恢复路径）
    const ceo = sessions.find((s) => s.id === CEO_KEY);
    expect(ceo, 'CEO 会话不能出现在员工页会话列表里').toBeFalsy();
  });

  it('G3 · switchActiveSession ⇒ 目标会话的正文被拉一次', async () => {
    const store = makeStore();
    await store.dispatch(loadSessions() as never);
    await store.dispatch(switchActiveSession(EMP_KEY) as never);
    await waitFor(() => mockGetSessionEntries.mock.calls.length > 0);
    expect(mockGetSessionEntries).toHaveBeenCalledTimes(1);
    expect(mockGetSessionEntries.mock.calls[0][0]).toBe(EMP_KEY);
    const emp = store.getState().session.sessions.find((s) => s.id === EMP_KEY)!;
    expect(emp.messages.length).toBeGreaterThan(0);
  });

  it('G4 · 已有正文再切 ⇒ 不重复拉（否则点一次就重拉 31 MB）', async () => {
    const store = makeStore();
    await store.dispatch(loadSessions() as never);
    await store.dispatch(switchActiveSession(EMP_KEY) as never);
    await waitFor(() => mockGetSessionEntries.mock.calls.length > 0);
    expect(mockGetSessionEntries).toHaveBeenCalledTimes(1);

    // 再切一次同一个会话 ⇒ 已经有正文 ⇒ **不重复拉**
    await store.dispatch(switchActiveSession(EMP_KEY) as never);
    await new Promise((r) => setTimeout(r, 30));
    expect(mockGetSessionEntries).toHaveBeenCalledTimes(1);
  });

  it('G5 · CEO restore 拉 0 次正文，且有消息的 CEO 会话一个不少', async () => {
    const store = makeStore();
    await store.dispatch(restoreCeoChatFromDisk() as never);
    expect(mockGetSessionEntries).not.toHaveBeenCalled();
    const ceoSessions = store.getState().ceoChat.sessions;
    // `messageCount > 0` 的 CEO 会话必须留下；`messageCount === 0` 的不留
    const ids = ceoSessions.map((s) => s.id);
    expect(ids).toContain('ceo-1');
    expect(ids).not.toContain('ceo-empty');
  });

  it('G6 · 只有元数据时，项目副标题仍能判「landed」（且判的是**落地**的那个）', () => {
    // ⭐⭐ 这个用例的判据是被变异 M3 **逼出来的**：
    //   初版只有一个会话 ⇒ 「step2（挑落地的）」与「step3（挑最新的）」**结果相同**
    //   ⇒ 把判据改回扫 `messages` 也不会红 ⇒ **假守卫**。
    //   ⇒ 必须有**两个**会话：一个「落地但更旧」+ 一个「更新但没落地」
    //   ⇒ 两条路径才会给出**不同**的答案。
    const landed: Session = {
      id: 'landed',
      title: '落地的老会话',
      agentIds: [],
      messages: [], // ⭐ 正文没拉
      characterId: 'emp-1',
      avatarType: null,
      avatarModelUrl: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      messageCount: 5,
      firstMessage: '落地的第一条用户消息',
    };
    const freshButEmpty: Session = {
      id: 'fresh-but-empty',
      title: '更新但没落地',
      agentIds: [],
      messages: [],
      characterId: 'emp-1',
      avatarType: null,
      avatarModelUrl: null,
      createdAt: '2026-11-02T00:00:00.000Z',
      updatedAt: '2026-11-03T00:00:00.000Z',
      messageCount: 0,
      firstMessage: '(no messages)',
    };
    const now = Date.parse('2026-11-04T00:00:00.000Z');
    // ⭐ 期望「落地的那个」⇒ 判据必须读**元数据**（正文是空的）
    expect(resolveProjectSubtitle([landed, freshButEmpty], now)).toBe('落地的老会话');
  });

  it('G7 · 归档行的消息数取元数据 messageCount（正文为空也显示真实条数）', () => {
    const s: Session = {
      id: EMP_KEY,
      title: '员工会话 A',
      agentIds: [],
      messages: [], // ⭐ 正文没拉
      characterId: 'emp-1',
      avatarType: null,
      avatarModelUrl: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
      messageCount: 12,
      firstMessage: '第一条用户消息',
    };
    render(
      <ArchivedSessionRow
        session={s}
        active={false}
        displayName="员工会话 A"
        onSelect={() => {}}
        onDelete={() => {}}
        onRestore={() => {}}
      />,
    );
    expect(screen.getByText(/session\.messageCount:12/)).toBeTruthy();
  });

  // ════════════════════════════════════════════════════════════════════════
  // ⭐⭐ G8~G10 —— 真机 UI 自检抓到的**回归**的守卫（2026-11-21）
  //
  // 现象：W2 落地后，**员工页**（`SessionSidebar`）与 **CEO 右栏**
  //   （`CeoSessionRow`）的「N 条消息」**全变成 0 条消息**。
  // 病根：列表期不再水合正文 ⇒ `session.messages` 是空的
  //      ⇒ 两个列表都还在读 `session.messages.length`。
  // ⇒ 修法：**单一口径** `displayMessageCount`（元数据 `messageCount`
  //      与内存 `messages.length` 取**较大值**）。
  //
  // ⚠️ G8 是**源码级**守卫 ⇒ 必须**先剥注释再匹配**
  //   （AGENTS.md：读源码的守卫不剥注释 ⇒ 注释里写一句就恒绿 ⇒ 变异漏过）。
  // ════════════════════════════════════════════════════════════════════════

  it('G8 · 员工侧会话行走 displayMessageCount（不再直接读 messages.length）', () => {
    const src = stripComments(readFileSync(SIDEBAR_SRC, 'utf-8'));
    expect(
      /displayMessageCount\(\s*session\s*\)/.test(src),
      '员工侧会话行（SessionRow）没有走 displayMessageCount ⇒ 列表会显示「0 条消息」',
    ).toBe(true);
    expect(
      /session\.messages\.length/.test(src),
      '员工侧会话行（SessionRow）还在直接读 session.messages.length ⇒ 列表会显示「0 条消息」',
    ).toBe(false);
  });

  it('G9 · CEO 会话行的消息数取元数据（正文为空也显示真实条数）', () => {
    const s: CeoChatSession = {
      id: 'ceo-1',
      title: 'CEO 会话',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
      messages: [], // ⭐ 正文没拉
      messageCount: 9,
    };
    render(
      <CeoSessionRow
        session={s}
        displayTitle="CEO 会话"
        isActive={false}
        isRunning={false}
        isPinned={false}
        isRenaming={false}
        renameDraft=""
        onRenameDraftChange={() => {}}
        onStartRename={() => {}}
        onCancelRename={() => {}}
        onCommitRename={() => {}}
        onSelect={() => {}}
        onTogglePin={() => {}}
        onDelete={() => {}}
      />,
    );
    expect(screen.getByText(/9 条消息/)).toBeTruthy();
  });

  it('G10 · displayMessageCount 口径：列表期取磁盘、聊过之后取内存（较大值）', () => {
    // 列表期：正文没拉 ⇒ 取元数据
    expect(displayMessageCount({ messageCount: 12, messages: [] })).toBe(12);
    // 老数据（没有 messageCount）⇒ 回退读内存
    expect(displayMessageCount({ messages: [1, 2, 3] })).toBe(3);
    // 聊过之后：内存比磁盘新 ⇒ 取内存
    expect(displayMessageCount({ messageCount: 3, messages: [1, 2, 3, 4, 5] })).toBe(5);
    // 两个都没有 ⇒ 0
    expect(displayMessageCount({})).toBe(0);
  });
});
