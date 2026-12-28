/**
 * SkillPermissionDialog — D-7：安装技能前**逐项勾选**权限（v1.0.32 / plan 069）
 *
 * ## 为什么必须是这个而不是一个 toast
 *
 * 技能会**被执行**：scripts/ 下的脚本由模型调用、在本机跑。
 * 「这个技能要联网 + 执行脚本」是安全边界，不是产品介绍。
 * 所以：
 * · 声明了什么权限，**就得显示什么**，不多不少
 * · 声明里**没有**的权限，置灰禁用 —— 不是「不勾」，是「不能勾」
 * · 未勾满不允许继续 —— 取消同意是用户的权利，但不是「默认同意」
 *
 * ⚠️ 这个弹窗是 skill 落地的**唯一入口**：`MarketplaceImportHandler`
 *   拿到技能资产后不会直接装，而是把请求挂起，等这里回调。
 */

import React, { useEffect, useState } from 'react';
import { PERMISSION_LABELS, type SkillAsset } from '../../services/marketplace/skillImport';

export interface SkillPermissionDialogProps {
  open: boolean;
  asset: SkillAsset | null;
  /** 用户同意并继续 */
  onConfirm: (asset: SkillAsset) => void;
  /** 用户拒绝或关闭 */
  onCancel: () => void;
}

export const SkillPermissionDialog: React.FC<SkillPermissionDialogProps> = ({
  open,
  asset,
  onConfirm,
  onCancel,
}) => {
  // 声明的权限默认**不勾** —— 用户必须亲手勾，这是 D-7 的全部意义
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (open) setChecked({});
  }, [open, asset]);

  const declared = asset?.permissions ?? [];
  // 常量表 —— 不需要 useMemo（它不随 props 变化）
  const allPerms = Object.keys(PERMISSION_LABELS) as (keyof typeof PERMISSION_LABELS)[];

  if (!open || !asset) return null;

  const checkedCount = declared.filter((p) => checked[p]).length;
  const canConfirm = declared.length > 0 && checkedCount === declared.length;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onCancel} aria-label="关闭" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="确认技能权限"
        className="relative w-[560px] max-w-[92vw] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-start justify-between px-5 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-base font-semibold text-claude-text">添加「{asset.name}」</h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              这个技能会在你的机器上放置 {asset.files.length} 个文件，运行时由模型执行。
              请确认它需要的权限。
            </p>
          </div>
          <button
            onClick={onCancel}
            className="w-7 h-7 rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        {asset.trigger && (
          <div className="px-5 pt-3">
            <div className="text-[11px] font-semibold text-claude-textSecondary mb-1">触发条件</div>
            <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset rounded-md p-2">
              {asset.trigger}
            </div>
          </div>
        )}

        <div className="px-5 py-3">
          <div className="text-[11px] font-semibold text-claude-textSecondary mb-2">
            权限（{checkedCount}/{declared.length}）
          </div>

          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5">
            {declared.length === 0 ? (
              <div className="text-xs text-amber-800">
                ⚠️ 这个技能<b>没有声明任何权限</b>。这通常意味着发布方没填全，
                请谨慎 —— 你无法判断它到底会做什么。
              </div>
            ) : (
              declared.map((p) => {
                const meta = PERMISSION_LABELS[p];
                return (
                  <label
                    key={p}
                    className="flex items-start gap-2.5 py-1.5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={!!checked[p]}
                      onChange={(e) =>
                        setChecked((prev) => ({ ...prev, [p]: e.target.checked }))
                      }
                    />
                    <span className="text-xs text-claude-text">
                      <b>{meta.label}</b>
                      {meta.risk === 'high' && (
                        <span className="ml-1 text-[10px] text-amber-700">高风险</span>
                      )}
                    </span>
                  </label>
                );
              })
            )}
          </div>

          {/* 没声明的权限：置灰禁用（不是「不勾」，是「不能勾」） */}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {allPerms
              .filter((p) => !declared.includes(p))
              .map((p) => (
                <span
                  key={p}
                  className="text-[10px] px-1.5 py-px rounded border border-claude-border text-claude-textTertiary line-through"
                >
                  {PERMISSION_LABELS[p].label}
                </span>
              ))}
          </div>
        </div>

        <div className="px-5 pb-2 text-[11px] text-claude-textSecondary">
          将写入 <code>~/.clawdao/skills/{asset.id}/</code>
          ，之后可在「设置 › 能力 › 技能」卸载。
        </div>

        <div className="flex items-center gap-2 px-5 py-3 border-t border-claude-border bg-claude-surfaceInset">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-text hover:bg-claude-surface"
          >
            取消
          </button>
          <button
            onClick={() => canConfirm && onConfirm(asset)}
            disabled={!canConfirm}
            className={`px-3 py-1.5 text-xs rounded-md font-medium transition-colors ${
              canConfirm
                ? 'bg-claude-accent text-white hover:opacity-90'
                : 'bg-claude-surfaceInset text-claude-textTertiary cursor-not-allowed'
            }`}
          >
            {canConfirm ? '同意并添加' : `请勾选全部权限（${checkedCount}/${declared.length}）`}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SkillPermissionDialog;
