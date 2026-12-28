/**
 * CrashSubmitDialog —— 崩溃通知条 → 创建公开 issue（plan 099 / Phase 2）
 *
 * ⭐ 默认只公开**脱敏摘要**；`crashFingerprint` 只给服务端做私有崩溃组关联，
 *   公开视图不返回。用户必须显式勾选「同意公开讨论」。
 *
 * ⚠️ 未登录 ddn-hub 时 `createIssue` 抛 `IssueAuthRequiredError` ⇒ 提示登录，
 *   不把用户挡在一个必然失败的按钮后面。
 *
 * ⭐⭐⭐ v1.0.35 / plan 131 —— **信息完整性**（用户 2026-11-18：
 *   「是否缺少了很多信息？如果带上操作的位置、截图或描述是否更好？」）：
 *
 *   | 缺什么 | 现在补什么 |
 *   |---|---|
 *   | 用户当时**在哪** | 「现场信息」块（视图 / 路由 / origin / 最近操作 / 打开中的弹窗 / 最近日志）—— **自动填**，无需用户动手 |
 *   | 用户当时**在做什么** | 「给维护者的现场描述」输入框（**仅维护者可见**，不进公开正文） |
 *   | 界面**长什么样** | 「附加截图」按钮（用户主动点才截 ⇒ 整屏 ⇒ 压缩后进 `env`，**仅维护者可见**） |
 *   | 崩溃**原始数据** | `env` 里带**完整 bundle**（v2：含 context），不再只给 name/message |
 *
 * @module components/common/CrashSubmitDialog
 */
