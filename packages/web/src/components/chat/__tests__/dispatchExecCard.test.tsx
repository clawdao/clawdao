/**
 * components/chat/__tests__/dispatchExecCard.test.tsx — v1.0.34 / plan 089
 *
 * 守卫「被派工的会话 / 派工卡片也有详细的执行步骤，且**能收起来**」。
 *
 * ── 用户原话（2026-11-04 截图批注）───────────────────────────────
 *   「如图1，被派工的会话，没有图2那样的执行步骤，期望加上，毕竟都是会话，
 *     本质功能没有太大区别」
 *   「1. 这里也应该有详细的「执行步骤」才对啊
 *      2. 还要有可以关闭的地方」
 *
 * ── 这四条守卫分别钉住 ─────────────────────────────────────────────
 *   G3a 卡片仍然显示「员工名 + 派工执行中 + 任务首行」（**不能为了加步骤把旧信息弄丢**）
 *   G3b 有步骤 ⇒ 渲染**执行摘要**（与老板页同一个组件 ⇒ 视觉逐字一致）
 *   G3c 没步骤 ⇒ **不渲染**空摘要（不许出现一个空的「0 步」壳）
 *   G3d 摘要**默认收成一行、点开能展开、再点能收起**（「可以关闭的地方」）
 *
 * ⭐ 这些守卫是**量具**：每条都必须在「修复前的代码」上变红
 *   （修复前 = 卡片里根本没有 `<ExecSummary>` ⇒ G3b/G3d 恒红）。
 *   变异验证记录见 plan 089 §7。
 */
import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DispatchExecCard } from '../DispatchExecCard';
import type { ExecStep } from '../../../services/chat/types';
import type { DispatchItem } from '../../../store/slices/dispatch.slice';

beforeEach(() => {
  (globalThis as any).IntersectionObserver = class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    root = null; rootMargin = ''; thresholds = [];
  };
});

// ── 夹具 ──────────────────────────────────────────────────────────────

const DISPATCH: DispatchItem = {
  dispatchId: 'd-089-1',
  sessionKey: 'clawdao:ceo:ceo-1793762543628-1',
  employeeId: '20d4bf00-73b7-43a5-b461-641ee87cb019',
  employeeName: 'Jason',
  employeeSessionKey: 'clawdao:employee:20d4bf00-…:36c6a1d1-…',
  taskTitle: '平台运维与前端改造，共三件事',
  startedAt: '2026-11-04T03:42:45.158Z',
  status: 'running',
} as DispatchItem;

/** 真实形状（截自真机任务会话 JSONL）：toolCall 块 + toolResult 配对。 */
function makeStep(patch: Partial<ExecStep> = {}): ExecStep {
  return {
    id: 'call-1',
    callId: 'call-1',
    kind: 'bash',
    command: 'bash',
    argsPreview: '{"command":"ls -la"}',
    messageId: 'a1',
    status: 'completed',
    startedAt: '2026-11-04T03:45:00.000Z',
    finishedAt: '2026-11-04T03:45:02.000Z',
    durationMs: 2000,
    output: 'total 12\ndrwxr-xr-x  3 root  wheel  96 Nov  4 11:45 .',
    ...patch,
  };
}

// ── G3a / G3b / G3c ───────────────────────────────────────────────────

describe('G3 派工卡片 ⇒ 有详细的执行步骤', () => {
  it('G3a 旧信息不丢：员工名 + 「派工执行中」+ 任务首行都在', () => {
    render(<DispatchExecCard dispatch={DISPATCH} steps={[]} />);
    expect(screen.getByTestId('dispatch-exec-card')).toBeTruthy();
    expect(screen.getByText('Jason')).toBeTruthy();
    expect(screen.getByText('派工执行中')).toBeTruthy();
    expect(screen.getByText('平台运维与前端改造，共三件事')).toBeTruthy();
  });

  it('G3b 有步骤 ⇒ 渲染执行摘要（人话 chips + 步数）', () => {
    render(
      <DispatchExecCard
        dispatch={DISPATCH}
        steps={[
          makeStep(),
          makeStep({ id: 'call-2', callId: 'call-2', kind: 'plan', command: 'update_plan', status: 'running' }),
        ]}
      />,
    );
    expect(screen.getByTestId('exec-summary')).toBeTruthy();
    // 人话层：命令 / 计划 ⇒ 出现在摘要 chips 上（不是原始 JSON）
    expect(screen.getByTestId('exec-summary-chip-bash')).toBeTruthy();
    expect(screen.getByTestId('exec-summary-chip-plan')).toBeTruthy();
    expect(screen.getByText(/2 步/)).toBeTruthy();
  });

  it('G3c 没步骤 ⇒ 不渲染空摘要壳', () => {
    render(<DispatchExecCard dispatch={DISPATCH} steps={[]} />);
    expect(screen.queryByTestId('exec-summary')).toBeNull();
  });
});

// ── G3d ───────────────────────────────────────────────────────────────

describe('G3d 「还要有可以关闭的地方」', () => {
  it('默认收成一行（时间线不可见）⇒ 点开展开 ⇒ 再点收起', () => {
    render(<DispatchExecCard dispatch={DISPATCH} steps={[makeStep()]} />);

    // 默认：只有一行摘要，时间线**不展开**
    expect(screen.getByTestId('exec-summary')).toBeTruthy();
    expect(screen.queryByTestId('exec-summary-row-call-1')).toBeNull();

    // 点开 ⇒ 时间线出现
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    expect(screen.getByTestId('exec-summary-row-call-1')).toBeTruthy();

    // 再点 ⇒ 收起（「可以关闭」）
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    expect(screen.queryByTestId('exec-summary-row-call-1')).toBeNull();
  });
});

// ── G4 接线守卫：卡片只有一处实现 ─────────────────────────────────────

describe('G4 派工卡片只有一处实现（SessionPanel 不许内联第二份）', () => {
  it('SessionPanel 用的是 <DispatchExecCard />，且不再内联「派工执行中」', () => {
    const panelSrc = readFileSync(
      resolve(__dirname, '..', '..', 'SessionPanel', 'index.tsx'),
      'utf-8',
    );
    expect(panelSrc).toContain('<DispatchExecCard');
    // ⚠️ 剥注释后再判（「派工执行中」在注释里出现是允许的）。
    const code = panelSrc
      .split('\n')
      .map((line) => {
        const t = line.trimStart();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
        const m = line.match(/^(.*?)\s+\/\/.*$/);
        return m ? m[1] : line;
      })
      .join('\n');
    expect(code).not.toContain('派工执行中');
  });

  it('派工卡片的步骤来自 chatSession 里**任务会话**的 meta.execSteps（唯一落点）', () => {
    const sliceSrc = readFileSync(
      resolve(__dirname, '..', '..', '..', 'store', 'slices', 'dispatch.slice.ts'),
      'utf-8',
    );
    expect(sliceSrc).toContain('selectDispatchExecSteps');
    expect(sliceSrc).toContain('employeeSessionKey');
    expect(sliceSrc).toContain('meta?.execSteps');
  });
});
