// @vitest-environment jsdom
/**
 * `features/task-center/__tests__/plan133RuntimePrefs.test.tsx` —— plan 133 守卫（web 侧）
 *
 * ⭐ 用户 2026-11-19 截图批注（图1/图2）：
 *   「循环定时任务总是提示**未授权**而执行失败，请调研一下在新建或修改定时任务的时候，
 *   是否可以把**会话的输入框**直接引入，顺便把**授权、技能**等也纳入其中」
 *
 * ## 取证（真机，不是推测）
 *
 * 用户本机 `clawdao.db` 的 `task_executions.result` 原文：
 *   「连续两次授权超时（各 60 秒），第三次会触发强制收尾，所以我停手汇报。」
 *   「`bash` 连续两次等待授权超时（各 60s）」
 *
 * ⇒ 根因：定时任务走的是**派工路**（`taskQueue` → `employeeAdapter` → sidecar prompt），
 *   而这条路的 prompt 载荷**从不带** `alwaysApprove` / `capabilityIds` ⇒
 *   审批门按「交互回合」处理 ⇒ `bash`/`write`/`edit` 每次等满 60s 等一个
 *   **根本没人能点的**审批弹窗 ⇒ 连续 3 次熔断 ⇒ 任务停在「授权超时」。
 *
 * ## 守卫清单
 *
 * | ID | 断言 | 变异 |
 * |---|---|---|
 * | **G71** | `buildTaskItem` 把 `runtimePrefs` 带上（到期事件 → 任务条目） | M71 |
 * | **G72** | 任务弹窗有「执行设置」区块；「始终授权」**默认开** | M72 |
 * | **G73** | 提交时把 `runtimePrefs` 随任务下发（关掉开关 ⇒ `alwaysApprove:false`） | M73 |
 * | **G74** | 能力选择器**复用**会话输入框那一份 `CapabilityDropdown`（不新造） | M74 |
 * | **G75** | LLM 工具层**不暴露**授权开关（不许模型自我授权），但兜底默认自动授权 | M75 |
 * | **G76** | 定时任务**一任务一会话**（任务 A 的授权不漏给任务 B） | M76 |
 * | **G77** | 执行参数**按轮**下发（会话按员工缓存 ⇒ 建会话时的值会漏给下一轮） | M77 |
 *
 * ⚠️ 读源码的守卫**必须先剥注释**（本仓已踩三次：fix-39 M5 / Δ155 / Δ164）。
 * ⚠️ 断言口径**不与被测对象共用**：弹窗行为走**渲染级**断言，
 *    契约/默认值走**导入级**断言（不 grep 源码里的字面量）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { createMockStore } from '../../../test-utils/store-factory';

// ── 全局 store 桩（弹窗直接用 `store.dispatch`，不走 Provider）──────────────
const dispatchSpy = vi.fn();

vi.mock('../../../store', () => ({
  store: {
    getState: () => ({ orgEditor: { currentOrgId: 'org-test', nodes: [] } }),
    dispatch: (action: any) => dispatchSpy(action),
  },
}));

// ── 弹窗依赖的 thunk 桩：把 payload 变成可断言的普通 action ─────────────────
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
  };
});

// ── markdown 编辑器桩（CodeMirror/antd 太重）────────────────────────────────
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

// ── 能力选择器桩：捕获 props（真实实现会去拉 skillService / MCP registry）────
vi.mock('../../capabilities/components/CapabilityDropdown', () => ({
  __esModule: true,
  CapabilityDropdown: ({ selectedIds, onChange, scope }: any) => (
    <button
      type="button"
      data-testid="capability-dropdown-stub"
      data-scope={scope}
      data-selected={JSON.stringify(selectedIds ?? [])}
      onClick={() => onChange?.([...(selectedIds ?? []), 'skill-demo'])}
    >
      能力
    </button>
  ),
}));

import { CreateTaskModal } from '../CreateTaskModal';
import { buildTaskItem } from '../../../services/agentRouter/cronBridge.helpers';
import { DEFAULT_TASK_RUNTIME_PREFS } from '../../../services/skills/schedulingTools';
import {
  resolveTurnRuntimePrefs,
  runtimePrefsBodyFields,
} from '../../../services/adapters/agent-server-turn-options';

const WEB_SRC = join(__dirname, '..', '..', '..');
const CREATE_MODAL_PATH = join(WEB_SRC, 'features', 'task-center', 'CreateTaskModal.tsx');
const TASK_QUEUE_PATH = join(WEB_SRC, 'store', 'slices', 'taskQueue.slice.ts');
const AGENT_SERVER_PATH = join(WEB_SRC, 'services', 'adapters', 'agent-server.ts');
const SCHEDULING_TOOLS_PATH = join(WEB_SRC, 'services', 'skills', 'schedulingTools.ts');

function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

function renderModal() {
  // ⭐ v1.0.35 / plan 134 —— 「新建定时任务**必须**指定执行员工」⇒
  //   预置一个员工节点，并在提交前选中它（否则提交会被 plan 134 的校验拦下）。
  const store = createMockStore({
    preloadedState: {
      orgEditor: { nodes: [{ id: 'emp-1', data: { name: '小王', roleTitle: '研究员' } }] },
    },
  });
  return render(
    <Provider store={store as any}>
      {/* ⭐ mode="cron"：默认是 'instant'（即时派工），走不到「定时任务」那条提交路。 */}
      <CreateTaskModal onClose={() => {}} mode="cron" />
    </Provider>,
  );
}

