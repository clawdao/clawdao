/**
 * `features/feedback/components/NewIssueModal.tsx` —— 新建 issue（plan 122 W5 / 设计底稿 §10.15.7）
 *
 * ## ⭐ 私有 issue 只是**同一条 issue 加 `visibility` 开关**
 *
 * - 不另建表、不另建提交窗口、不另建号段（用户 2026-11-15 追问后自己给出的正解）；
 * - 走既有 `POST /api/v1/issues`（服务端早已接受 `visibility`）。
 *
 * ## ⚠️ 两条服务端硬约束（UI 照做，不撞 400）
 *
 * 1. **私有时强制 `anonymous = false`** —— 服务端拒绝「匿名 + 私有」（400）；
 * 2. **公开时需要 `consentPublic`** —— 服务端要求显式同意才允许公开。
 *
 * ## ⚠️ 类型只有服务端那 7 类（没有「私人任务」）
 *
 * 个人待办一般选「需求」（已拍板：不扩 type 枚举 —— 扩枚举 = 跨端契约变更）。
 *
 * ## ⚠️ G8/G9：界面不出现端点 / 字段名；错误只显示人话。
 *
 * @module features/feedback/components/NewIssueModal
 */
import { useEffect, useState } from 'react';

import { toUserFacingError } from '../../../services/gatewayError';
import { ISSUE_TYPE_META } from '../constants';
import { createIssue, type CreateIssueInput } from '../../../services/issues/issueClient';
import { Alert } from './parts';

/** 服务端 7 类（**唯一**一份，顺序 = 下拉顺序）。 */
export const ISSUE_TYPE_OPTIONS = [
  { value: 'feature', label: '需求' },
  { value: 'bug', label: 'Bug' },
  { value: 'question', label: '讨论' },
  { value: 'feedback', label: '反馈' },
  { value: 'docs', label: '文档' },
  { value: 'crash', label: '崩溃' },
  { value: 'security', label: '安全' },
] as const;

export interface NewIssueModalProps {
  open: boolean;
  /** 打开时预选的可见性（`?visibility=private` 语义）。 */
  defaultVisibility?: 'public' | 'private';
  onClose: () => void;
  /** 建成之后（刷新列表 + 提示）。 */
  onCreated: (publicNo: string) => void;
}

