/**
 * plan085-dialog-layers.test.tsx —— v1.0.34 / plan 085 守卫
 *
 * ## 守的是什么（080 事故的机制级根因，084 §2.3）
 *
 * 审批 / 问答 / 计划条 / 目标条**共用** `zIndex = 9900` + 全屏遮罩；
 * 关闭确认是 antd Modal（默认 1000）⇒ 被压在遮罩**下面** ⇒ 用户
 * 「看不见、点不着、只能强杀」。而关闭路径**没有任何兜底**
 * （Rust 无条件 `prevent_close()`）⇒ 前端一挂，窗口永远关不掉。
 *
 * ## 四条目标（plan 085 §1）
 *
 *   G-1 一个段位表（所有弹窗从它取 z-index）
 *   G-2 关闭确认有 10s 兜底（前端 + Rust 两侧，**同值**）
 *   G-3 审批自毁时长**由 sidecar 下发**（不再写死 135s ⇒ 无僵尸弹窗）
 *   G-4 审批是**队列**（后到不顶掉先到 + 队列可见 + 超限不静默）
 *
 * ⚠️ 静态断言一律**先剥注释**（本仓在同坑栽过三次）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';

import { DIALOG_LAYERS } from '../../components/common/dialog-layers';
import { CLOSE_CONFIRM_FALLBACK_MS } from '../../lifecycle/close-fallback';
import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { CloseConfirmationDialog } from '../../lifecycle/CloseConfirmationDialog';
import { ApprovalDialog } from '../../components/SecurityDialog/ApprovalDialog';
import approvalReducer, {
  APPROVAL_QUEUE_MAX,
  resetDialog,
  showDialog,
} from '../../store/slices/approvalSlice';
import { closeConfirmationSlice } from '../../store/slices/closeConfirmation.slice';
import { store } from '../../store';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_SRC = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(WEB_SRC, '..', '..', '..');

function readSrc(rel: string): string {
  return readFileSync(join(WEB_SRC, rel), 'utf-8');
}

/* ─────────────────────────── G-1 · 段位表 ─────────────────────────── */

describe('G-1 —— 一个段位表，所有弹窗从它取 z-index', () => {
  it('段位次序：通知条 < 审批 < 问答 < 就地表单 < 系统确认', () => {
    expect(DIALOG_LAYERS.notice).toBeLessThan(DIALOG_LAYERS.approval);
    expect(DIALOG_LAYERS.approval).toBeLessThan(DIALOG_LAYERS.question);
    expect(DIALOG_LAYERS.question).toBeLessThan(DIALOG_LAYERS.inline);
    expect(DIALOG_LAYERS.inline).toBeLessThan(DIALOG_LAYERS.system);
    // 关闭确认必须能盖住决策点（084 §2.3 的反面：旧实现它在最底层）。
    expect(DIALOG_LAYERS.system).toBeGreaterThan(DIALOG_LAYERS.question);
  });

  it('InputAnchorPopover 的默认值来自段位表（不再有裸 9900）', () => {
    const src = stripSourceComments(readSrc('components/common/InputAnchorPopover.tsx'));
    expect(src).toContain('DIALOG_LAYERS[layer]');
    expect(src).not.toContain('9900');
  });

  it('四个决策点 / 就地表单消费者各自声明了段位', () => {
    expect(stripSourceComments(readSrc('components/SecurityDialog/ApprovalDialog.tsx'))).toContain(
      'layer="approval"',
    );
    expect(stripSourceComments(readSrc('stage/components/AskUserQuestionModal.tsx'))).toContain(
      'layer="question"',
    );
    expect(stripSourceComments(readSrc('components/chat/PlanStrip.tsx'))).toContain('layer="inline"');
    expect(stripSourceComments(readSrc('components/chat/GoalPill.tsx'))).toContain('layer="inline"');
  });

  it('关闭确认（antd Modal）显式取 system 段位（旧实现默认 1000 ⇒ 被盖住）', () => {
    const src = stripSourceComments(readSrc('lifecycle/CloseConfirmationDialog.tsx'));
    expect(src).toContain('zIndex={DIALOG_LAYERS.system}');
    // 建员工确认同属「系统级确认」
    expect(stripSourceComments(readSrc('services/bus/createEmployeeBridge.tsx'))).toContain(
      'zIndex: DIALOG_LAYERS.system',
    );
  });

  it('崩溃通知条从段位表取数，且不再有裸 z-[9500] 类', () => {
    const notice = stripSourceComments(readSrc('services/telemetry/crashNotice.ts'));
    expect(notice).toContain('DIALOG_LAYERS.notice');
    const host = stripSourceComments(readSrc('components/common/CrashNoticeHost.tsx'));
    expect(host).not.toContain('z-[9500]');
    expect(host).toContain('zIndex: CRASH_NOTICE_ZINDEX');
  });

  it('⚠️ 自证：剥注释真的生效（注释里提到过 9900/1000）', () => {
    // dialog-layers 的文档注释里就有 9900 / 1000 ⇒ 若剥注释坏了，
    // 上面「不许出现 9900」的断言会命中注释而不是代码。
    const raw = readFileSync(join(WEB_SRC, 'components/common/dialog-layers.ts'), 'utf-8');
    expect(raw).toContain('9900');
  });
});

