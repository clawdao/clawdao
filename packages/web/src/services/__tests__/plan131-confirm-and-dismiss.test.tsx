/**
 * services/__tests__/plan131-confirm-and-dismiss.test.tsx —— v1.0.35 / plan 131
 *
 * 守两件事（都是用户 2026-11-18 直接点名的）：
 *
 *   G4 **确认弹窗永不抛**：原生 `plugin-dialog` 的 ACL 拒绝不得变成未捕获拒绝
 *      （现场：`Command plugin:dialog|confirm not allowed by ACL` ⇒ E3 崩溃）。
 *      ⇒ `safeConfirm` 必须降级到**应用内**确认弹窗。
 *
 *   G5 **弹窗关闭策略**：决策类弹窗（安全审批 / ask_user_question）
 *      「点空白就消失」是误操作高发路径 ⇒ 必须**显式操作**才能关。
 *
 *   G6 **单一机制**：全仓不再有裸 `window.confirm`（桌面端不弹面板 ⇒ 点了没反应）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { InputAnchorPopover } from '../../components/common/InputAnchorPopover';

// ── 原生对话框：可控地成功 / 失败 ───────────────────────────────────────
const nativeConfirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: (...args: unknown[]) => nativeConfirm(...(args as [])),
}));

// ── 形态：桌面端（Tauri）───────────────────────────────────────────────
vi.mock('../../tauri', () => ({
  isTauriMode: () => true,
}));

import {
  _resetConfirmServiceForTests,
  getActiveConfirm,
  requestConfirm,
  safeConfirm,
  subscribeConfirm,
} from '../confirmService';

beforeEach(() => {
  nativeConfirm.mockReset();
  nativeConfirm.mockResolvedValue(true);
  _resetConfirmServiceForTests();
});

afterEach(() => {
  cleanup();
  _resetConfirmServiceForTests();
});

/* ─────────────────── G4 —— 确认弹窗永不抛 ─────────────────── */

describe('G4 —— 原生确认框不可用时**降级**，绝不产生未捕获拒绝', () => {
  it('⭐⭐ 原生 confirm 抛 ACL 错误 ⇒ safeConfirm **不 reject**，而是弹应用内确认框', async () => {
    nativeConfirm.mockRejectedValue(new Error('Command plugin:dialog|confirm not allowed by ACL'));

    let settled: boolean | undefined;
    const promise = safeConfirm('确定删除任务？').then((ok) => {
      settled = ok;
      return ok;
    });
    // ⭐ 不能因为原生失败就 reject（那正是现场的未捕获拒绝）。
    await vi.waitFor(() => {
      expect(getActiveConfirm()?.message).toBe('确定删除任务？');
    });
    expect(settled).toBeUndefined();

    // 应用内弹窗被点「确认」⇒ resolve(true)。
    const { resolveConfirm } = await import('../confirmService');
    resolveConfirm(getActiveConfirm()!.id, true);
    await expect(promise).resolves.toBe(true);
  });

  it('⭐ 应用内确认框可以结算「取消」', async () => {
    const promise = requestConfirm('确定删除任务？');
    const { resolveConfirm } = await import('../confirmService');
    resolveConfirm(getActiveConfirm()!.id, false);
    await expect(promise).resolves.toBe(false);
  });

  it('⭐ 原生可用时直接用原生（不弹应用内弹窗）', async () => {
    const result = await safeConfirm('确定删除任务？');
    expect(result).toBe(true);
    expect(nativeConfirm).toHaveBeenCalledTimes(1);
    expect(getActiveConfirm()).toBeNull();
  });

  it('⭐ 订阅者能拿到队首（渲染宿主靠它渲染）', () => {
    const seen: Array<string | null> = [];
    const unsubscribe = subscribeConfirm((req) => seen.push(req?.message ?? null));
    void requestConfirm('A');
    void requestConfirm('B');
    expect(seen[seen.length - 1]).toBe('A');
    unsubscribe();
  });
});

/* ─────────────────── G5 —— 弹窗关闭策略 ─────────────────── */

