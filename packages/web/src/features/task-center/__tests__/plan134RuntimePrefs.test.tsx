// @vitest-environment jsdom
/**
 * `features/task-center/__tests__/plan134RuntimePrefs.test.tsx` —— plan 134 守卫（web 侧）
 *
 * ⭐ 用户 2026-11-19 原话：
 *   ① 「能否在新建定时任务的时候，**指定数字员工**」
 *   ② 「执行结果，在任务中心的定时任务里添加一个**执行历史**即可，
 *       打开历史会有执行列表，**点开就能进行对应的员工执行会话**」
 *   ③ 拍板：**每次执行独立会话**（推翻 plan 133 的「一任务一会话」）
 *
 * | ID | 断言 | 变异 |
 * |---|---|---|
 * | **G78** | `buildTaskItem` 每次生成**新的** `runId` | M78 |
 * | **G79** | 会话 key 带 `runId`（前端缓存键 + sidecar 第三段） | M79 |
 * | **G80** | 「上期结果注入」：拼接 + 截断上限 + 查询失败降级 | M80 |
 * | **G81** | 新建定时任务**必须**指定执行员工（未选 ⇒ 报错拦住，不提交） | M81 |
 * | **G82** | 定时任务未指定员工 ⇒ 列表**显式标注**（不静默） | M82 |
 * | **G83** | 任务中心主视图有执行历史入口；执行历史 UI **只有一份实现** | M83 |
 * | **G84** | 执行记录有 `sessionKey` ⇒ 显示「查看会话」；没有 ⇒ **不显示** | M84 |
 * | **G85** | 指定的员工不存在 ⇒ **显式失败**（不静默换人）；系统保留 id 除外 | M85 |
 *
 * ⚠️ 读源码的守卫**必须先剥注释**（本仓已踩三次：fix-39 M5 / Δ155 / Δ164）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { createMockStore } from '../../../test-utils/store-factory';

// ── Tauri 桥桩（invoke / emitTo 都不该真跑）───────────────────────────────
vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async () => []),
  emitTo: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));

// ── 全局 store 桩（弹窗直接用 `store.dispatch`）───────────────────────────
const dispatchSpy = vi.fn();
vi.mock('../../../store', () => ({
  store: {
    getState: () => ({ orgEditor: { currentOrgId: 'org-test', nodes: [] } }),
    dispatch: (action: any) => dispatchSpy(action),
  },
}));

// ── 弹窗依赖的 thunk 桩 ───────────────────────────────────────────────────
vi.mock('../taskCenter.thunks', () => {
  const mk = (type: string) =>
    Object.assign(
      (payload: any) => ({ type: `${type}/requested`, payload }),
      {
        fulfilled: {
          type: `${type}/fulfilled`,
          match: (a: any) => a?.type === `${type}/fulfilled`,
        },
      },
    );
  return {
    createScheduledTask: mk('createScheduledTask'),
    updateScheduledTask: mk('updateScheduledTask'),
    loadScheduledTasks: mk('loadScheduledTasks'),
    // ⭐ 执行历史面板会 dispatch 它（自管模式）⇒ 桩里必须有，否则渲染就炸。
    //   ⚠️ 它必须是 **thunk 形态**（返回 promise）⇒ 组件调的 `.unwrap()` 才存在。
    //   `.unwrap` 是 `createAsyncThunk` 挂在 promise 上的 ⇒ 桩里也得手动挂。
    loadTaskExecutions: (payload: any) => () => {
      const p: any = Promise.resolve({
        type: 'loadTaskExecutions/fulfilled',
        payload: { taskId: payload?.taskId, executions: [] },
      });
      p.unwrap = () => p;
      return p;
    },
  };
});

// ── markdown 编辑器桩 ─────────────────────────────────────────────────────
vi.mock('../../../components/RichEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, mode }: any) => (
    <textarea
      data-testid="rich-editor-stub"
      data-mode={mode}
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

// ── 能力选择器桩 ─────────────────────────────────────────────────────────
vi.mock('../../capabilities/components/CapabilityDropdown', () => ({
  __esModule: true,
  CapabilityDropdown: ({ selectedIds, onChange }: any) => (
    <button
      type="button"
      data-testid="capability-dropdown-stub"
      data-selected={JSON.stringify(selectedIds ?? [])}
      onClick={() => onChange?.([...(selectedIds ?? []), 'skill-demo'])}
    >
      能力
    </button>
  ),
}));

import { CreateTaskModal } from '../CreateTaskModal';
import { UnifiedTaskList } from '../components/UnifiedTaskList';
import { ExecutionHistoryPanel } from '../components/ExecutionHistoryPanel';
import { buildTaskItem } from '../../../services/agentRouter/cronBridge.helpers';
import {
  composeWithPreviousRun,
  loadPreviousRunResult,
  PREVIOUS_RUN_MAX_CHARS,
} from '../../../services/cron/previousRunContext';
import type { UnifiedTask } from '../unifiedTask';

const WEB_SRC = join(__dirname, '..', '..', '..');
const CREATE_MODAL_PATH = join(WEB_SRC, 'features', 'task-center', 'CreateTaskModal.tsx');
const UNIFIED_LIST_PATH = join(WEB_SRC, 'features', 'task-center', 'components', 'UnifiedTaskList.tsx');
const TASK_LIST_PATH = join(WEB_SRC, 'features', 'task-center', 'TaskList.tsx');
const TASK_QUEUE_PATH = join(WEB_SRC, 'store', 'slices', 'taskQueue.slice.ts');

function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

/** 预置 store：orgEditor 的节点（员工下拉的数据源）+ taskCenter 的执行历史缓存。 */
function makeStore(executions: Record<string, any[]> = {}) {
  return createMockStore({
    preloadedState: {
      orgEditor: {
        currentOrgId: 'org-test',
        nodes: [{ id: 'emp-1', data: { name: '小王', roleTitle: '研究员' } }],
      },
      taskCenter: {
        tasks: [],
        loading: false,
        error: null,
        executions,
      },
    },
  });
}

