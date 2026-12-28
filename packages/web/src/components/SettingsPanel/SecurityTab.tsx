/**
 * v1.0.26 — 安全设置 tab（plan 32 §10.1 / Stage A A-3）。
 *
 * 展示 + 编辑：
 *   * 三档模式 radio（Trusted / Review / Restricted）
 *   * 密钥掩码开关
 *   * 当前模式生效的默认策略（命令 / 文件 / 网络）只读列表
 *   * 自定义规则列表（增删改）
 *   * 恢复默认按钮
 *
 * @module components/SettingsPanel/SecurityTab
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  addCustomRule,
  removeCustomRule,
  resetToDefaults,
  selectSecurityMode,
  setMode,
  setSecretMaskEnabled,
} from '../../store/slices/securitySlice';
import { DEFAULT_FILE_POLICY, DEFAULT_POLICIES } from '../../services/security';
import {
  getScreenRecordingPermission,
  isUnsignedBuild,
  openScreenRecordingSettings,
  requestScreenRecordingPermission,
  resetScreenRecordingPermission,
  type ScreenRecordingPermission,
} from '../../services/screenRecording';
import { AuditLogPanel } from '../SecurityDialog/AuditLogPanel';
import type {
  FilePolicyConfig,
  RuleDecision,
  RuleTarget,
  SecurityMode,
  SecurityRule,
} from '@clawdao/shared-types';

const MODE_OPTIONS: ReadonlyArray<{
  value: SecurityMode;
  label: string;
  hint: string;
}> = [
  { value: 'trusted', label: 'Trusted', hint: '完全信任，无安全检查' },
  { value: 'review', label: 'Review', hint: '危险操作需要审批（推荐）' },
  { value: 'restricted', label: 'Restricted', hint: '严格限制，禁止危险操作' },
];

const DECISION_LABEL: Record<RuleDecision, string> = {
  allow: '放行',
  prompt: '询问',
  forbidden: '阻止',
};

const TARGET_LABEL: Record<RuleTarget, string> = {
  command: '命令',
  file_write: '文件写',
  file_read: '文件读',
  network: '网络',
};

function RuleRow({
  rule,
  onRemove,
  removable,
}: {
  rule: SecurityRule;
  onRemove?: (id: string) => void;
  removable?: boolean;
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 text-xs border-t border-claude-border first:border-t-0">
      <span className="w-16 text-claude-textTertiary">{TARGET_LABEL[rule.target]}</span>
      <code className="flex-1 min-w-0 truncate font-mono text-claude-text">{rule.pattern}{rule.method ? ` [${rule.method}]` : ''}</code>
      <span
        className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
          rule.decision === 'forbidden'
            ? 'bg-red-500/20 text-red-600'
            : rule.decision === 'prompt'
              ? 'bg-amber-500/20 text-amber-600'
              : 'bg-green-500/20 text-green-600'
        }`}
      >
        {DECISION_LABEL[rule.decision]}
      </span>
      <span className="text-[10px] text-claude-textTertiary flex-1 truncate">{rule.justification}</span>
      {removable && onRemove && (
        <button
          onClick={() => onRemove(rule.id)}
          className="px-1.5 py-0.5 text-[10px] rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
        >
          删除
        </button>
      )}
    </div>
  );
}

function FilePolicySummary({ config }: { config: FilePolicyConfig }) {
  return (
    <div className="space-y-2 text-xs">
      <div>
        <span className="text-claude-textTertiary">允许写入：</span>
        <span className="text-claude-text font-mono">{config.allowedPaths.join(', ') || '(无)'}</span>
      </div>
      <div>
        <span className="text-claude-textTertiary">禁止写入：</span>
        <span className="text-red-600 font-mono">{config.forbiddenPaths.join(', ') || '(无)'}</span>
      </div>
      <div>
        <span className="text-claude-textTertiary">需要审批：</span>
        <span className="text-amber-600 font-mono">{config.needsApproval.join(', ') || '(无)'}</span>
      </div>
    </div>
  );
}

/**
 * 「屏幕录制」权限行 —— macOS 专属能力的管理入口。
 *
 * ⚠️ 为什么这里要**显式**给一个入口（2026-11-03 真机事故，plan 088）：
 *   用户用 OpenScreen 做短片制作时提示条反复出现，**反复授权也不成功**。
 *   真机 tccd 取证结论：屏幕录制授权绑定在**代码签名**上 ——
 *   系统里那条记录是 Developer ID 版本写的，而日常跑的是 ad-hoc 构建
 *   ⇒ 勾选也不会生效；且 macOS 15+ 不再允许应用主动弹窗。
 *   ⇒ 这一行必须同时给出 ①权限状态 ②**当前构建签名** ③对应的出口。
 *
 * ⭐ 状态徽章用 i18n 而不是 Rust 返回的 `detail` ——
 *   `detail` 是中文硬编码（给 CLI / 诊断用），直接展示会锁死语言。
 */
