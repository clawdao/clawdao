/**
 * SkillEditorModal — Modal for creating / editing a user SKILL.md file.
 *
 * Used by SkillsTab. The id field is the new skill's slug
 * (`<clawdao_config_home>/skills/<id>.md` → `~/.clawdao/skills/<id>.md`); content is the full SKILL.md body
 * including YAML frontmatter. The Rust `install_user_skill` /
 * `update_user_skill` commands enforce id validation.
 */

import React, { useEffect, useState, useCallback } from 'react';
import { XMarkIcon, CheckIcon, SparklesIcon } from '@heroicons/react/24/outline';
import { skillService } from '../../../services/skills/skills';
import MarkdownField from '../../../components/common/MarkdownField';

interface SkillEditorModalProps {
  mode: 'create' | 'edit';
  /** Existing skill id; required when mode === 'edit'. */
  skillId?: string;
  /** Prefilled body for new skills; ignored in edit mode. */
  initialContent?: string;
  onClose: () => void;
  onSave: (id: string, content: string) => Promise<void>;
  /** ⭐ 用户 2026-11-29 批注 —— 「让AI帮我创建」跳到 CEO 对话。 */
  onAiCreate?: () => void;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function extractIdFromFrontmatter(content: string): string | null {
  const match = /^---\s*\n([\s\S]*?)\n---/.exec(content);
  if (!match) return null;
  for (const line of (match[1] ?? '').split('\n')) {
    const m = /^name\s*:\s*([A-Za-z0-9_./@-]+)/.exec(line);
    if (m) return m[1] ?? null;
  }
  return null;
}

export const SkillEditorModal: React.FC<SkillEditorModalProps> = ({
  mode,
  skillId,
  initialContent,
  onClose,
  onSave,
  onAiCreate,
}) => {
  const [id, setId] = useState<string>(skillId ?? '');
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Edit mode: load existing content. Create mode: use initialContent.
  // ⚠️ 用户 2026-11-29 报「ID 输入框无法输入、改完立马弹回」——根因是本 effect
  //   依赖数组曾带上 `id`：每次按键 → id 变 → effect 重跑 → create 分支
  //   setId(frontmatter 里的 slug) ⇒ 永远被弹回 my-skill。
  //   ⇒ 这里**只依赖初始值**，不再依赖当前 id（用户改过的值不再被覆盖）。
  useEffect(() => {
    let cancelled = false;
    if (mode === 'edit' && skillId) {
      void (async () => {
        try {
          const c = await skillService.getUserSkillContent(skillId);
          if (cancelled) return;
          setContent(c ?? '');
          setId(skillId);
        } catch (err) {
          if (cancelled) return;
          setError(`读取失败：${(err as Error).message ?? String(err)}`);
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    } else {
      setContent(initialContent ?? '');
      setLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, [mode, skillId, initialContent]);

  // Create 模式：**初次**从 frontmatter 推断一次 id 作为默认值。
  // 依赖里不含当前 id ⇒ 用户随后手动改的值不会被覆盖。
  useEffect(() => {
    if (mode !== 'create') return;
    const inferred = extractIdFromFrontmatter(initialContent ?? '');
    if (!inferred) return;
    const slug = inferred.split('@').pop() ?? inferred;
    if (ID_PATTERN.test(slug)) setId(slug);
  }, [mode, initialContent]);

  // Keep id in sync with the `name:` field inside the frontmatter so
  // the user only has to edit it in one place. The id box is the
  // canonical source — the frontmatter `name:` will be rewritten on
  // save.
  const handleContentChange = useCallback(
    (next: string) => {
      setContent(next);
      // For create mode, auto-fill id from frontmatter if it is still empty
      if (mode === 'create' && !id) {
        const inferred = extractIdFromFrontmatter(next);
        if (inferred) {
          const slug = inferred.split('@').pop() ?? inferred;
          if (ID_PATTERN.test(slug)) setId(slug);
        }
      }
    },
    [mode, id]
  );

  const idError = id && !ID_PATTERN.test(id)
    ? 'ID 只能包含小写字母、数字、连字符、下划线，长度 1-64'
    : null;

  const handleSave = async () => {
    setError(null);
    if (!id) {
      setError('请填写技能 ID');
      return;
    }
    if (idError) {
      setError(idError);
      return;
    }
    if (!content.trim()) {
      setError('内容不能为空');
      return;
    }
    setSaving(true);
    try {
      await onSave(id, content);
    } catch (err) {
      setError(`保存失败：${(err as Error).message ?? String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-claude-surface rounded-lg shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        {/* 标题 */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <h2 className="text-base font-semibold text-claude-text">
            {mode === 'create' ? '创建新技能' : `编辑技能：${skillId}`}
          </h2>
          <div className="flex items-center gap-2">
            {mode === 'create' && onAiCreate && (
              <button
                type="button"
                onClick={onAiCreate}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors"
                title="跳到 CEO 对话，用 skill-creator 模板让 AI 创建"
              >
                <SparklesIcon className="w-3.5 h-3.5" />
                让AI帮我创建
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset"
              title="关闭"
            >
              <XMarkIcon className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 主体 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <div className="text-sm text-claude-textSecondary py-8 text-center">读取中…</div>
          ) : (
            <>
              {/* ID 输入（仅创建可改） */}
              <div>
                <label className="block text-xs font-medium text-claude-text mb-1">
                  技能 ID
                </label>
                <input
                  type="text"
                  value={id}
                  onChange={(e) => setId(e.target.value.trim())}
                  disabled={mode === 'edit'}
                  placeholder="my-skill"
                  className="w-full px-3 py-2 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent disabled:opacity-60 font-mono"
                />
                {idError && (
                  <p className="mt-1 text-xs text-red-500">{idError}</p>
                )}
              </div>

              {/* 内容编辑器 —— ⭐ 用户 2026-11-29 批注：加默认 Markdown 编辑器。
                  复用 RichEditor 的现成封装（懒加载），不另造「textarea + 预览」。 */}
              <div>
                <label className="block text-xs font-medium text-claude-text mb-1">
                  SKILL.md 内容
                </label>
                <MarkdownField
                  value={content}
                  onChange={handleContentChange}
                  placeholder="在此写下 SKILL.md 内容…"
                  ariaLabel="SKILL.md 内容"
                  defaultHeight={300}
                  minHeight={180}
                  maxHeight={560}
                />
                <p className="mt-1 text-[11px] text-claude-textSecondary">
                  YAML frontmatter 用 <code>---</code> 包围；body 部分会被注入 LLM 提示词作为技能指令。
                </p>
              </div>

              {error && (
                <div className="px-3 py-2 text-xs rounded-md bg-red-500/10 border border-red-500/30 text-red-600">
                  {error}
                </div>
              )}
            </>
          )}
        </div>

        {/* 底部按钮 */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-claude-border">
          <button
            onClick={onClose}
            disabled={saving}
            className="px-4 py-1.5 text-xs font-medium rounded-md text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={saving || loading || !!idError}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            <CheckIcon className="w-3.5 h-3.5" />
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SkillEditorModal;