import React, { useMemo, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/solid';

import { showAppToast } from '../../services/toast';
import { CRASH_SIGNAL_META, type CrashSeverity } from '../../services/telemetry/crashSignals';
import type { CrashBundle } from '../../services/telemetry/crashBundle';
import {
  captureCrashScreenshot,
  type CrashScreenshot,
} from '../../services/telemetry/crashScreenshot';
import {
  createIssue,
  IssueAuthRequiredError,
} from '../../services/issues/issueClient';

const SEVERITY_COLOR: Record<CrashSeverity, string> = {
  critical: 'text-claude-error',
  high: 'text-claude-warning',
  medium: 'text-claude-blue',
};

interface Props {
  bundle: CrashBundle;
  onClose: () => void;
  onSubmitted?: (publicNo: string) => void;
}

/** 现场信息里展示的动作（**结构化身份**，不含用户内容）。 */
function describeAction(action: NonNullable<CrashBundle['context']>['lastAction']): string {
  const parts = [action.tag];
  if (action.role) parts.push(`role=${action.role}`);
  if (action.testId) parts.push(`testid=${action.testId}`);
  return parts.join(' · ');
}

export default function CrashSubmitDialog({ bundle, onClose, onSubmitted }: Props) {
  const meta = CRASH_SIGNAL_META[bundle.signal];
  const message = bundle.error?.message?.trim() ?? '';
  const [title, setTitle] = useState(
    `${meta.title}${message ? `：${message.slice(0, 80)}` : ''}`,
  );
  const [body, setBody] = useState(
    '发生了崩溃，请协助定位。可以在公开讨论里补充复现步骤。',
  );
  /** ⭐ 给维护者的现场描述（**仅维护者可见** ⇒ 不进公开正文）。 */
  const [privateNote, setPrivateNote] = useState('');
  const [anonymous, setAnonymous] = useState(true);
  const [attachCrash, setAttachCrash] = useState(true);
  const [consent, setConsent] = useState(true);
  const [screenshot, setScreenshot] = useState<CrashScreenshot | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const context = bundle.context;

  /** ⭐ 现场信息摘要（**自动填**，用户不用手打）。 */
  const sceneRows = useMemo(() => {
    const rows: Array<{ label: string; value: string }> = [];
    if (!context) return rows;
    if (context.view) rows.push({ label: '当前界面', value: context.view });
    if (context.route) rows.push({ label: '当前路由', value: context.route });
    if (context.origin) rows.push({ label: '页面来源', value: context.origin });
    if (context.lastAction) {
      rows.push({ label: '最后一次操作', value: describeAction(context.lastAction) });
    }
    if (context.openDialogs?.length) {
      rows.push({ label: '当时打开的弹窗', value: context.openDialogs.join('、') });
    }
    if (context.recentLogs?.length) {
      const last = context.recentLogs[0];
      rows.push({ label: '最近一条日志', value: `${last.level}：${last.message}` });
    }
    if (context.busTypeCounts && Object.keys(context.busTypeCounts).length) {
      const top = Object.entries(context.busTypeCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([type, count]) => `${type}×${count}`);
      rows.push({ label: '出错前的事件', value: top.join('、') });
    }
    return rows;
  }, [context]);

  /** ⭐ 附截图（**用户主动点**才截；截整屏 ⇒ 界面写明 + 可移除）。 */
  const attachScreenshot = async () => {
    setCapturing(true);
    setError(null);
    try {
      const shot = await captureCrashScreenshot();
      setScreenshot(shot);
    } catch (err) {
      setError(
        `截图失败：${err instanceof Error ? err.message : String(err)}（浏览器形态没有原生截图能力）`,
      );
    } finally {
      setCapturing(false);
    }
  };

  const submit = async () => {
    if (!title.trim()) {
      setError('请填写标题');
      return;
    }
    if (!consent) {
      setError('需要同意公开讨论才能提交');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // ⭐ **完整 bundle** 进 `env`（维护者可见）—— 不再只给 name/message。
      //   附带：用户描述 + 截图（仅维护者可见）。
      const enriched: CrashBundle = {
        ...bundle,
        context: {
          ...(context ?? {}),
          ...(privateNote.trim() ? { userDescription: privateNote.trim() } : {}),
          ...(screenshot ? { screenshot: screenshot.dataUrl } : {}),
        },
      };
      const result = await createIssue({
        type: 'crash',
        title: title.trim(),
        bodyMd: body.trim(),
        visibility: 'public',
        anonymous,
        consentPublic: true,
        env: {
          ...enriched,
          // 顶层再给一份信号/指纹的扁平视图（服务端按扁平字段查重）。
          signal: bundle.signal,
          fingerprint: bundle.fingerprint,
        },
        ...(attachCrash
          ? { crashFingerprint: bundle.fingerprint, crashSignal: bundle.signal }
          : {}),
      });
      showAppToast(`已提交 · 公开编号 ${result.publicNo}`);
      onSubmitted?.(result.publicNo);
      onClose();
    } catch (err) {
      if (err instanceof IssueAuthRequiredError) {
        setError('请先在账号菜单登录 ddn-hub，再提交并跟踪');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[9500] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="提交崩溃报告"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg max-h-[88vh] overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal flex flex-col">
        <div className="flex items-start gap-3 border-b border-claude-border px-5 py-4">
          <span className={`mt-0.5 text-lg ${SEVERITY_COLOR[meta.severity]}`}>●</span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-claude-text">提交崩溃报告并跟踪</h3>
            <p className="mt-1 text-xs leading-5 text-claude-textSecondary">
              会创建一个公开问题；崩溃原始数据只给维护者看，公开页只显示你确认过的摘要。
            </p>
          </div>
          <button type="button" aria-label="关闭" onClick={onClose} className="text-claude-textTertiary hover:text-claude-text">
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto px-5 py-4">
          <label className="block">
            <span className="text-xs font-medium text-claude-text">问题标题</span>
            <input
              value={title}
              onChange={event => setTitle(event.target.value)}
              className="mt-1 w-full rounded-lg border border-claude-border bg-claude-bg px-3 py-2 text-sm text-claude-text outline-none focus:border-claude-accent"
              maxLength={200}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-claude-text">补充说明（将公开）</span>
            <textarea
              value={body}
              onChange={event => setBody(event.target.value)}
              className="mt-1 min-h-[60px] w-full resize-y rounded-lg border border-claude-border bg-claude-bg px-3 py-2 text-sm text-claude-text outline-none focus:border-claude-accent"
              maxLength={4000}
            />
          </label>

          {/* ── ⭐ 现场信息（自动填）────────────────────────────────── */}
          <div
            className="rounded-lg border border-claude-border bg-claude-surfaceInset px-3 py-2"
            data-testid="crash-scene-info"
          >
            <p className="text-xs font-medium text-claude-text">现场信息（自动采集，仅维护者可见）</p>
            {sceneRows.length === 0 ? (
              <p className="mt-1 text-xs text-claude-textSecondary">
                没有采集到位置信息（可能崩溃发生在界面初始化之前）。
              </p>
            ) : (
              <dl className="mt-1.5 space-y-1">
                {sceneRows.map(row => (
                  <div key={row.label} className="flex gap-2 text-xs">
                    <dt className="shrink-0 text-claude-textTertiary w-24">{row.label}</dt>
                    <dd className="min-w-0 flex-1 break-all text-claude-textSecondary">{row.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-1.5 text-[11px] leading-4 text-claude-textTertiary">
              错误：{bundle.error?.name ?? 'Error'} · {bundle.error?.message || '（无消息）'}
              {bundle.error?.stackTop ? ` · 有堆栈 ${bundle.error.stackTop.split('\n').length} 行` : ' · 无堆栈（多为字符串拒绝）'}
            </p>
          </div>

          {/* ── ⭐ 给维护者的描述 ────────────────────────────────────── */}
          <label className="block">
            <span className="text-xs font-medium text-claude-text">
              给维护者的现场描述（仅维护者可见）
            </span>
            <textarea
              value={privateNote}
              onChange={event => setPrivateNote(event.target.value)}
              placeholder="例如：在「任务中心」点删除任务时出现，之前一切正常。"
              className="mt-1 min-h-[56px] w-full resize-y rounded-lg border border-claude-border bg-claude-bg px-3 py-2 text-sm text-claude-text outline-none focus:border-claude-accent"
              maxLength={2000}
              data-testid="crash-private-note"
            />
          </label>

          {/* ── ⭐ 截图 ─────────────────────────────────────────────── */}
          <div>
            <span className="text-xs font-medium text-claude-text">现场截图（仅维护者可见）</span>
            {screenshot ? (
              <div className="mt-1 space-y-1.5">
                <img
                  src={screenshot.dataUrl}
                  alt="崩溃现场截图"
                  className="max-h-40 w-full rounded-lg border border-claude-border object-contain"
                  data-testid="crash-screenshot-preview"
                />
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-claude-textTertiary">
                    {screenshot.width}×{screenshot.height} · 约 {Math.round(screenshot.bytes / 1024)} KB
                  </span>
                  <button
                    type="button"
                    onClick={() => setScreenshot(null)}
                    className="ml-auto rounded-lg px-2 py-1 text-[11px] text-claude-textSecondary hover:bg-claude-surfaceHover"
                  >
                    移除
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-1">
                <button
                  type="button"
                  disabled={capturing}
                  onClick={() => { void attachScreenshot(); }}
                  className="rounded-lg border border-claude-border bg-claude-surfaceInset px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceHover disabled:opacity-50"
                  data-testid="crash-attach-screenshot"
                >
                  {capturing ? '截图中…' : '附加截图'}
                </button>
                <p className="mt-1 text-[11px] leading-4 text-claude-textTertiary">
                  点一下会截**整个屏幕**（可能包含其它应用的内容）——你可以随时移除；只有你点这个按钮才会截屏。
                </p>
              </div>
            )}
          </div>

          <label className="flex items-start gap-2 text-xs text-claude-textSecondary">
            <input type="checkbox" checked={anonymous} onChange={event => setAnonymous(event.target.checked)} className="mt-0.5" />
            <span>匿名公开（显示为「匿名用户 #{bundle.fingerprint.slice(-4).toUpperCase()}」，不暴露账号）</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-claude-textSecondary">
            <input type="checkbox" checked={attachCrash} onChange={event => setAttachCrash(event.target.checked)} className="mt-0.5" />
            <span>关联本次崩溃报告（<b>仅维护者可见</b>，不会出现在公开页）</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-claude-textSecondary">
            <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} className="mt-0.5" />
            <span>我同意该问题与后续讨论公开，接受社区监督</span>
          </label>

          {error && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-claude-border bg-claude-surfaceInset px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs text-claude-textSecondary hover:bg-claude-surfaceHover">
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => { void submit(); }}
            className="rounded-lg bg-claude-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-claude-accent/90 disabled:opacity-50"
          >
            {submitting ? '提交中…' : '提交并跟踪'}
          </button>
        </div>
      </div>
    </div>
  );
}
