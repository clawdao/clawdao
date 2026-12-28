/**
 * McpKeyDialog — MCP 注册前的**密钥填写**（v1.0.32 / plan 069）
 *
 * 与 `SkillPermissionDialog` 是一对，但性质不同：
 * · 技能是「同意它能做什么」—— 勾选清单
 * · MCP 是「补上它要用的值」—— 填表单
 *
 * ## 为什么要当场填
 *
 * MCP 的密钥**不能**随市场资产分发（那是把别人的密钥发出去，
 * 或者让发布方替他收钱）。所以资产里**只有键名**，
 * 值必须由用户自己填。填完立刻真连一次，连不通就说不通。
 */

import React, { useEffect, useState } from 'react';
import {
  requiredInputs,
  type McpAsset,
} from '../../services/marketplace/mcpImport';

export interface McpKeyDialogProps {
  open: boolean;
  asset: McpAsset | null;
  /** 用户填完并确认；env 是键值对 */
  onConfirm: (asset: McpAsset, env: Record<string, string>) => void;
  onCancel: () => void;
  /** 正在连接（注册+测试是一次网络往返，要给反馈） */
  busy?: boolean;
}

export const McpKeyDialog: React.FC<McpKeyDialogProps> = ({
  open,
  asset,
  onConfirm,
  onCancel,
  busy = false,
}) => {
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (open) setValues({});
  }, [open, asset]);

  if (!open || !asset) return null;

  const inputs = requiredInputs(asset);

  // 没有必填项（如 authType=none）也要走一次 —— 用户需要点「确认」才注册
  const missing = inputs.filter((k) => !values[k] || !values[k].trim());
  const canConfirm = !busy && missing.length === 0;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={busy ? undefined : onCancel} aria-label="关闭" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="注册 MCP 服务"
        className="relative w-[520px] max-w-[92vw] bg-claude-surface rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-start justify-between px-5 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-base font-semibold text-claude-text">注册「{asset.name}」</h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              {asset.transportType === 'stdio' ? (
                <>
                  将运行：<code className="text-[11px]">{asset.command}</code>
                </>
              ) : (
                <>
                  将连接：<code className="text-[11px]">{asset.url}</code>
                </>
              )}
            </p>
          </div>
          <button
            onClick={onCancel}
            disabled={busy}
            className="w-7 h-7 rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset disabled:opacity-40"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="px-5 py-3">
          {asset.description && (
            <div className="text-xs text-claude-textSecondary mb-3">{asset.description}</div>
          )}

          {inputs.length === 0 ? (
            <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset rounded-md p-2.5">
              这个 MCP <b>不需要密钥</b>。点「注册并测试连接」后我们会真的连一次 ——
              连不上会如实告诉你，不会假装装好了。
            </div>
          ) : (
            <>
              <div className="text-[11px] font-semibold text-claude-textSecondary mb-2">
                需要你提供（市场里只有键名，值必须你自己填）
              </div>
              {inputs.map((k) => (
                <div key={k} className="mb-2">
                  <label className="text-xs text-claude-text block mb-1">
                    <code>{k}</code>
                    <span className="ml-1 text-red-500">*</span>
                  </label>
                  <input
                    type="password"
                    value={values[k] || ''}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [k]: e.target.value }))
                    }
                    placeholder="粘贴你的密钥"
                    className="w-full px-2.5 py-1.5 text-xs bg-claude-surface border border-claude-border rounded-md text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                </div>
              ))}
              <div className="text-[11px] text-claude-textTertiary mt-2">
                密钥只写入本机（<code>~/.clawdao/services/</code>，权限 0600），不会回传市场。
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 px-5 py-3 border-t border-claude-border bg-claude-surfaceInset">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-text hover:bg-claude-surface disabled:opacity-40"
          >
            取消
          </button>
          <button
            onClick={() => canConfirm && onConfirm(asset, values)}
            disabled={!canConfirm}
            className={`px-3 py-1.5 text-xs rounded-md font-medium transition-colors ${
              canConfirm
                ? 'bg-claude-accent text-white hover:opacity-90'
                : 'bg-claude-surfaceInset text-claude-textTertiary cursor-not-allowed'
            }`}
          >
            {busy
              ? '正在连接…'
              : missing.length > 0
                ? `还差 ${missing.length} 项`
                : '注册并测试连接'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default McpKeyDialog;
