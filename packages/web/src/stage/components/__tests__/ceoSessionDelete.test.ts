/**
 * ceoSessionDelete.test.ts — v1.0.34「删除会话失败必须**看得见**」守卫。
 *
 * ── 用户实测的 bug ──────────────────────────────────────────────────────
 *   「老板页右栏『会话』的垃圾桶点了没反应」。
 *   后端 DELETE 正常，正常路径也正常（Playwright 实测发请求/200/行消失）
 *   ⇒ 病根在**失败路径完全静默**：旧实现失败只 `alert(...)`，而桌面端
 *   Tauri macOS WKWebView（wry 0.55）**没有实现 `runJavaScriptAlertPanel`**
 *   ⇒ alert 是 no-op；并且 DELETE 没有超时 ⇒ 请求挂住时连失败都没有。
 *
 * ── 这个文件守什么 ──────────────────────────────────────────────────────
 *   G1 成功：key 映射 + **10s 超时**透传 + dispatch 删行。
 *   G2 成功的置顶分支：从持久化列表里摘掉（不残留）。
 *   G3 ⭐ 失败：`showToast(…, 'error')` + `console.error`，**不再** alert。
 *   G4 ⭐⭐ 行为级反 alert：失败时 `window.alert` 一次都不许被调用。
 *   G5 接线守卫（源码，先剥注释再匹配）：right-panel 的 onDelete
 *      **委托**给本模块 + 立刻置 `deletingSessionId` + 不含 `alert(`。
 *      ⇒ 这是「把失败处理改回 alert」这个变异的**唯一**可行拦法
 *        （right-panel 1200+ 行、依赖十来个 slice，渲染测试成本过高）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import {
  DELETE_CEO_SESSION_TIMEOUT_MS,
  deleteCeoSessionWithFeedback,
} from '../ceoSessionDelete';

function makeDeps() {
  return {
    deleteSessionOnDisk: vi.fn(async () => ({ success: true })),
    toCeoSessionKey: vi.fn((id: string) => `clawdao:ceo:${id}`),
    dispatchDelete: vi.fn(),
    persistPinnedIds: vi.fn(),
    showToast: vi.fn(),
    logError: vi.fn(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('deleteCeoSessionWithFeedback — 删除 CEO 会话的唯一流程', () => {
  it('G1 成功：先落盘（10s 超时）再删内存行', async () => {
    const deps = makeDeps();
    const ok = await deleteCeoSessionWithFeedback(
      { sessionId: 'ceo-1', isPinned: false, pinnedIds: [] },
      deps,
    );

    expect(ok).toBe(true);
    // key 来自唯一来源，不是自己拼的字符串
    expect(deps.deleteSessionOnDisk).toHaveBeenCalledWith('clawdao:ceo:ceo-1', {
      timeoutMs: 10_000,
    });
    expect(DELETE_CEO_SESSION_TIMEOUT_MS).toBe(10_000);
    expect(deps.dispatchDelete).toHaveBeenCalledWith('ceo-1');
    expect(deps.persistPinnedIds).not.toHaveBeenCalled();
    expect(deps.showToast).not.toHaveBeenCalled();
    expect(deps.logError).not.toHaveBeenCalled();
  });

  it('G2 成功且原本置顶：从持久化置顶列表里摘掉', async () => {
    const deps = makeDeps();
    const ok = await deleteCeoSessionWithFeedback(
      { sessionId: 'ceo-2', isPinned: true, pinnedIds: ['ceo-1', 'ceo-2', 'ceo-3'] },
      deps,
    );
    expect(ok).toBe(true);
    expect(deps.persistPinnedIds).toHaveBeenCalledWith(['ceo-1', 'ceo-3']);
  });

  it('G3 ⭐ 失败：showToast(error) + console.error，且不再 alert', async () => {
    const deps = makeDeps();
    deps.deleteSessionOnDisk.mockRejectedValueOnce(new Error('boom'));

    const ok = await deleteCeoSessionWithFeedback(
      { sessionId: 'ceo-1', isPinned: false, pinnedIds: [] },
      deps,
    );

    expect(ok).toBe(false);
    expect(deps.showToast).toHaveBeenCalledTimes(1);
    expect(deps.showToast).toHaveBeenCalledWith('删除会话失败：boom', 'error');
    expect(deps.logError).toHaveBeenCalledTimes(1);
    // 磁盘优先：失败时**不能**删内存行（否则刷新后会被磁盘「复活」）
    expect(deps.dispatchDelete).not.toHaveBeenCalled();
    expect(deps.persistPinnedIds).not.toHaveBeenCalled();
  });

  it('G4 ⭐⭐ 失败路径不许用 window.alert（WKWebView 里是静默 no-op）', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const deps = makeDeps();
    deps.deleteSessionOnDisk.mockRejectedValueOnce(new Error('sidecar 挂了'));

    await deleteCeoSessionWithFeedback(
      { sessionId: 'ceo-1', isPinned: false, pinnedIds: [] },
      deps,
    );

    expect(alertSpy).not.toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenCalledWith('删除会话失败：sidecar 挂了', 'error');
  });
});

// ── G5 接线守卫（源码级）─────────────────────────────────────────────────
//
// ⚠️ right-panel.tsx 无法在本文件里渲染（依赖十来个 slice + 全局单例），
//   所以「失败处理有没有被改回 alert」只能用**读源码**的方式钉死。
// ⭐⭐ 必须先 `stripSourceComments` 再匹配 —— 本仓已三次踩过
//   「注释里的示例被当成代码」的坑（Δ155 / Δ164 / fix-39 M5），
//   不剥注释的守卫会**恒绿**，变异直接漏过。

const RIGHT_PANEL = resolve(__dirname, '../right-panel.tsx');

/** 从 `onDelete={() => {` 起做花括号配对，取出这整个回调块。 */
function extractOnDeleteBlock(src: string): string {
  const marker = 'onDelete={() => {';
  const start = src.indexOf(marker);
  expect(start, 'right-panel.tsx 里找不到 onDelete 回调').toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start + marker.length - 1; i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('onDelete 回调块没有闭合');
}