function ScreenRecordingSection() {
  const { t } = useTranslation();
  const [permission, setPermission] = useState<ScreenRecordingPermission | null>(null);
  const [probed, setProbed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 「重置授权」二次确认（破坏性操作）。 */
  const [confirmingReset, setConfirmingReset] = useState(false);

  const probe = useCallback(async () => {
    const next = await getScreenRecordingPermission();
    setPermission(next);
    setProbed(true);
  }, []);

  useEffect(() => {
    void probe();
  }, [probe]);

  // 用户可能刚在「系统设置 → 隐私与安全性 → 屏幕录制」里点完开关
  // ⇒ 窗口重新获得焦点时复探一次，避免状态显示过期。
  useEffect(() => {
    const onFocus = () => void probe();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [probe]);

  const status = permission?.status ?? 'unknown';
  const unsigned = isUnsignedBuild(permission);

  const badge = (() => {
    if (!probed) return null;
    const map = {
      granted: { text: t('screenRecording.statusGranted'), cls: 'bg-green-500/20 text-green-600' },
      notGranted: {
        text: t('screenRecording.statusNotGranted'),
        cls: 'bg-amber-500/20 text-amber-600',
      },
      unsupported: {
        text: t('screenRecording.statusUnsupported'),
        cls: 'bg-claude-border/40 text-claude-textTertiary',
      },
      unknown: {
        text: t('screenRecording.statusUnknown'),
        cls: 'bg-claude-border/40 text-claude-textTertiary',
      },
    } as const;
    const item = map[status];
    return (
      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${item.cls}`}>
        {item.text}
      </span>
    );
  })();

  const hint = (() => {
    if (!probed) return null;
    if (status === 'granted') return t('screenRecording.settingsHintGranted');
    if (status === 'unsupported') return t('screenRecording.settingsHintUnsupported');
    if (status === 'notGranted') {
      return unsigned
        ? t('screenRecording.settingsHintUnsigned')
        : t('screenRecording.settingsHintNotGranted');
    }
    return t('screenRecording.settingsDescription');
  })();

  const onRequest = async () => {
    setBusy(true);
    try {
      const next = await requestScreenRecordingPermission();
      if (next) setPermission(next);
    } finally {
      setBusy(false);
    }
  };

  const onReset = async () => {
    setBusy(true);
    try {
      const next = await resetScreenRecordingPermission();
      if (next) setPermission(next);
      setConfirmingReset(false);
    } finally {
      setBusy(false);
    }
  };

  const onOpenSettings = async () => {
    setBusy(true);
    try {
      await openScreenRecordingSettings();
    } finally {
      setBusy(false);
    }
  };

  // 非 macOS 平台没有这个概念 ⇒ 整个入口不出现（而不是给一个永远点不动的按钮）。
  if (probed && status === 'unsupported') return null;

  return (
    <section>
      <h3 className="text-sm font-semibold text-claude-text mb-2">
        {t('screenRecording.settingsLabel')}
      </h3>
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <div className="flex items-center gap-2">
          <span className="text-xs text-claude-text">
            {t('screenRecording.settingsLabel')}
          </span>
          {badge}
        </div>
        {/* 当前构建签名 —— 「勾选能不能生效」取决于它（plan 088）。 */}
        {permission?.signing && (
          <div className="mt-1 text-[11px] text-claude-textTertiary">
            {t('screenRecording.signingLabel')}：
            {permission.signing.signed
              ? t('screenRecording.signingDeveloperId', {
                  team: permission.signing.teamId ?? 'Developer ID',
                })
              : t('screenRecording.signingAdhoc')}
          </div>
        )}
        <p className="mt-1 text-[11px] leading-relaxed text-claude-textSecondary">
          {hint}
        </p>
        {confirmingReset ? (
          <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
            <p className="text-[11px] leading-relaxed text-claude-text">
              {t('screenRecording.resetExplain')}
            </p>
            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onReset()}
                className="px-2 py-1 text-xs rounded bg-red-600 text-white hover:bg-red-600/90 disabled:opacity-50"
              >
                {t('screenRecording.resetConfirm')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingReset(false)}
                className="px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 disabled:opacity-50"
              >
                {t('screenRecording.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {/* ad-hoc 构建上「申请授权」是空操作 ⇒ 不给这个按钮，改给自救路径。 */}
            {unsigned ? (
              <button
                type="button"
                disabled={busy || status === 'granted'}
                onClick={() => setConfirmingReset(true)}
                className="px-2 py-1 text-xs rounded bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-50"
              >
                {t('screenRecording.resetPermission')}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || status === 'granted'}
                onClick={() => void onRequest()}
                className="px-2 py-1 text-xs rounded bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-50"
              >
                {t('screenRecording.requestPermission')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void onOpenSettings()}
              className="px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 disabled:opacity-50"
            >
              {t('screenRecording.openSettings')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void probe()}
              className="px-2 py-1 text-xs rounded text-claude-textTertiary hover:text-claude-text disabled:opacity-50"
            >
              {t('screenRecording.recheck')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export const SecurityTab: React.FC = () => {
  const dispatch = useAppDispatch();
  const mode = useAppSelector(selectSecurityMode);
  const secretMaskEnabled = useAppSelector((s) => {
    const sec = (s as { security?: { secretMaskEnabled: boolean } }).security;
    return sec?.secretMaskEnabled ?? true;
  });
  const customRules = useAppSelector((s) => {
    const sec = (s as { security?: { customRules: SecurityRule[] } }).security;
    return sec?.customRules ?? [];
  });

  const [newPattern, setNewPattern] = useState('');
  const [newTarget, setNewTarget] = useState<RuleTarget>('command');
  const [newDecision, setNewDecision] = useState<RuleDecision>('prompt');

  const defaultRules = useMemo(() => DEFAULT_POLICIES[mode], [mode]);
  const filePolicy = useMemo(() => DEFAULT_FILE_POLICY[mode], [mode]);

  const handleAdd = () => {
    const pattern = newPattern.trim();
    if (!pattern) return;
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    dispatch(
      addCustomRule({
        id,
        target: newTarget,
        pattern,
        decision: newDecision,
        justification: '自定义规则',
        enabled: true,
      }),
    );
    setNewPattern('');
  };

  return (
    <div className="space-y-6">
      <p className="text-xs text-claude-textSecondary">
        三档安全模式控制数字员工的 Bash / 文件 / 网络操作行为。Review 档推荐日常使用。
      </p>

      <section>
        <h3 className="text-sm font-semibold text-claude-text mb-2">全局安全模式</h3>
        <div className="space-y-2">
          {MODE_OPTIONS.map((opt) => (
            <label
              key={opt.value}
              className={`flex items-start gap-2 px-3 py-2 rounded border cursor-pointer ${
                mode === opt.value
                  ? 'border-claude-accent bg-claude-accent/5'
                  : 'border-claude-border hover:bg-claude-surfaceInset'
              }`}
            >
              <input
                type="radio"
                name="security-mode"
                value={opt.value}
                checked={mode === opt.value}
                onChange={() => dispatch(setMode(opt.value))}
                className="mt-1"
              />
              <div>
                <div className="text-sm text-claude-text">{opt.label}</div>
                <div className="text-[11px] text-claude-textSecondary">{opt.hint}</div>
              </div>
            </label>
          ))}
        </div>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-claude-text mb-2">密钥/敏感信息</h3>
        <label className="flex items-center gap-2 px-3 py-2 rounded border border-claude-border cursor-pointer">
          <input
            type="checkbox"
            checked={secretMaskEnabled}
            onChange={(e) => dispatch(setSecretMaskEnabled(e.target.checked))}
          />
          <span className="text-sm text-claude-text">掩码显示密钥（API Key / Token / 密码）</span>
        </label>
      </section>

      <ScreenRecordingSection />

      <section>
        <h3 className="text-sm font-semibold text-claude-text mb-2">
          当前模式默认策略（命令 / 文件 / 网络）
        </h3>
        <div className="rounded-lg border border-claude-border bg-claude-surface">
          <div className="px-3 py-2 text-xs font-medium text-claude-textSecondary bg-claude-surfaceInset rounded-t-lg">
            命令 / 网络策略（{defaultRules.length} 条）
          </div>
          {defaultRules.length === 0 ? (
            <div className="p-3 text-xs text-claude-textSecondary">当前模式无默认策略。</div>
          ) : (
            defaultRules.map((rule) => <RuleRow key={rule.id} rule={rule} />)
          )}
        </div>
        <div className="mt-3 rounded-lg border border-claude-border bg-claude-surface p-3">
          <div className="text-xs font-medium text-claude-textSecondary mb-2">文件写入策略</div>
          <FilePolicySummary config={filePolicy} />
        </div>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-claude-text mb-2">
          自定义规则（{customRules.length} 条）
        </h3>
        <div className="rounded-lg border border-claude-border bg-claude-surface">
          {customRules.length === 0 ? (
            <div className="p-3 text-xs text-claude-textSecondary">还没有自定义规则。</div>
          ) : (
            customRules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                removable
                onRemove={(id) => dispatch(removeCustomRule(id))}
              />
            ))
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border border-dashed border-claude-border">
          <span className="text-xs text-claude-textSecondary">新增：</span>
          <select
            value={newTarget}
            onChange={(e) => setNewTarget(e.target.value as RuleTarget)}
            className="px-2 py-1 text-xs rounded border border-claude-border bg-claude-bg text-claude-text"
          >
            <option value="command">命令</option>
            <option value="file_write">文件写</option>
            <option value="network">网络</option>
          </select>
          <input
            type="text"
            value={newPattern}
            onChange={(e) => setNewPattern(e.target.value)}
            placeholder="匹配模式（如 rm -rf 或 https://*.example.com）"
            className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-claude-border bg-claude-bg text-claude-text font-mono"
          />
          <select
            value={newDecision}
            onChange={(e) => setNewDecision(e.target.value as RuleDecision)}
            className="px-2 py-1 text-xs rounded border border-claude-border bg-claude-bg text-claude-text"
          >
            <option value="allow">放行</option>
            <option value="prompt">询问</option>
            <option value="forbidden">阻止</option>
          </select>
          <button
            onClick={handleAdd}
            className="px-2 py-1 text-xs rounded bg-claude-accent text-white hover:bg-claude-accent/90"
          >
            添加
          </button>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          onClick={() => dispatch(resetToDefaults())}
          className="px-3 py-1.5 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
        >
          恢复默认
        </button>
      </div>

      <section>
        <AuditLogPanel />
      </section>
    </div>
  );
};
