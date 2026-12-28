/**
 * SettingsPanel/FeedbackTab.tsx —— **隐私与数据**（体验改进计划 + 本机匿名标识）
 *
 * 数据面：
 *   - `telemetry_status` / `telemetry_set_opt_in` / `telemetry_flush` / `telemetry_reset_identity`
 *     都是 sidecar 命令（见 `packages/clawdao/src/server/commands/telemetry.ts`）。
 *
 * ⭐ v1.0.34 / plan 121 —— 「我的问题」与「我的贡献」**搬去了「发现 › 反馈 › 我的」**
 *   （用户 2026-11-14 图3 批注：「mv 到「发现」-「反馈」页面」）
 *   ⇒ 这一页现在只剩**隐私与数据**两件事（那是设置，不是反馈）。
 *
 * ⚠️⚠️ 文案必须如实（v1.0.39 / P0-3 改写）：遥测**默认关闭（opt-in）**，
 *   必须在首启弹窗里同意、或在本页手动打开，才可能上报。
 *   ⇒ 本页也是**唯一的撤回入口**：关掉「功能使用统计」= 撤回同意
 *     （sidecar 侧 `consentVersion` 归零，上传器立即 `skipped: 'opt_out'`）。
 *   采集端点：limschain.com。本页显示的是 sidecar 的真实状态。
 */
import React, { useCallback, useEffect, useState } from 'react';

import { invoke } from '../../services/tauri';
import { showAppToast } from '../../services/toast';
// ⭐ 批注（2026-12-13 十八次）—— 老用户在这里补一次「同意并开启」：
//   在设置页就地读全文，不再依赖已删除的首启弹窗。
import { LegalDocumentDialog, type LegalDocumentKind } from '../legal/LegalDocumentDialog';

