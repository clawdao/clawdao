/**
 * `CrashNoticeHost` —— v1.0.34 / plan 083 / W3 的**唯一**渲染宿主。
 *
 * ── 形态（plan 083 §2 W3 的表，逐条对齐）───────────────────────────────
 *   | 属性 | 本实现 |
 *   |---|---|
 *   | 位置 | **右上角**堆叠区（`fixed top-4 right-4`） |
 *   | 时长 | **常驻**（不自动消失）⇒ 用户不在电脑前也不会错过 |
 *   | 关闭 | 「×」（G-2：可关闭） |
 *   | 详情 | 「查看详情」⇒ 抽屉展示**脱敏后的同一份** bundle（所见即所报） |
 *   | 动作 | 「发送给 ClawDao 团队」/「导出 JSON」/「×」 |
 *   | 遮挡 | **不压输入框**（右上角 vs 输入框在底部）且**不抢决策点层级**（段位表 `notice` = 8500 < 审批 9000） |
 *
 * ⚠️ **详情抽屉不铺全屏遮罩** ⇒ 面板外的区域仍可点击
 *   （全屏遮罩吃掉点击正是 084 §3 #11 的病根；通知条是「可随时看一眼」的，
 *   不是「必须先处理」的决策点）。
 *
 * @module components/common/CrashNoticeHost
 */
import { useCallback, useEffect, useState } from 'react';
import CrashSubmitDialog from './CrashSubmitDialog';
import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/solid';

import { showAppToast } from '../../services/toast';
import {
  CRASH_NOTICE_EVENT,
  CRASH_NOTICE_ZINDEX,
  type CrashNoticeDetail,
} from '../../services/telemetry/crashNotice';
import { CRASH_SIGNAL_META, type CrashSeverity } from '../../services/telemetry/crashSignals';
import type { CrashBundle } from '../../services/telemetry/crashBundle';
import {
  buildCrashReportJson,
  copyCrashReport,
  exportCrashReport,
  isCrashReportConfigured,
  reportCrash,
} from '../../services/telemetry/crashReporter';

/** 严重度 ⇒ 图标色（与 `tailwind.config.js` 的调色板键一一对应）。 */
const SEVERITY_ICON_CLASS: Record<CrashSeverity, string> = {
  critical: 'text-claude-error',
  high: 'text-claude-warning',
  medium: 'text-claude-blue',
};

/** 一句话摘要（不展开全文，避免通知条过长）。 */
function summarize(bundle: CrashBundle): string {
  const message = bundle.error?.message?.trim();
  if (message) return message.length > 140 ? `${message.slice(0, 140)}…` : message;
  return CRASH_SIGNAL_META[bundle.signal].criterion;
}