/* ───────────────── G-2 · 关闭确认兜底（两端同值） ───────────────── */

describe('G-2 —— 关闭确认有 10s 兜底（前端 + Rust）', () => {
  it('前端兜底时长 == Rust 兜底时长（手抄的东西必须机器比对）', () => {
    const rust = readFileSync(
      join(REPO_ROOT, 'apps/desktop/src-tauri/src/lifecycle.rs'),
      'utf-8',
    );
    const m = rust.match(/CLOSE_FALLBACK_TIMEOUT_MS:\s*u64\s*=\s*([\d_]+)/);
    expect(m, 'Rust 侧找不到 CLOSE_FALLBACK_TIMEOUT_MS').toBeTruthy();
    const rustMs = Number(m![1].replace(/_/g, ''));
    expect(CLOSE_CONFIRM_FALLBACK_MS).toBe(rustMs);
    expect(CLOSE_CONFIRM_FALLBACK_MS).toBe(10_000);
  });

  it('Rust 侧在 close 请求时**武装**兜底（旧实现无任何兜底）', () => {
    const lib = readFileSync(join(REPO_ROOT, 'apps/desktop/src-tauri/src/lib.rs'), 'utf-8');
    expect(lib).toContain('lifecycle::arm_close_fallback(');
    const lifecycle = readFileSync(
      join(REPO_ROOT, 'apps/desktop/src-tauri/src/lifecycle.rs'),
      'utf-8',
    );
    expect(lifecycle).toContain('pub fn arm_close_fallback(');
    // 回答（含取消）必须让兜底作废
    expect(lifecycle).toContain('mark_close_answered()');
  });

  it('前端弹窗自身也起兜底定时器', () => {
    const src = stripSourceComments(readSrc('lifecycle/CloseConfirmationDialog.tsx'));
    expect(src).toContain('setTimeout(');
    expect(src).toContain("'allow-background'");
  });
});

/* ───────────── G-3 · 自毁时长由 sidecar 下发 ───────────── */

describe('G-3 —— 审批自毁时长来自 sidecar（不再写死 135s）', () => {
  it('sidecar 在 approval_required payload 里带 timeoutMs', () => {
    const src = stripSourceComments(
      readFileSync(join(REPO_ROOT, 'packages/clawdao/src/server/extensions/approval-gate.ts'), 'utf-8'),
    );
    expect(src).toContain('timeoutMs: approvalTimeoutMs()');
  });

  it('前端把 timeoutMs 透传给 approvalService（每条审批分支都要）', () => {
    const src = stripSourceComments(readSrc('services/security/tool-approval-handler.ts'));
    const hits = src.match(/\{ timeoutMs: payload\.timeoutMs \}/g) ?? [];
    // ⭐ v1.0.39 / plan 172 W2-1 —— 审批分支从 2 条变 **3 条**：
    //   decideBash + decideFileWrite + **decideMcpTool**（可写 MCP 工具也进闸门）。
    //   ⚠️ 判据仍是「每条分支都透传」—— 少一条就红（僵尸弹窗的根因没变）。
    expect(hits).toHaveLength(3); // decideBash + decideFileWrite + decideMcpTool
    expect(src).toContain('timeoutMs?: number');
  });

  it('全仓不再有 135s 的自毁常量（僵尸窗口的根因）', () => {
    for (const rel of [
      'services/security/approval-service.ts',
      'services/security/tool-approval-handler.ts',
      'components/SecurityDialog/ApprovalDialog.tsx',
    ]) {
      const src = stripSourceComments(readSrc(rel));
      expect(src, `${rel} 仍写死 135s`).not.toContain('135_000');
      expect(src).not.toContain('135000');
    }
  });

  it('安装通道也由 sidecar 下发（install-app-request 带 timeoutMs）', () => {
    const sidecar = stripSourceComments(
      readFileSync(join(REPO_ROOT, 'packages/clawdao/src/server/extensions/install-app.ts'), 'utf-8'),
    );
    expect(sidecar).toContain('timeoutMs: INSTALL_TIMEOUT_MS');
    const bridge = stripSourceComments(readSrc('services/bus/installAppBridge.ts'));
    expect(bridge).toContain('timeoutMs: evt.timeoutMs');
  });
});

