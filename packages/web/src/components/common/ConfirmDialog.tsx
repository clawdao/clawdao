/**
 * ConfirmDialog —— **应用内**确认弹窗（v1.0.35 / plan 131 W4）
 *
 * ⭐ 它是 `safeConfirm` 的**兜底**：原生面板不可用（桌面端 ACL 拒绝 /
 *   插件缺失）时，用户仍然能确认或取消 —— 而不是「点了没反应」。
 *
 * ── 交互纪律（用户 2026-11-18）──────────────────────────────────────────
 *   「**没有明确操作不能消失**」⇒
 *   · 点遮罩（空白处）**不**关闭；
 *   · Esc **不**关闭；
 *   · 只有「确认」/「取消」两个按钮能结束它。
 *
 *   ⚠️ 这与 `InputAnchorPopover` 的旧行为（点遮罩 / Esc = 拒绝）相反 ——
 *   对**破坏性**操作来说，「误点空白 = 执行删除」比「多点一次取消」危险得多。
 *
 * @module components/common/ConfirmDialog
 */
import React, { useEffect, useState } from 'react';

import {
  getActiveConfirm,
  resolveConfirm,
  subscribeConfirm,
  type ConfirmRequest,
} from '../../services/confirmService';
import { DIALOG_LAYERS } from './dialog-layers';

const KIND_STYLE: Record<string, string> = {
  info: 'text-claude-blue',
  warning: 'text-claude-warning',
  danger: 'text-claude-error',
};

export default function ConfirmDialog() {
  const [request, setRequest] = useState<ConfirmRequest | null>(getActiveConfirm);

  useEffect(() => subscribeConfirm(setRequest), []);

  if (!request) return null;

  const kind = request.options.kind ?? 'info';
  const confirmLabel = request.options.confirmLabel ?? '确认';
  const cancelLabel = request.options.cancelLabel ?? '取消';
  const decide = (ok: boolean) => resolveConfirm(request.id, ok);

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/40 p-4"
      style={{ zIndex: DIALOG_LAYERS.system }}
      role="dialog"
      aria-modal="true"
      aria-label={request.options.title ?? '请确认'}
      data-testid="confirm-dialog"
    >
      {/*
        ⚠️ 遮罩**只挡点击**（不吃事件也不关闭）——
        「没有明确操作不能消失」：误点空白不该等同于「确认」或「取消」。
      */}
      <div className="absolute inset-0" aria-hidden="true" />
      <div className="relative w-full max-w-sm overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal">
        <div className="flex items-start gap-3 px-5 py-4">
          <span className={`mt-0.5 text-lg ${KIND_STYLE[kind] ?? KIND_STYLE.info}`}>●</span>
          <div className="min-w-0 flex-1">
            {request.options.title && (
              <h3 className="text-sm font-semibold text-claude-text">{request.options.title}</h3>
            )}
            <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-claude-textSecondary">
              {request.message}
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-claude-border bg-claude-surfaceInset px-5 py-3">
          <button
            type="button"
            onClick={() => decide(false)}
            className="rounded-lg px-3 py-1.5 text-xs text-claude-textSecondary hover:bg-claude-surfaceHover"
            data-testid="confirm-cancel"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => decide(true)}
            className="rounded-lg bg-claude-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-claude-accent/90"
            data-testid="confirm-ok"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