export function NewIssueModal({ open, defaultVisibility = 'private', onClose, onCreated }: NewIssueModalProps) {
  const [visibility, setVisibility] = useState<'public' | 'private'>(defaultVisibility);
  const [type, setType] = useState<string>('feature');
  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [consentPublic, setConsentPublic] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 打开 ⇒ 按 defaultVisibility 复位（不残留上一次的开关态）
  useEffect(() => {
    if (!open) return;
    setVisibility(defaultVisibility);
    setAnonymous(false);
    setConsentPublic(false);
    setError(null);
  }, [open, defaultVisibility]);

  // ⭐ 私有 ⇒ 强制非匿名（服务端拒绝「匿名 + 私有」）
  useEffect(() => {
    if (visibility === 'private') setAnonymous(false);
  }, [visibility]);

  if (!open) return null;

  const isPrivate = visibility === 'private';
  const canSubmit =
    title.trim().length > 0 && bodyMd.trim().length > 0 && (isPrivate || consentPublic) && !pending;

  const submit = async () => {
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    try {
      const input: CreateIssueInput = {
        type: type as CreateIssueInput['type'],
        title: title.trim(),
        bodyMd: bodyMd.trim(),
        visibility,
        // ⭐ 私有 ⇒ 强制 false（服务端 400 边界）
        anonymous: isPrivate ? false : anonymous,
        // ⭐ 公开 ⇒ 必须显式同意；私有不需要
        ...(isPrivate ? {} : { consentPublic: true }),
      };
      const result = await createIssue(input);
      onCreated(result.publicNo);
    } catch (err) {
      setError(toUserFacingError(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={e => {
        if (e.target === e.currentTarget && !pending) onClose();
      }}
    >
      <div
        className="w-[560px] max-w-[94vw] max-h-[88vh] flex flex-col overflow-hidden rounded-[16px] bg-claude-surface shadow-2xl"
        data-testid="new-issue-modal"
        role="dialog"
        aria-modal="true"
        aria-label="新建 issue"
      >
        <div className="h-1 bg-claude-blue shrink-0" />
        <header className="px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-claude-text">新建 issue</h2>
          <p className="mt-1 text-[11.5px] text-claude-textSecondary">
            私有与公开走的是**同一条**提交流程 —— 差别只有一个「可见性」开关。
          </p>
        </header>

        <div className="flex-1 overflow-auto px-5 pb-4 space-y-3.5">
          {/* ① 可见性 */}
          <fieldset>
            <legend className="mb-1.5 text-[12px] font-medium text-claude-text">可见性</legend>
            <div className="flex gap-2" data-testid="new-issue-visibility">
              {(
                [
                  { value: 'private' as const, label: '仅我可见', hint: '不进公共列表 · 不需要认领 · 网站与手机也看得到' },
                  { value: 'public' as const, label: '公开', hint: '进公共列表 · 别人可以看见和讨论' },
                ]
              ).map(option => (
                <label
                  key={option.value}
                  data-testid={`new-issue-visibility-${option.value}`}
                  className={`flex-1 cursor-pointer rounded-lg border px-3 py-2 transition-colors ${
                    visibility === option.value
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border hover:border-claude-accent/60'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <input
                      type="radio"
                      name="issue-visibility"
                      value={option.value}
                      checked={visibility === option.value}
                      onChange={() => setVisibility(option.value)}
                      className="mt-0.5 shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="block text-[12.5px] text-claude-text">{option.label}</span>
                      <span className="block text-[10.5px] text-claude-textSecondary">{option.hint}</span>
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </fieldset>

          {/* ② 类型 + 标题 */}
          <div className="flex gap-2">
            <div className="w-[120px]">
              <label className="mb-1 block text-[12px] font-medium text-claude-text" htmlFor="new-issue-type">
                类型
              </label>
              <select
                id="new-issue-type"
                value={type}
                onChange={e => setType(e.target.value)}
                data-testid="new-issue-type"
                className="w-full rounded-lg border border-claude-border bg-claude-surface px-2.5 py-2 text-[12.5px] text-claude-text outline-none focus:border-claude-accent"
              >
                {ISSUE_TYPE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>
                    {ISSUE_TYPE_META[option.value]?.label ?? option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1">
              <label className="mb-1 block text-[12px] font-medium text-claude-text" htmlFor="new-issue-title">
                标题
              </label>
              <input
                id="new-issue-title"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="一句话说清要做什么"
                data-testid="new-issue-title"
                className="w-full rounded-lg border border-claude-border bg-claude-surface px-2.5 py-2 text-[12.5px] text-claude-text outline-none focus:border-claude-accent"
              />
            </div>
          </div>

          {/* ③ 描述 */}
          <div>
            <label className="mb-1 block text-[12px] font-medium text-claude-text" htmlFor="new-issue-body">
              描述
            </label>
            <textarea
              id="new-issue-body"
              value={bodyMd}
              onChange={e => setBodyMd(e.target.value)}
              rows={5}
              placeholder="背景 / 期望结果 / 复现方式"
              data-testid="new-issue-body"
              className="w-full resize-y rounded-lg border border-claude-border bg-claude-surface px-2.5 py-2 text-[12.5px] text-claude-text outline-none focus:border-claude-accent"
            />
          </div>

          {/* ④ 连带约束：私有不能匿名 / 公开需同意 */}
          {isPrivate ? (
            <p className="text-[10.5px] text-claude-textTertiary" data-testid="new-issue-private-constraints">
              私有 issue 不能匿名（天然绑定你的账号）—— 这正是「网站与手机都能看到」的前提。
            </p>
          ) : (
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-[11.5px] text-claude-textSecondary">
                <input
                  type="checkbox"
                  checked={anonymous}
                  onChange={e => setAnonymous(e.target.checked)}
                  data-testid="new-issue-anonymous"
                />
                匿名提交（别人看不到你的账号）
              </label>
              <label className="flex items-center gap-2 text-[11.5px] text-claude-textSecondary">
                <input
                  type="checkbox"
                  checked={consentPublic}
                  onChange={e => setConsentPublic(e.target.checked)}
                  data-testid="new-issue-consent"
                />
                我同意这条 issue 公开给所有人看和讨论
              </label>
            </div>
          )}

          {error ? <Alert tone="error" title="没能新建">{error}</Alert> : null}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-claude-border px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            data-testid="new-issue-cancel"
            className="rounded-lg border border-claude-border px-3 py-1.5 text-[12px] text-claude-textSecondary hover:text-claude-text disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSubmit}
            data-testid="new-issue-submit"
            className="rounded-lg bg-claude-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-claude-accentHover disabled:opacity-50"
          >
            {pending ? '提交中…' : isPrivate ? '新建私有 issue' : '新建并公开'}
          </button>
        </footer>
      </div>
    </div>
  );
}

export default NewIssueModal;