interface TelemetryStatus {
  /** ⭐ v1.0.37 / plan 161 —— 客户端标识（CID）；旧字段名 `installId` 已移除。 */
  clientId: string;
  alias: string;
  hasToken: boolean;
  uxOptIn: boolean;
  crashOptIn: boolean;
  linked: boolean;
  /** 已同意的政策版本号（0 = 未同意 / 已撤回）。v1.0.39 / P0-3。 */
  consentVersion?: number;
  /** sidecar 要求的政策版本号。 */
  consentVersionRequired?: number;
  /** 是否具备有效同意（= 是否可能上报）。 */
  hasConsent?: boolean;
  intervalMs?: number;
  lastFlushAt: string | null;
  lastError: string | null;
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        checked ? 'bg-claude-accent' : 'bg-claude-border'
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-all ${
          checked ? 'left-[22px]' : 'left-0.5'
        }`}
      />
    </button>
  );
}

export const FeedbackTab: React.FC = () => {
  const [status, setStatus] = useState<TelemetryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [legalKind, setLegalKind] = useState<LegalDocumentKind | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await invoke<TelemetryStatus>('telemetry_status');
      setStatus(next);
    } catch (error) {
      console.warn('[FeedbackTab] telemetry_status failed:', error);
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setOptIn = useCallback(async (key: 'uxOptIn' | 'crashOptIn', value: boolean) => {
    setBusy(true);
    try {
      // ⭐ 两个键**分别**写成字面量调用点：计算键 `{ [key]: value }` 在
      //   `command-arg-contract` 守卫里静态不可见 ⇒ 会被判成「前端没传这个键」。
      //   运行时语义不变（每次只设置一个开关）。
      if (key === 'uxOptIn') await invoke('telemetry_set_opt_in', { uxOptIn: value });
      else await invoke('telemetry_set_opt_in', { crashOptIn: value });
      await load();
      showAppToast(value ? '已开启' : '已关闭，不再采集该类数据');
    } catch (error) {
      showAppToast(`设置失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [load]);

  /**
   * ⭐ 批注（2026-12-13 十八次）—— 老用户的「同意并开启」：
   *   把「对当前政策版本的同意」+「两类开关」一次写完（sidecar 的 `setTelemetryConsent`
   *   同时写 `consentVersion` 与 `uxOptIn/crashOptIn`）⇒ 不会再出现「开关开着却被门禁拦」。
   */
  const agreeAndEnable = useCallback(async () => {
    setBusy(true);
    try {
      await invoke('telemetry_set_consent', { accepted: true });
      await load();
      showAppToast('已同意，体验改进计划已开启（可随时关闭）');
    } catch (error) {
      showAppToast(`同意失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [load]);

  const flushNow = useCallback(async () => {
    setBusy(true);
    try {
      const result = await invoke<{ sent?: number; skipped?: string }>('telemetry_flush');
      if (result?.skipped === 'opt_out') {
        showAppToast('体验改进计划已关闭，未上传', 'info');
      } else if (result?.skipped === 'not_due') {
        showAppToast('还没到上报时间（匿名 30 分钟 / 登录 10 分钟）', 'info');
      } else {
        showAppToast(`已上报 ${result?.sent ?? 0} 条`);
      }
      await load();
    } catch (error) {
      showAppToast(`上报失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [load]);

  const resetIdentity = useCallback(async () => {
    setBusy(true);
    try {
      await invoke('telemetry_reset_identity');
      await load();
      showAppToast('已生成新的匿名标识，旧数据不再关联');
    } catch (error) {
      showAppToast(`重置失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [load]);

  const intervalText = status?.linked ? '登录后 10 分钟' : '匿名 30 分钟';
  const lastFlush = status?.lastFlushAt
    ? new Date(status.lastFlushAt).toLocaleString()
    : '尚未上报';

  const needsConsent = Boolean(status) && status!.hasConsent === false;

  return (
    <div className="space-y-4" data-testid="feedback-tab">
      {/* ⭐ 批注（2026-12-13 十八次）—— 老用户补一次「同意并开启」：
          首启向导只对新用户生效，已经建过团队的人在这里表达对当前政策版本的同意。
          同意前遥测仍**一条都不上传**（默认关闭）。 */}
      {needsConsent && (
        <section
          className="rounded-lg border border-claude-accent/30 bg-claude-accent/[0.04] p-4"
          data-testid="telemetry-consent-cta"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-claude-text">同意并开启体验改进计划</h3>
              <p className="mt-1 text-xs leading-5 text-claude-textSecondary">
                你还没有同意当前版本（v{status?.consentVersionRequired ?? 0}）的隐私政策，
                所以现在<b>一条数据都不会上传</b>。同意后才会开启匿名的使用统计与崩溃诊断
                （不含聊天正文、提示词、文件内容、绝对路径）；也可以不点，本地功能全部照常可用。
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => { void agreeAndEnable(); }}
              className="rounded-lg bg-claude-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-claude-accent/90 disabled:opacity-50"
              data-testid="telemetry-consent-agree"
            >
              同意并开启
            </button>
            <button
              type="button"
              onClick={() => setLegalKind('terms')}
              className="rounded-lg border border-claude-border px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceHover"
              data-testid="telemetry-consent-open-terms"
            >
              查看《用户协议》
            </button>
            <button
              type="button"
              onClick={() => setLegalKind('privacy')}
              className="rounded-lg border border-claude-border px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceHover"
              data-testid="telemetry-consent-open-privacy"
            >
              查看《隐私政策》
            </button>
          </div>
        </section>
      )}

      {/* 体验改进计划 */}
      <section className="rounded-lg border border-claude-border bg-claude-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-claude-text">体验改进计划</h3>
            <p className="mt-1 text-xs leading-5 text-claude-textSecondary">
              <b>默认关闭</b>，需要你在这里打开（或在首启向导创建团队时勾选）才会采集。崩溃诊断与功能使用统计
              只用于定位问题、改进产品；<b>不含聊天正文、文件内容、提示词、绝对路径</b>。
            </p>
          </div>
          <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] ${
            status?.uxOptIn ?? false
              ? 'bg-emerald-500/10 text-emerald-600'
              : 'bg-claude-surfaceInset text-claude-textSecondary'
          }`}>
            {status?.uxOptIn ?? false ? '已开启' : '已关闭'}
          </span>
        </div>

        <div className="mt-3 divide-y divide-claude-border/60">
          <div className="flex items-start justify-between gap-4 py-3">
            <div>
              <div className="text-sm text-claude-text">崩溃与错误诊断</div>
              <div className="mt-0.5 text-xs leading-5 text-claude-textSecondary">
                崩溃时上传脱敏堆栈、版本、平台与运行状态；原始崩溃数据不公开。
              </div>
            </div>
            <Toggle
              label="崩溃与错误诊断"
              checked={status?.crashOptIn ?? false}
              onChange={value => { void setOptIn('crashOptIn', value); }}
            />
          </div>
          <div className="flex items-start justify-between gap-4 py-3">
            <div>
              <div className="text-sm text-claude-text">功能使用统计</div>
              <div className="mt-0.5 text-xs leading-5 text-claude-textSecondary">
                页面停留、功能点击、会话数量等聚合指标；只用于判断哪些功能真的有人用。
              </div>
            </div>
            <Toggle
              label="功能使用统计"
              checked={status?.uxOptIn ?? false}
              onChange={value => { void setOptIn('uxOptIn', value); }}
            />
          </div>
        </div>

        <div className="mt-3 grid gap-2 rounded-lg bg-claude-surfaceInset p-3 text-xs text-claude-textSecondary sm:grid-cols-3">
          <div><div className="text-[11px]">上报节奏</div><div className="mt-0.5 text-claude-text">{intervalText}</div></div>
          <div><div className="text-[11px]">上次上报</div><div className="mt-0.5 text-claude-text">{lastFlush}</div></div>
          <div><div className="text-[11px]">上报令牌</div><div className="mt-0.5 text-claude-text">{status?.hasToken ? '已签发' : '未签发'}</div></div>
        </div>

        {status?.lastError && (
          <div className="mt-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            最近一次上报失败：{status.lastError}
          </div>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => { void flushNow(); }}
            className="rounded-lg border border-claude-border px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceHover disabled:opacity-50"
          >
            立即上报
          </button>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => { void load(); }}
            className="rounded-lg border border-claude-border px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceHover disabled:opacity-50"
          >
            刷新状态
          </button>
        </div>
        <p className="mt-2 text-[11px] leading-5 text-claude-textTertiary">
          说明：采集端点 limschain.com。<b>默认关闭</b>——未同意时上传器直接跳过（一条都不发）。
          关闭「功能使用统计」即<b>撤回同意</b>，立即停止采集与上传，且不会补传关闭期间的数据。
          关闭期间本地审计仍在写（本机文件，30 天自动清理）。
          协议全文：
          <button
            type="button"
            onClick={() => setLegalKind('terms')}
            className="mx-0.5 underline underline-offset-2 hover:text-claude-accent"
            data-testid="telemetry-open-terms"
          >
            《用户协议》
          </button>
          <button
            type="button"
            onClick={() => setLegalKind('privacy')}
            className="mx-0.5 underline underline-offset-2 hover:text-claude-accent"
            data-testid="telemetry-open-privacy"
          >
            《隐私政策》
          </button>
          当前同意状态：{status?.hasConsent
            ? `已同意 v${status?.consentVersion ?? 0}`
            : `未同意（要求 v${status?.consentVersionRequired ?? 0}）`}。
        </p>
      </section>

      {/* 匿名标识 */}
      <section className="rounded-lg border border-claude-border bg-claude-surface p-4">
        <h3 className="text-sm font-semibold text-claude-text">本机匿名标识</h3>
        <p className="mt-1 text-xs leading-5 text-claude-textSecondary">
          随机 UUID，不采集硬件指纹；登录后只关联之后的数据，历史匿名数据不追溯。
        </p>
        <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2">
            <div className="text-[11px] text-claude-textSecondary">CID</div>
            <div className="mt-0.5 break-all font-mono text-claude-text">{status?.clientId ?? '—'}</div>
          </div>
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2">
            <div className="text-[11px] text-claude-textSecondary">公开匿名别名</div>
            <div className="mt-0.5 font-mono text-claude-text">
              {status?.alias ? `匿名用户 #${status.alias}` : '—'}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={busy || loading}
          onClick={() => { void resetIdentity(); }}
          className="mt-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-1.5 text-xs text-red-500 hover:bg-red-500/10 disabled:opacity-50"
        >
          重置匿名标识
        </button>
      </section>

      {legalKind && (
        <LegalDocumentDialog kind={legalKind} onClose={() => setLegalKind(null)} />
      )}
    </div>
  );
};

export default FeedbackTab;