describe('right-panel 删除流程接线守卫（v1.0.34）', () => {
  const raw = readFileSync(RIGHT_PANEL, 'utf8');
  const src = stripSourceComments(raw);
  const onDeleteBlock = extractOnDeleteBlock(src);

  it('G5a onDelete 委托给 deleteCeoSessionWithFeedback（流程只有一份实现）', () => {
    expect(onDeleteBlock).toContain('deleteCeoSessionWithFeedback(');
    // 内联实现必须消失：right-panel 不再直接 await DELETE 请求。
    expect(src).not.toContain('await deleteSessionOnDisk(');
    expect(onDeleteBlock).not.toContain('await deleteSessionOnDisk(');
  });

  it('G5b 点下去立刻置删除中态（行内反馈 + 防重复点击）', () => {
    expect(onDeleteBlock).toContain('setDeletingSessionId(s.id)');
    expect(onDeleteBlock).toContain('if (deletingSessionId === s.id) return');
  });

  it('G5c ⭐⭐ 失败出口是 showAppToast，不是 alert（改回 alert 必转红）', () => {
    expect(src).toMatch(/import\s*\{\s*showAppToast\s*\}\s*from\s*'\.\.\/\.\.\/services\/toast'/);
    expect(onDeleteBlock).toContain('showToast: showAppToast');
    expect(onDeleteBlock).not.toMatch(/\balert\s*\(/);
    // 旧实现的特征字符串（留着会被这条抓住）
    expect(src).not.toContain('删除会话失败: ');
  });

  it('G5d 行组件真的拿到了 isDeleting', () => {
    expect(src).toContain('isDeleting={isDeleting}');
    expect(src).toContain('deletingSessionId === s.id');
  });
});