function renderWithStore(ui: React.ReactElement, store = makeStore()) {
  return render(<Provider store={store as any}>{ui}</Provider>);
}

/** 最小可用的 UnifiedTask（只填组件用到的字段）。 */
function unifiedTask(over: Partial<UnifiedTask> = {}): UnifiedTask {
  return {
    id: 'task-1',
    source: 'scheduled',
    status: 'scheduled',
    name: '每日科技图文简报',
    content: '收集资讯',
    kind: 'cron',
    triggerText: '0 6 * * *',
    assigneeId: 'emp-1',
    assigneeName: '小王',
    enabled: true,
    nextRun: '2026-11-20T06:00:00.000Z',
    runCount: 3,
    failCount: 0,
    progress: undefined,
    error: undefined,
    ...over,
  } as UnifiedTask;
}

afterEach(() => {
  cleanup();
  dispatchSpy.mockClear();
});

// ─────────────────────────────────────────────────────────────────────────────
// G78 · runId
// ─────────────────────────────────────────────────────────────────────────────

describe('G78 —— 每次执行有**自己的** runId', () => {
  it('⭐⭐ 两次 buildTaskItem ⇒ 两个不同的 runId', () => {
    const a = buildTaskItem('t1', 'c', 'n', 'emp-1', 'user', 'cron', null);
    const b = buildTaskItem('t1', 'c', 'n', 'emp-1', 'user', 'cron', null);
    expect(a.runId).toBeTruthy();
    expect(b.runId).toBeTruthy();
    expect(a.runId).not.toBe(b.runId);
  });

  it('⭐ runId 要**短**（它会进 JSONL 文件名 ⇒ Windows MAX_PATH 260 是真约束）', () => {
    const a = buildTaskItem('t1', 'c', 'n', 'emp-1', 'user', 'cron', null);
    expect(a.runId!.length).toBeLessThanOrEqual(24);
    // 不许含冒号（会话 key 的分隔符）
    expect(a.runId).not.toContain(':');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G79 · 会话 key 带 runId
// ─────────────────────────────────────────────────────────────────────────────

describe('G79 —— 会话粒度 = 每次执行一个（推翻 plan 133）', () => {
  it('⭐⭐ 前端缓存键与 sidecar 第三段都带 runId', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toContain('runSuffix');
    expect(src).toMatch(/taskSessionKey = ready\.scheduledTaskId\s*\?\s*`pi-task-\$\{ready\.assigneeId\}-\$\{ready\.scheduledTaskId\}\$\{runSuffix\}`/);
    expect(src).toMatch(/taskSessionId = ready\.scheduledTaskId\s*\?\s*`task-\$\{ready\.scheduledTaskId\}\$\{runSuffix\}`/);
  });

  it('⭐⭐ 不许再出现「一任务一会话」的老写法（无 runId 的拼接）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).not.toMatch(/`pi-task-\$\{ready\.assigneeId\}-\$\{ready\.scheduledTaskId\}`/);
    expect(src).not.toMatch(/`task-\$\{ready\.scheduledTaskId\}`/);
  });

  it('⭐⭐ 每次执行都新建会话 ⇒ 必须**用完就释放**（否则 activeSessions 逐次泄漏）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toContain('releaseEmployeeSession');
    // 完成与失败**两条路**都要释放
    const hits = src.match(/releaseEmployeeSession\(taskSessionKey\)/g) ?? [];
    expect(hits.length).toBeGreaterThanOrEqual(2);
  });

  it('⭐ sidecar 侧真实会话 key 与前端**逐字一致**（都走 employeeTopicFor）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toContain('employeeTopicFor(ready.assigneeId, taskSessionId)');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G80 · 上期结果注入
// ─────────────────────────────────────────────────────────────────────────────

describe('G80 —— 「参考上期」由**上期产物**满足（不是共享会话）', () => {
  it('⭐⭐ 拼接：上期结果 + 本次任务，且明确分段', () => {
    const out = composeWithPreviousRun('写今天的简报', {
      text: '昨天讲了三件事',
      finishedAt: '2026-11-19T06:00:00.000Z',
    });
    expect(out).toContain('昨天讲了三件事');
    expect(out).toContain('写今天的简报');
    expect(out).toContain('【上一次执行结果');
    expect(out).toContain('【本次任务】');
  });

  it('⭐⭐ 上期结果超长 ⇒ **截断**（不然 prompt 每次都膨胀）', () => {
    const long = 'x'.repeat(PREVIOUS_RUN_MAX_CHARS + 500);
    const out = composeWithPreviousRun('c', { text: long });
    expect(out.length).toBeLessThan(long.length + 1000);
    expect(out).toContain('已截断');
  });

  it('⭐⭐ 查历史失败 ⇒ **降级为「无上期」**（不让历史查询拖垮本次执行）', async () => {
    const { invoke } = await import('../../../services/tauri');
    (invoke as any).mockRejectedValueOnce(new Error('db down'));
    await expect(loadPreviousRunResult('task-1')).resolves.toBeNull();
  });

  it('⭐ 查历史**只认成功且有结果**的记录', async () => {
    const { invoke } = await import('../../../services/tauri');
    (invoke as any).mockResolvedValueOnce([
      { id: 'e1', status: 'failed', result: '炸了' },
      { id: 'e2', status: 'completed', result: '' },
      { id: 'e3', status: 'completed', result: '好的那期' },
    ]);
    const hit = await loadPreviousRunResult('task-1');
    expect(hit?.text).toBe('好的那期');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G81 · 新建定时任务必须指定执行员工
// ─────────────────────────────────────────────────────────────────────────────

describe('G81 —— 新建定时任务**必须**指定执行员工', () => {
  function renderModal() {
    return renderWithStore(<CreateTaskModal onClose={() => {}} mode="cron" />);
  }

  function setContent(value: string) {
    const fallback = document.querySelector(
      'textarea[placeholder*="描述任务内容"]',
    ) as HTMLTextAreaElement | null;
    if (fallback) {
      fireEvent.change(fallback, { target: { value } });
      return;
    }
    const stub = screen.queryByTestId('rich-editor-stub') as HTMLTextAreaElement | null;
    if (stub) fireEvent.change(stub, { target: { value } });
  }

  it('⭐⭐ 没选员工 ⇒ **报错拦住**，且**不提交**', () => {
    renderModal();
    setContent('每天早上写一份科技简报');
    fireEvent.submit(document.querySelector('form')!);

    expect(screen.getByTestId('task-form-error')).toBeTruthy();
    expect(screen.getByTestId('task-form-error').textContent).toContain('必须指定执行员工');
    // 关键：**没有**发出创建动作
    const created = dispatchSpy.mock.calls
      .map(([a]) => a)
      .find((a: any) => a?.type === 'createScheduledTask/requested');
    expect(created).toBeUndefined();
  });

  it('⭐⭐ 选了员工 ⇒ 正常提交（payload 带 assigneeId）', () => {
    renderModal();
    setContent('每天早上写一份科技简报');
    fireEvent.change(screen.getByTestId('task-assignee-select'), { target: { value: 'emp-1' } });
    fireEvent.submit(document.querySelector('form')!);

    const created = dispatchSpy.mock.calls
      .map(([a]) => a)
      .find((a: any) => a?.type === 'createScheduledTask/requested');
    expect(created).toBeTruthy();
    expect(created.payload.assigneeId).toBe('emp-1');
  });

  it('⭐ 「不指定员工」选项写清后果（不留给「悄悄换人」的坑）', () => {
    renderModal();
    const options = Array.from(document.querySelectorAll('option')).map((o) => o.textContent || '');
    expect(options.some((o) => o.includes('CEO 代跑'))).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G82 · 未指定员工 ⇒ 列表显式标注
// ─────────────────────────────────────────────────────────────────────────────

describe('G82 —— 未指定执行员工 ⇒ 列表**显式标注**', () => {
  it('⭐⭐ 定时任务没有 assignee ⇒ 显示「未指定执行员工」', () => {
    renderWithStore(
      <UnifiedTaskList
        tasks={[unifiedTask({ assigneeId: undefined, assigneeName: undefined })]}
        onEdit={() => {}}
        onToggle={() => {}}
        onDelete={() => {}}
        onTrigger={() => {}}
      />,
    );
    expect(screen.getByText(/未指定执行员工/)).toBeTruthy();
  });

  it('⭐ 指定了员工 ⇒ 不显示那条警示', () => {
    renderWithStore(
      <UnifiedTaskList
        tasks={[unifiedTask()]}
        onEdit={() => {}}
        onToggle={() => {}}
        onDelete={() => {}}
        onTrigger={() => {}}
      />,
    );
    expect(screen.queryByText(/未指定执行员工/)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G83 · 执行历史接线（且只有一份实现）
// ─────────────────────────────────────────────────────────────────────────────

describe('G83 —— 任务中心主视图接上执行历史（且只有一份实现）', () => {
  it('⭐⭐ `UnifiedTaskList` 有执行历史入口 + 挂共享组件', () => {
    const src = sourceOf(UNIFIED_LIST_PATH);
    expect(src).toContain('ExecutionHistoryPanel');
    expect(src).toContain('task-history-');
  });

  it('⭐⭐ 渲染级：定时任务行有「执行历史」按钮，点开出现面板', () => {
    const task = unifiedTask();
    renderWithStore(
      <UnifiedTaskList
        tasks={[task]}
        onEdit={() => {}}
        onToggle={() => {}}
        onDelete={() => {}}
        onTrigger={() => {}}
      />,
    );
    expect(screen.queryByTestId('execution-history-panel')).toBeNull();
    fireEvent.click(screen.getByTestId(`task-history-${task.id}`));
    expect(screen.getByTestId('execution-history-panel')).toBeTruthy();
  });

  it('⭐⭐ 执行历史 UI **只有一份实现**（`TaskList` 也用共享组件，不各写各的）', () => {
    const listSrc = sourceOf(TASK_LIST_PATH);
    const unifiedSrc = sourceOf(UNIFIED_LIST_PATH);
    expect(listSrc).toContain('ExecutionHistoryPanel');
    expect(unifiedSrc).toContain('ExecutionHistoryPanel');
    // 两处都不许再自带一份「执行历史」列表渲染
    expect(listSrc).not.toContain('执行历史展开');
    expect(listSrc).not.toMatch(/exec\.status === 'completed' \? '成功'/);
  });

  it('⭐ 时间格式化也只有一份（`TaskList` 从共享组件取）', () => {
    expect(sourceOf(TASK_LIST_PATH)).not.toMatch(/function formatDateTime\(/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G84 · 点执行记录 → 进那次执行的会话
// ─────────────────────────────────────────────────────────────────────────────

describe('G84 —— 执行记录可点开进**那次**的员工会话', () => {
  it('⭐⭐ 有 sessionKey ⇒ 显示「查看会话」按钮', () => {
    renderWithStore(
      <ExecutionHistoryPanel
        taskId="task-1"
        executions={[
          {
            id: 'e1',
            taskId: 'task-1',
            startedAt: '2026-11-19T06:00:00.000Z',
            status: 'completed',
            sessionKey: 'clawdao:employee:emp-1:task-t-run-1',
          },
        ]}
      />,
      makeStore(),
    );
    expect(screen.getByTestId('execution-open-session')).toBeTruthy();
  });

  it('⭐⭐ 没有 sessionKey（存量记录）⇒ **不显示**按钮（不显示点了没反应的东西）', () => {
    renderWithStore(
      <ExecutionHistoryPanel
        taskId="task-1"
        executions={[
          {
            id: 'e1',
            taskId: 'task-1',
            startedAt: '2026-11-19T06:00:00.000Z',
            status: 'completed',
          },
        ]}
      />,
      makeStore(),
    );
    expect(screen.queryByTestId('execution-open-session')).toBeNull();
  });

  it('⭐⭐ 点「查看会话」⇒ 走 `onOpenSession`（带上 sessionKey 与那条记录）', () => {
    const onOpen = vi.fn();
    renderWithStore(
      <ExecutionHistoryPanel
        taskId="task-1"
        onOpenSession={onOpen}
        executions={[
          {
            id: 'e1',
            taskId: 'task-1',
            startedAt: '2026-11-19T06:00:00.000Z',
            status: 'completed',
            sessionKey: 'clawdao:employee:emp-1:task-t-run-1',
          },
        ]}
      />,
      makeStore(),
    );
    fireEvent.click(screen.getByTestId('execution-open-session'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toBe('clawdao:employee:emp-1:task-t-run-1');
  });

  it('⭐ 默认行为：先 `ensureSessionLoaded` 再切会话（否则面板空白）', () => {
    const src = stripSourceComments(readFileSync(
      join(WEB_SRC, 'features', 'task-center', 'components', 'ExecutionHistoryPanel.tsx'),
      'utf-8',
    ));
    expect(src).toContain('ensureSessionLoaded');
    expect(src).toContain('switchActiveSession');
    expect(src).toContain('session:activated');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G85 · 员工失效 ⇒ 显式失败
// ─────────────────────────────────────────────────────────────────────────────

describe('G85 —— 指定的员工不存在 ⇒ **显式失败**（不静默换人）', () => {
  it('⭐⭐ 判据存在，且排除系统保留 id（否则会误杀即时派工）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toContain('RESERVED_ASSIGNEE_IDS');
    expect(src).toContain("new Set<string>(['ceo', 'ceo-director'])");
    expect(src).toMatch(/failTask\(\{ taskId: ready\.id, error: errorMsg \}\)/);
  });

  it('⭐ 失败也要落执行记录（执行历史里看得见这次失败）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toMatch(/recordScheduledTaskExec\(ready, 'failed', undefined, errorMsg\)/);
  });

  it('⭐⭐ 新建时「未指定」≠「员工不存在」（前者继续跑 CEO，后者才失败）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    // 判据里必须显式要求 assigneeId 非空
    expect(src).toMatch(/ready\.assigneeId &&\s*!readyEmployee/);
  });
});
