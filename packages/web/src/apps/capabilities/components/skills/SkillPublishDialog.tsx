/**
 * SkillPublishDialog —— 选一个自建技能、声明权限，发布到市场
 *
 * ⭐ v1.0.37 / plan 162：让「发布我的技能」**真的能走通**。
 *
 * ## 为什么必须让发布方勾权限
 *
 * 装侧的 `SkillPermissionDialog` 要求用户**逐项勾完**声明的权限才能继续
 * （`canConfirm = declared.length > 0 && checkedCount === declared.length`）
 * ⇒ 发布时若不声明权限，装的人**永远点不下去**。
 * 所以这里在发布前就把权限勾好，并把它写进正文。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { skillService, type Skill } from '../../../../services/skills/skills';
import { PERMISSION_LABELS, type SkillPermission } from '../../../../services/marketplace/skillImport';
import { buildSkillSnapshot } from '../../../../services/marketplace/assetSnapshots';
import type { MarketplaceSnapshot } from '../../../../services/marketplace/marketplaceTransfer';

export interface SkillPublishDialogProps {
  open: boolean;
  /** 可发布的技能（用户自建 / 导入） */
  skills: Skill[];
  onClose: () => void;
  /** 选好了 ⇒ 把正文交出去（父组件负责打开发布表单） */
  onPublish: (snapshot: MarketplaceSnapshot) => void;
}

export const SkillPublishDialog: React.FC<SkillPublishDialogProps> = ({
  open,
  skills,
  onClose,
  onPublish,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<SkillPermission[]>([]);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected = useMemo(
    () => skills.find((s) => s.id === selectedId) ?? null,
    [skills, selectedId],
  );

  useEffect(() => {
    if (open) {
      setSelectedId(skills[0]?.id ?? null);
      setPermissions([]);
      setContent(null);
      setError(null);
    }
  }, [open, skills]);

  // 选中技能后读它的 SKILL.md 正文（发布要带走正文）
  useEffect(() => {
    if (!selected) {
      setContent(null);
      return;
    }
    let alive = true;
    void skillService.getUserSkillContent(selected.id).then((c) => {
      if (alive) setContent(c);
    });
    return () => {
      alive = false;
    };
  }, [selected]);

  if (!open) return null;

  const togglePermission = (p: SkillPermission) => {
    setPermissions((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const handleConfirm = () => {
    if (!selected) {
      setError('先选一个技能');
      return;
    }
    if (permissions.length === 0) {
      setError('至少声明一项权限 —— 否则安装方无法确认安装');
      return;
    }
    try {
      onPublish(
        buildSkillSnapshot({
          id: selected.id,
          name: selected.name,
          description: selected.description,
          permissions,
          ...(content ? { content } : {}),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-label="关闭" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="发布技能到市场"
        className="relative w-[600px] max-w-[92vw] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-base font-semibold text-claude-text">发布技能到「发现」市场</h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              选一个技能，并声明它需要的权限（安装方会逐项确认）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {skills.length === 0 ? (
            <p className="text-sm text-claude-textSecondary text-center py-6">
              还没有自建的技能 —— 先在「我的技能 → 我创建的」里新建一个。
            </p>
          ) : (
            <div className="space-y-2">
              {skills.map((s) => (
                <label
                  key={s.id}
                  className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                    selectedId === s.id
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border hover:border-claude-accent/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="skill-publish-target"
                    checked={selectedId === s.id}
                    onChange={() => setSelectedId(s.id)}
                    className="mt-1"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-claude-text truncate">{s.name}</span>
                    <span className="block text-xs text-claude-textSecondary mt-0.5 line-clamp-2">
                      {s.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}

          <div>
            <div className="text-xs font-medium text-claude-textSecondary mb-2">
              声明权限（至少一项）
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(PERMISSION_LABELS) as SkillPermission[]).map((p) => (
                <label
                  key={p}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-pointer text-xs transition-colors ${
                    permissions.includes(p)
                      ? 'border-claude-accent bg-claude-accent/5 text-claude-text'
                      : 'border-claude-border text-claude-textSecondary hover:text-claude-text'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={permissions.includes(p)}
                    onChange={() => togglePermission(p)}
                  />
                  <span>{PERMISSION_LABELS[p].label}</span>
                  {PERMISSION_LABELS[p].risk === 'high' && (
                    <span className="text-[10px] px-1 py-0.5 rounded bg-red-500/10 text-red-600 shrink-0">
                      高风险
                    </span>
                  )}
                </label>
              ))}
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-500">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-3 px-5 py-3 border-t border-claude-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={skills.length === 0}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium disabled:opacity-50"
          >
            下一步：填写发布信息
          </button>
        </div>
      </div>
    </div>
  );
};

export default SkillPublishDialog;