export default function CrashNoticeHost() {
  const [notices, setNotices] = useState<CrashBundle[]>([]);
  const [detail, setDetail] = useState<CrashBundle | null>(null);
  const [submitBundle, setSubmitBundle] = useState<CrashBundle | null>(null);
  const [sending, setSending] = useState(false);
  // ⭐ v1.0.34 / plan 091 —— 上报端点是否就绪。
  //   端点没就绪时**不展示**「发送给 ClawDao 团队」：那个按钮此刻**必然失败**
  //   （`reportCrash()` 会返回「端点未配置」）⇒ 给用户一个必然报错的按钮
  //   是纯粹的坏体验（旧实现的病根）。
  //   取而代之给出**今天就能用**的路：复制 / 导出 JSON。
  const autoReportReady = isCrashReportConfigured();

  useEffect(() => {
    const onNotice = (event: Event) => {
      const payload = (event as CustomEvent<CrashNoticeDetail>).detail;
      const bundle = payload?.bundle;
      if (!bundle || !bundle.signal) return;
      setNotices((prev) =>
        prev.some((b) => b.fingerprint === bundle.fingerprint) ? prev : [...prev, bundle],
      );
    };
    window.addEventListener(CRASH_NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(CRASH_NOTICE_EVENT, onNotice);
  }, []);

  const dismiss = useCallback((fingerprint: string) => {
    setNotices((prev) => prev.filter((b) => b.fingerprint !== fingerprint));
  }, []);

  const send = useCallback(async (bundle: CrashBundle) => {
    setSending(true);
    try {
      const result = await reportCrash(bundle);
      if (result.ok) {
        showAppToast('已发送给 ClawDao 团队，感谢反馈');
      } else {
        showAppToast(`发送失败：${result.reason ?? '未知原因'}（可用「导出 JSON」手动发送）`, 'error');
      }
    } finally {
      setSending(false);
    }
  }, []);

  // ⭐ v1.0.34 / plan 091 —— 端点未就绪时的**可用**路径：复制 JSON。
  const copyJson = useCallback(async (bundle: CrashBundle) => {
    const ok = await copyCrashReport(bundle);
    if (ok) {
      showAppToast('已复制到剪贴板，粘贴发给我们即可', 'info');
    } else {
      showAppToast('复制失败，请改用「导出 JSON」', 'error');
    }
  }, []);

  const exportJson = useCallback((bundle: CrashBundle) => {
    const ok = exportCrashReport(bundle);
    showAppToast(ok ? '已导出 JSON 文件' : '导出失败', ok ? 'info' : 'error');
  }, []);

  /**
   * ⭐ **动作区**（通知条与详情抽屉**共用一份**）。
   *
   * ⇐ 为什么必须共用：旧实现里两处各写一遍按钮 ⇒ 有可能「通知条能发、抽屉不能发」
   *   （或者反过来）⇒ 用户在不同界面看到不同能力 ⇒ 「这功能到底能不能用」变成玄学。
   */
  const renderActions = (bundle: CrashBundle, extra?: React.ReactNode) => (
    <>
      <button
        type="button"
        onClick={() => setSubmitBundle(bundle)}
        className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-xs font-medium hover:bg-claude-accent/90 transition-colors"
      >
        提交并跟踪
      </button>
      {autoReportReady ? (
        <button
          type="button"
          disabled={sending}
          onClick={() => { void send(bundle); }}
          className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-xs font-medium hover:bg-claude-accent/90 transition-colors disabled:opacity-50"
        >
          发送给 ClawDao 团队
        </button>
      ) : (
        <button
          type="button"
          onClick={() => { void copyJson(bundle); }}
          className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-xs font-medium hover:bg-claude-accent/90 transition-colors"
        >
          复制反馈内容
        </button>
      )}
      <button
        type="button"
        onClick={() => exportJson(bundle)}
        className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset text-claude-text text-xs font-medium hover:bg-claude-surfaceHover transition-colors"
      >
        导出 JSON
      </button>
      {extra}
    </>
  );

  /** 端点未就绪时的**人话**提示（不含任何内部工程编号）。 */
  const renderHint = () =>
    autoReportReady ? null : (
      <p className="text-xs text-claude-textSecondary mt-2">
        自动上报暂未开放（上报端点待服务端确认）——复制或导出后发给我们即可。
      </p>
    );

  return (
    <>
      {/* ── 通知条堆叠区（右上角，常驻）────────────────────────────── */}
      {notices.length > 0 && (
        <div
          className="fixed top-4 right-4 flex flex-col gap-2 max-w-[420px]"
          style={{ zIndex: CRASH_NOTICE_ZINDEX }}
          role="region"
          aria-label="崩溃通知"
        >
          {notices.map((bundle) => {
            const meta = CRASH_SIGNAL_META[bundle.signal];
            return (
              <div
                key={bundle.fingerprint}
                className="rounded-xl border border-claude-border bg-claude-surface shadow-modal p-4"
                data-testid="crash-notice"
                data-signal={bundle.signal}
              >
                <div className="flex items-start gap-3">
                  <ExclamationTriangleIcon
                    className={`w-5 h-5 shrink-0 ${SEVERITY_ICON_CLASS[meta.severity]}`}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-claude-text">{meta.title}</p>
                    <p className="text-xs text-claude-textSecondary mt-1 break-words">
                      {summarize(bundle)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭通知"
                    onClick={() => dismiss(bundle.fingerprint)}
                    className="text-claude-textTertiary hover:text-claude-text transition-colors"
                  >
                    <XMarkIcon className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 mt-3">
                  <button
                    type="button"
                    onClick={() => setDetail(bundle)}
                    className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset text-claude-text text-xs font-medium hover:bg-claude-surfaceHover transition-colors"
                  >
                    查看详情
                  </button>
                  {renderActions(bundle)}
                </div>
                {renderHint()}
              </div>
            );
          })}
        </div>
      )}

      {/* ── 详情抽屉（**所见即所报**）───────────────────────────────── */}
      {detail && (
        <div
          className="fixed inset-y-0 right-0 w-[min(560px,92vw)] bg-claude-surface border-l border-claude-border shadow-modal flex flex-col"
          style={{ zIndex: CRASH_NOTICE_ZINDEX + 1 }}
          role="dialog"
          aria-label="崩溃详情"
          data-testid="crash-detail"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border">
            <div>
              <p className="text-sm font-semibold text-claude-text">
                {CRASH_SIGNAL_META[detail.signal].title}
              </p>
              <p className="text-xs text-claude-textTertiary mt-0.5">
                信号 {detail.signal} · 指纹 {detail.fingerprint}
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭详情"
              onClick={() => setDetail(null)}
              className="text-claude-textTertiary hover:text-claude-text transition-colors"
            >
              <XMarkIcon className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-auto p-4">
            <p className="text-xs text-claude-textSecondary mb-2">
              下面是**将要发出去的内容**（已脱敏）。发送与这里展示的内容逐字相同。
            </p>
            <pre
              className="text-xs font-mono text-claude-text bg-claude-surfaceInset border border-claude-border rounded-lg p-3 whitespace-pre-wrap break-all"
              data-testid="crash-detail-json"
            >
              {buildCrashReportJson(detail)}
            </pre>
          </div>
          <div className="flex gap-2 px-4 py-3 border-t border-claude-border">
            {renderActions(
              detail,
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset text-claude-text text-xs font-medium hover:bg-claude-surfaceHover transition-colors"
              >
                不用了
              </button>,
            )}
          </div>
        </div>
      )}
      {submitBundle && (
        <CrashSubmitDialog
          bundle={submitBundle}
          onClose={() => setSubmitBundle(null)}
        />
      )}
    </>
  );
}