/**
 * 写「任务内容」。
 *
 * ⚠️ 内容走 `MarkdownField` ⇒ 里面的 `RichEditor` 是 **懒加载**（`React.lazy`）
 *   ⇒ 加载前是 fallback textarea、加载后是编辑器本体 ⇒ 两条路径都要能写进去。
 */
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

/** 从 dispatch 记录里找出某个 thunk 的 payload。 */
function dispatchedPayload(type: string): any {
  const hit = dispatchSpy.mock.calls
    .map(([action]) => action)
    .find((action: any) => action?.type === `${type}/requested`);
  return hit?.payload;
}

afterEach(() => {
  cleanup();
  dispatchSpy.mockClear();
});

// ─────────────────────────────────────────────────────────────────────────────
// G71 · 到期事件把执行参数带进任务条目
// ─────────────────────────────────────────────────────────────────────────────

describe('G71 —— `buildTaskItem` 携带 runtimePrefs', () => {
  it('⭐⭐ 定时任务到期 ⇒ 任务条目上带着 `runtimePrefs`', () => {
    const item = buildTaskItem(
      'task-77',
      '写一份日报',
      '每日日报',
      'emp-1',
      'user',
      'cron',
      null,
      { alwaysApprove: true, capabilityIds: ['skill-demo'] },
    );
    expect(item.runtimePrefs).toEqual({ alwaysApprove: true, capabilityIds: ['skill-demo'] });
  });

  it('⭐ 没有执行参数时**不凭空造**空对象（老任务保持旧行为）', () => {
    const item = buildTaskItem('task-78', 'c', 'n', 'emp-1', 'user', 'cron', null);
    expect(item.runtimePrefs).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G72 · 任务弹窗的「执行设置」区块
// ─────────────────────────────────────────────────────────────────────────────

describe('G72 —— 弹窗里有「执行设置」，且「始终授权」默认开', () => {
  it('⭐⭐ 渲染出「执行设置」标签 + 「始终授权」按钮', () => {
    renderModal();
    expect(screen.getByText('执行设置')).toBeTruthy();
    expect(screen.getByTestId('task-modal-always-approve')).toBeTruthy();
  });

  it('⭐⭐ 新建任务时「始终授权」默认 = **开**（无人值守必须能自己跑完）', () => {
    renderModal();
    const btn = screen.getByTestId('task-modal-always-approve');
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.textContent || '').toContain('到点自动执行');
  });

  it('⭐ 点一下可以关掉（用户保留否决权）', () => {
    renderModal();
    const btn = screen.getByTestId('task-modal-always-approve');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.textContent || '').toContain('无人值守会超时失败');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G73 · 提交时把执行参数随任务下发
// ─────────────────────────────────────────────────────────────────────────────

describe('G73 —— 提交时下发 runtimePrefs', () => {
  /** ⭐ plan 134 —— 选一个执行员工（新建定时任务必填）。 */
function selectAssignee() {
  fireEvent.change(screen.getByTestId('task-assignee-select'), { target: { value: 'emp-1' } });
}

function fillAndSubmit() {
    renderModal();
    selectAssignee();
    setContent('每天早上写一份科技简报');
    fireEvent.change(screen.getByPlaceholderText('给任务起个名字'), {
      target: { value: '每日科技简报' },
    });
    const form = document.querySelector('form')!;
    fireEvent.submit(form);
  }

  it('⭐⭐ 新建任务 ⇒ payload 里带 `runtimePrefs.alwaysApprove === true`', async () => {
    fillAndSubmit();
    await Promise.resolve();
    const payload = dispatchedPayload('createScheduledTask');
    expect(payload).toBeTruthy();
    expect(payload.runtimePrefs).toEqual({ alwaysApprove: true });
  });

  it('⭐⭐ 关掉「始终授权」⇒ payload 里是 `false`（语义无歧义，不省略）', async () => {
    renderModal();
    selectAssignee();
    fireEvent.click(screen.getByTestId('task-modal-always-approve'));
    setContent('每天早上写一份科技简报');
    const form = document.querySelector('form')!;
    fireEvent.submit(form);
    await Promise.resolve();
    const payload = dispatchedPayload('createScheduledTask');
    expect(payload.runtimePrefs).toEqual({ alwaysApprove: false });
  });

  it('⭐ 选了能力 ⇒ `capabilityIds` 随任务下发', async () => {
    renderModal();
    selectAssignee();
    fireEvent.click(screen.getByTestId('capability-dropdown-stub'));
    setContent('每天早上写一份科技简报');
    const form = document.querySelector('form')!;
    fireEvent.submit(form);
    await Promise.resolve();
    const payload = dispatchedPayload('createScheduledTask');
    expect(payload.runtimePrefs.capabilityIds).toEqual(['skill-demo']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G74 · 复用会话输入框的能力选择器（不新造第二份）
// ─────────────────────────────────────────────────────────────────────────────

describe('G74 —— 能力选择器复用会话输入框那一份', () => {
  it('⭐⭐ 弹窗 import 的是 `features/capabilities` 下的 `CapabilityDropdown`', () => {
    const src = sourceOf(CREATE_MODAL_PATH);
    expect(src).toMatch(/import \{ CapabilityDropdown \} from '.*capabilities\/components\/CapabilityDropdown'/);
    expect(src).toContain('<CapabilityDropdown');
  });

  it('⭐ 弹窗里的能力选择器用的是 `chat-input` 作用域（技能 + MCP，与输入框一致）', () => {
    renderModal();
    expect(screen.getByTestId('capability-dropdown-stub').getAttribute('data-scope')).toBe('chat-input');
  });

  it('⭐⭐ 全仓「能力下拉」组件只有**一个**实现（不许出现第二份）', () => {
    const src = sourceOf(CREATE_MODAL_PATH);
    // 弹窗里不得自造一个内联的能力列表
    expect(src).not.toMatch(/const\s+CAPABILIT\w*\s*=/);
    expect(src).not.toMatch(/const\s+SKILL_OPTIONS\s*=/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G75 · LLM 不许自我授权（但兜底默认自动授权）
// ─────────────────────────────────────────────────────────────────────────────

describe('G75 —— 工具层不暴露授权开关，但默认自动授权', () => {
  it('⭐⭐ `DEFAULT_TASK_RUNTIME_PREFS.alwaysApprove === true`（导入级断言，不 grep 字面量）', () => {
    expect(DEFAULT_TASK_RUNTIME_PREFS.alwaysApprove).toBe(true);
  });

  it('⭐⭐ LLM 工具参数 schema 里**没有** `alwaysApprove`（模型不许给自己授权）', () => {
    const src = sourceOf(SCHEDULING_TOOLS_PATH);
    const schemaStart = src.indexOf('const scheduleTaskParams');
    const schemaEnd = src.indexOf('const listTasksParams');
    expect(schemaStart).toBeGreaterThan(-1);
    expect(schemaEnd).toBeGreaterThan(schemaStart);
    const schema = src.slice(schemaStart, schemaEnd);
    expect(schema).not.toContain('alwaysApprove');
    expect(schema).not.toContain('capabilityIds');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G76 · 定时任务一任务一会话
// ─────────────────────────────────────────────────────────────────────────────

describe('G76 —— 定时任务一任务一会话', () => {
  it('⭐⭐ 会话缓存键带 `scheduledTaskId`（任务 A 的授权不漏给任务 B）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toMatch(/pi-task-\$\{[^}]*assigneeId[^}]*\}-\$\{[^}]*scheduledTaskId/);
  });

  it('⭐ 任务级会话 id = `task-<id>`（⇒ 侧写开独立会话，不污染交互会话）', () => {
    const src = sourceOf(TASK_QUEUE_PATH);
    expect(src).toContain('task-${ready.scheduledTaskId}');
    expect(src).toContain('sessionId: taskSessionId');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G77 · 执行参数按轮下发
// ─────────────────────────────────────────────────────────────────────────────

describe('G77 —— 执行参数按轮下发（不只在建会话时）', () => {
  it('⭐⭐ 本轮的值**覆盖**会话级的值', () => {
    const prefs = resolveTurnRuntimePrefs(
      { capabilityIds: ['s1'], thinkingLevel: 'low', allowBrowser: true, alwaysApprove: false },
      { capabilityIds: ['s2'], thinkingLevel: 'high', allowBrowser: false, alwaysApprove: true },
    );
    expect(prefs).toEqual({
      capabilityIds: ['s2'],
      thinkingLevel: 'high',
      allowBrowser: false,
      alwaysApprove: true,
    });
  });

  it('⭐⭐ 空的 `capabilityIds` 落回**会话级**的值（空 = 不限制，不是零工具）', () => {
    const prefs = resolveTurnRuntimePrefs(
      { capabilityIds: ['s1'], alwaysApprove: false },
      { capabilityIds: [], alwaysApprove: true },
    );
    expect(prefs.capabilityIds).toEqual(['s1']);
    expect(prefs.alwaysApprove).toBe(true);
  });

  it('⭐ 没有本轮参数 ⇒ 完全用会话级的值', () => {
    const session = { capabilityIds: ['s1'], thinkingLevel: 'low' as const, allowBrowser: true, alwaysApprove: true };
    expect(resolveTurnRuntimePrefs(session, undefined)).toEqual(session);
  });

  it('⭐⭐ 请求体里「显式关闭」必须落字段，「不限制」不落字段', () => {
    const fields = runtimePrefsBodyFields({
      capabilityIds: [],
      allowBrowser: false,
      alwaysApprove: true,
    });
    // 空能力数组 = 不限 ⇒ 不落字段（sidecar 侧空数组 = 不限制）
    expect('capabilityIds' in fields).toBe(false);
    // 显式 false 必须落字段（否则 sidecar 分不清「关掉」与「没提」）
    expect(fields.allowBrowser).toBe(false);
    expect(fields.alwaysApprove).toBe(true);
  });

  it('⭐⭐ `agent-server.ts` 真的用了这两个 helper（不是又自己算一遍）', () => {
    const src = sourceOf(AGENT_SERVER_PATH);
    expect(src).toContain('resolveTurnRuntimePrefs');
    expect(src).toContain('runtimePrefsBodyFields');
    expect(src).toMatch(/\.\.\.runtimePrefsBodyFields\(turnPrefs\)/);
    // 不许在主文件里再手写一份「本轮 ?? 会话级」的解析（= 两份实现并存）
    expect(src).not.toMatch(/turnPrefs\?\.alwaysApprove \?\? alwaysApprove/);
  });

  it('⭐ `PromptOptions` 仍从 `agent-server` 可导入（旧调用面不变）', () => {
    const src = sourceOf(AGENT_SERVER_PATH);
    expect(src).toContain("export type { PromptOptions } from './agent-server-turn-options'");
  });
});