describe('G5 —— 决策类弹窗：没有明确操作不能消失', () => {
  it('⭐⭐ explicit 策略：点空白（遮罩）**不关**', () => {
    const onDismiss = vi.fn();
    render(
      <InputAnchorPopover open onDismiss={onDismiss} ariaLabel="安全审批" dismissPolicy="explicit">
        <div>内容</div>
      </InputAnchorPopover>,
    );
    const veil = document.querySelector('.pop-veil') as HTMLElement;
    expect(veil, '找不到遮罩').toBeTruthy();
    fireEvent.click(veil);
    expect(onDismiss, '点空白不该关闭决策类弹窗').not.toHaveBeenCalled();
  });

  it('⭐⭐ explicit 策略：Esc **不关**（安全审批里 Esc 的语义是「拒绝」⇒ 误按 = 误拒）', () => {
    const onDismiss = vi.fn();
    render(
      <InputAnchorPopover open onDismiss={onDismiss} ariaLabel="安全审批" dismissPolicy="explicit">
        <div>内容</div>
      </InputAnchorPopover>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDismiss, 'Esc 不该关闭决策类弹窗').not.toHaveBeenCalled();
  });

  it('⭐⭐ explicit 策略：右上角**显式关闭按钮**才关', () => {
    const onDismiss = vi.fn();
    render(
      <InputAnchorPopover
        open
        onDismiss={onDismiss}
        ariaLabel="安全审批"
        dismissPolicy="explicit"
        showCloseButton
      >
        <div>内容</div>
      </InputAnchorPopover>,
    );
    fireEvent.click(screen.getByTestId('popover-close-button'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('⭐ 默认策略（信息类浮层）保留老行为：点空白 / Esc 都关', () => {
    const onDismiss = vi.fn();
    render(
      <InputAnchorPopover open onDismiss={onDismiss} ariaLabel="计划条">
        <div>内容</div>
      </InputAnchorPopover>,
    );
    const veil = document.querySelector('.pop-veil') as HTMLElement;
    fireEvent.click(veil);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('⭐ 两个决策类弹窗都声明了 explicit 策略 + 显式关闭按钮', () => {
    const readSrc = (rel: string) =>
      stripSourceComments(readFileSync(resolve(__dirname, '..', '..', rel), 'utf-8'));
    for (const rel of [
      'components/SecurityDialog/ApprovalDialog.tsx',
      'stage/components/AskUserQuestionModal.tsx',
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} 没声明 dismissPolicy="explicit"`).toContain('dismissPolicy="explicit"');
      expect(src, `${rel} 没有显式关闭按钮`).toContain('showCloseButton');
    }
  });
});

/* ─────────────────── G6 —— 单一机制 ─────────────────── */

describe('G6 —— 全仓不再有裸 `window.confirm`（桌面端不弹面板）', () => {
  it('⭐ 生产源码里 window.confirm 只允许出现在 confirmService 内部', () => {
    const webSrc = resolve(__dirname, '..', '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry === '__tests__' || entry === 'node_modules') continue;
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry)) continue;
        if (/\.test\.(ts|tsx)$/.test(entry) || /\.spec\.(ts|tsx)$/.test(entry)) continue;
        if (full.endsWith(join('services', 'confirmService.ts'))) continue;
        const src = stripSourceComments(readFileSync(full, 'utf-8'));
        if (src.includes('window.confirm(')) offenders.push(full);
      }
    };
    walk(webSrc);
    expect(offenders, '这些地方还在用 window.confirm ⇒ 桌面端点了没反应').toEqual([]);
  });

  it('⭐ 任务中心的删除 / 触发走 safeConfirm', () => {
    const readSrc = (rel: string) =>
      stripSourceComments(readFileSync(resolve(__dirname, '..', '..', rel), 'utf-8'));
    const panel = readSrc('features/task-center/TaskCenterPanel.tsx');
    expect(panel).toContain('safeConfirm');
    expect(panel).not.toContain('window.confirm');
    const org = readSrc('features/task-center/OrgTaskPanel.tsx');
    expect(org).toContain('safeConfirm');
  });
});
