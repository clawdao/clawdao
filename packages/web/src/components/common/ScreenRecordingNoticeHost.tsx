/**
 * `ScreenRecordingNoticeHost` —— 屏幕录制权限的**唯一**渲染宿主。
 *
 * ── 它解决的是哪一段痛点（2026-11-03 真机事故，plan 088）────────────────
 *   用户用 OpenScreen 做短片制作时提示条反复出现，**反复授权也不成功、
 *   重启客户端多次也没用**。
 *
 *   ⭐ 真机 tccd 取证（原文见 plan 088）：
 *   ① 系统里**有**一条授权记录，但它是 **Developer ID 签名**的构建写的；
 *   ② 用户日常跑的是 **ad-hoc 构建**（无 TeamIdentifier）⇒ 代码需求永远匹配不上；
 *   ③ macOS 15+ 的屏幕录制**不允许应用主动弹窗**
 *      （`does not allow prompting; returning denied`）⇒ 「申请授权」是空操作。
 *   ⇒ 只显示「未授权」会把人送进死循环：点了没反应、重启也没用。
 *     必须把**签名状态**一并暴露，并给对出口。
 *
 * ── 两种形态（按签名分叉，而不是按「有没有点过按钮」）────────────────────
 *   · 已签名（Developer ID）：出口 = 「申请授权」（老系统还会弹）+「打开系统设置」；
 *     文案说清 macOS 15+ 可能不弹窗、勾选后要**退出并重新打开应用**。
 *   · 未签名（ad-hoc）：**不给**「申请授权」（给了也是空操作），
 *     出口 = 「重置授权」（tccutil reset，二次确认）+「打开系统设置」；
 *     文案说清「勾选也不会生效」以及原因。
 *
 * ⚠️ 刻意**不**做的事：
 *   · 不在应用启动时自动申请（那会变成另一种打扰，而且新系统上根本没反应）；
 *   · 不在探测时触发任何弹窗（探测 API 本身就不弹）；
 *   · 不代替用户点「允许」—— macOS 不允许，且也不该允许。
 *
 * @module components/common/ScreenRecordingNoticeHost
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { VideoCameraIcon, XMarkIcon } from '@heroicons/react/24/solid';

import {
  getScreenRecordingPermission,
  isUnsignedBuild,
  needsScreenRecordingPermission,
  openScreenRecordingSettings,
  requestScreenRecordingPermission,
  resetScreenRecordingPermission,
  type ScreenRecordingPermission,
} from '../../services/screenRecording';

/** 窗口重新获得焦点 ⇒ 重新探测（用户可能刚在系统设置里授权完）。 */
function useRecheckOnFocus(check: () => void): void {
  useEffect(() => {
    const onFocus = () => check();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [check]);
}

export default function ScreenRecordingNoticeHost() {
  const { t } = useTranslation();
  const [permission, setPermission] = useState<ScreenRecordingPermission | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 点过「申请授权」但系统仍然没授权 ⇒ 补一句「为什么没反应」。 */
  const [triedRequesting, setTriedRequesting] = useState(false);
  /** 「重置授权」的二次确认（破坏性操作，不弹 window.confirm —— 单测与层级都不友好）。 */
  const [confirmingReset, setConfirmingReset] = useState(false);

  const recheck = useCallback(async () => {
    const next = await getScreenRecordingPermission();
    setPermission(next);
    // 授权之后自动恢复显示（用户可能是在系统设置里改的）。
    if (next && !needsScreenRecordingPermission(next)) setDismissed(false);
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  useRecheckOnFocus(recheck);

  const onRequest = useCallback(async () => {
    setBusy(true);
    try {
      const next = await requestScreenRecordingPermission();
      if (next) setPermission(next);
      setTriedRequesting(true);
    } finally {
      setBusy(false);
    }
  }, []);

  const onOpenSettings = useCallback(async () => {
    setBusy(true);
    try {
      await openScreenRecordingSettings();
    } finally {
      setBusy(false);
    }
  }, []);

  const onReset = useCallback(async () => {
    setBusy(true);
    try {
      const next = await resetScreenRecordingPermission();
      if (next) setPermission(next);
      setConfirmingReset(false);
    } finally {
      setBusy(false);
    }
  }, []);

  if (dismissed || !needsScreenRecordingPermission(permission)) return null;

  const unsigned = isUnsignedBuild(permission);

  return (
    <div className="fixed top-4 right-4 z-[8500] w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-claude-border bg-claude-surface p-3 shadow-lg dark:border-claude-darkBorder dark:bg-claude-darkSurface">
      <div className="flex items-start gap-2">
        <VideoCameraIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-claude-text dark:text-claude-darkText">
            {t('screenRecording.noticeTitle')}
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-claude-textSecondary dark:text-claude-darkTextSecondary">
            {unsigned ? t('screenRecording.noticeBodyUnsigned') : t('screenRecording.noticeBody')}
          </p>

          {confirmingReset ? (
            <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
              <p className="text-[11px] leading-relaxed text-claude-text dark:text-claude-darkText">
                {t('screenRecording.resetExplain')}
              </p>
              <div className="mt-1.5 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onReset()}
                  className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {t('screenRecording.resetConfirm')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingReset(false)}
                  className="rounded-md border border-claude-border px-2 py-1 text-[11px] text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover disabled:opacity-50"
                >
                  {t('screenRecording.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {unsigned ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingReset(true)}
                  className="rounded-md bg-claude-accent px-2 py-1 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {t('screenRecording.resetPermission')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onRequest()}
                  className="rounded-md bg-claude-accent px-2 py-1 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {t('screenRecording.requestPermission')}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void onOpenSettings()}
                className="rounded-md border border-claude-border px-2 py-1 text-[11px] font-medium text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover disabled:opacity-50 dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
              >
                {t('screenRecording.openSettings')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void recheck()}
                className="rounded-md px-1.5 py-1 text-[11px] text-claude-textTertiary transition-colors hover:text-claude-text disabled:opacity-50 dark:text-claude-darkTextTertiary dark:hover:text-claude-darkText"
              >
                {t('screenRecording.recheck')}
              </button>
            </div>
          )}

          {/* 点过「申请授权」还是未授权 ⇒ 说明**为什么没反应**，避免用户反复点。 */}
          {!unsigned && triedRequesting && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
              {t('screenRecording.requestNoPromptHint')}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label={t('screenRecording.dismiss')}
          onClick={() => setDismissed(true)}
          className="shrink-0 rounded p-0.5 text-claude-textTertiary transition-colors hover:text-claude-text dark:text-claude-darkTextTertiary dark:hover:text-claude-darkText"
        >
          <XMarkIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