/* ─────────────── G-4 · 审批队列（不是单槽） ─────────────── */

function makeReq(cmd: string) {
  return {
    type: 'command' as const,
    command: cmd,
    severity: 'sensitive' as const,
    justification: 'test',
    matchedRules: [],
  };
}

describe('G-4 —— 审批改队列 + 队列可见 + 超限不静默', () => {
  const reducer = approvalReducer;
  const empty = reducer(undefined, { type: 'init' });

  it('两个审批都在；removeDialog 只移除一个', () => {
    let state = reducer(empty, showDialog({ id: 'a', request: makeReq('a') as never }));
    state = reducer(state, showDialog({ id: 'b', request: makeReq('b') as never }));
    expect(state.queue.map((q) => q.id)).toEqual(['a', 'b']);

    state = reducer(state, { type: 'approval/removeDialog', payload: { id: 'a' } });
    expect(state.queue.map((q) => q.id)).toEqual(['b']);
  });

  it('上限 3：第 4 个进不来（正常路径由 service 先判并立即结算）', () => {
    let state = empty;
    for (const id of ['a', 'b', 'c', 'd']) {
      state = reducer(state, showDialog({ id, request: makeReq(id) as never }));
    }
    expect(state.queue).toHaveLength(APPROVAL_QUEUE_MAX);
    expect(state.queue.map((q) => q.id)).toEqual(['a', 'b', 'c']);
  });

  beforeEach(() => {
    store.dispatch(resetDialog());
  });

  it('⭐ 面板显示「还有 N 个待审批」', () => {
    store.dispatch(showDialog({ id: 'ap-1', request: makeReq('echo 1') as never }));
    store.dispatch(showDialog({ id: 'ap-2', request: makeReq('echo 2') as never }));
    render(
      <Provider store={store}>
        <ApprovalDialog />
      </Provider>,
    );
    expect(screen.getByTestId('approval-queue-badge').textContent).toContain('还有 1 个待审批');
  });
});

/* ─────── G-2 行为级：10s 到点真的按「后台继续」回答 ─────── */

const answerCloseRequest = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../lifecycle/window-close', () => ({
  answerCloseRequest: (...args: unknown[]) => answerCloseRequest(...args),
}));

describe('G-2（行为级）—— 关闭确认 10s 兜底', () => {
  beforeEach(() => {
    answerCloseRequest.mockClear();
    // ⭐ 用**真 store** + 真 reducer 打开弹窗（不 mock useAppSelector）：
    //   守卫要量的就是生产路径。
    store.dispatch(closeConfirmationSlice.actions.request({ activeCount: 1 }));
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    store.dispatch(closeConfirmationSlice.actions.dismiss());
    vi.useRealTimers();
  });

  it('⭐⭐ 不点任何按钮，10s 后自动按「后台继续并退出」', async () => {
    render(
      <Provider store={store}>
        <CloseConfirmationDialog />
      </Provider>,
    );
    expect(screen.getByText('有 1 个会话正在运行')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOSE_CONFIRM_FALLBACK_MS - 1_000);
    });
    expect(answerCloseRequest).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(answerCloseRequest).toHaveBeenCalledTimes(1);
    expect(answerCloseRequest.mock.calls[0][0]).toBe('allow-background');
  });

  it('⭐ 用户先点了「取消」⇒ 到点不再自动退出（兜底必须被作废）', async () => {
    render(
      <Provider store={store}>
        <CloseConfirmationDialog />
      </Provider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByText(/取\s*消/));
    });
    expect(answerCloseRequest).toHaveBeenCalledWith('cancel');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOSE_CONFIRM_FALLBACK_MS + 5_000);
    });
    expect(answerCloseRequest).toHaveBeenCalledTimes(1);
  });
});
