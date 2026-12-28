/**
 * ResetStateDialog — v1.0.31-pi §10 三档 reset 对话框.
 *
 * 触发「重置应用」入口后弹出. 三档 radio:
 *   L1 reset_app_state     — 清 settings.json 的 workspace/recents/bindings 类 key
 *   L2 reset_workspace     — L1 + 删 ~/ClawDao/{sessions,memories,knowledge,...}
 *                            + 删 legacy ~/.clawdao/sessions/(防迁移复活)
 *   L3 purge_workspace     — L2 + 删 ~/ClawDao/{skills,services,employees} + 墓碑候选清单
 *
 * 边界(doc 28 §10):
 *   - ~/.clawdao/ 永不被删 (凭据 + runtimes,用户得手动重装)
 *   - ~/ClawDao/<project-name>/ 永不被删 (用户内容,走 DeleteProjectDialog)
 *   - UI 偏好 (theme/density/locale) 不动
 *
 * ponytail: 二次确认 + L3 需输入 PURGE 字样防误点. 流程单一 callbacks:
 *   onResolve({ level, clearedKeys, clearedPaths, retainedPaths, tombstonedPaths })
 * 父组件负责后续同步 Redux/Tauri Store (L1 清 keys 是 Rust 端记的,FE 端
 * 把对应的 slice store 也清掉).
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { invoke } from '../services/tauri';
import { Store } from '@tauri-apps/plugin-store';
import { PERSIST_KEY as CEO_CHAT_PERSIST_KEY } from '../store/slices/ceoChat.slice';

interface ResetStateResult {
  level: number;
  reset_at: string;
  cleared_keys: string[];
  cleared_db_tables: string[];
  cleared_paths: string[];
  retained_paths: string[];
  tombstoned_paths: string[];
}

interface ResetStateDialogProps {
  open: boolean;
  onResolve: (result: ResetStateResult | { cancelled: true }) => void;
}

// These mirror `apps/desktop/src-tauri/src/core/reset.rs` L1_STORE_KEYS.
// Duplicated here because the renderer doesn't read Rust constants;
// keeping a single comment-pointer so future drift is greppable.
const L1_STORE_KEYS: readonly string[] = [
  'workspaceRoot',
  'projectCwd',
  'projectRecents',
  'sessionProjects',
  'sessionPins',
  'sessionEmployeeBindings',
];

// ponytail: bullet + summary text is hardcoded zh-CN, NOT driven by
// i18n keys. The previous version used `t(key, '')` and silently
// rendered empty when the keys weren't registered — see reset
// screenshot 2026-07-22 (all three levels showed empty bullets).
// These strings are power-user-facing and rarely change; safe to keep
// zh-CN inline. Bump a key only when the level scope changes.
const LEVELS = [
  {
    level: 1,
    title: 'Level 1 — 清理应用状态',
    summary: '清 settings.json 中 6 个缓存键 + SQLite 4 张运行时表,影响 sidebar 默认路径、最近项目、会话 pin 列表、日志和遥测。',
    bullets: [
      'workspaceRoot — sidebar 根路径',
      'projectCwd / projectRecents — 当前活跃项目 + 最近列表',
      'sessionProjects / sessionPins / sessionEmployeeBindings — 会话到项目的映射',
      'DB 表:logs / telemetry / memories / instances — 全部行 DELETE',
      '保留:凭据 (auth.json / token)、用户项目目录、UI 偏好',
    ],
    destructive: false,
  },
  {
    level: 2,
    title: 'Level 2 — 清理 ClawDao 工作区',
    // ⭐ v1.0.39 / plan 184 D4：空间根改成 ~/ClawDao/workspace 之后，L2 **不再**触及
    //   空间内容（`L2_USER_DATA_SUBDIRS` 里没有 `workspace`）。
    //   文案必须如实说清「空间不动」，否则用户会以为重置会清知识库。
    summary: 'L1 全部 + 删除 ~/ClawDao/ 下的会话、记忆、旧知识库目录与工具产物。',
    bullets: [
      'sessions / memories / knowledge — 全部会话 JSONL + 长期记忆 + 旧 RAG 目录',
      'review / scratch / archived / final — 评估流程中间产物',
      'images / voices / videos / agents — 工具生成的资源',
      '保留:空间（~/ClawDao/workspace）、skills / services / employees / 用户项目目录 + 凭据',
    ],
    destructive: false,
  },
  {
    level: 3,
    title: 'Level 3 — 清空用户可定制资产',
    summary: 'L1 + L2 全做 + 删 ~/ClawDao/skills/、~/ClawDao/services/ 和 ~/ClawDao/employees/（用户自加的 SKILL.md、第三方服务清单、员工名册与员工工作区）+ 返回项目墓碑候选清单。',
    bullets: [
      'skills — 删全部 SKILL.md 自演化产物',
      'services — 删 runtime-loaded 服务清单 (.json)',
      'employees — 删员工名册与员工工作区（2026-08-26 起纳入 L3）',
      '墓碑候选:检测 .clawdao/project.json 的项目 — FE 端走 projectStore.loadDeletedPaths()',
      '风险:已配置依赖这些 skill/service/employee 的项目需重建配置',
    ],
    destructive: true,
  },
] as const;

export const ResetStateDialog: React.FC<ResetStateDialogProps> = ({ open, onResolve }) => {
  const { t } = useTranslation();
  const [level, setLevel] = useState<number>(1);
  const [confirmText, setConfirmText] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResetStateResult | null>(null);
  const [restarting, setRestarting] = useState<boolean>(false);

  useEffect(() => {
    if (!open) {
      setLevel(1);
      setConfirmText('');
      setSubmitting(false);
      setError(null);
      setResult(null);
    }
  }, [open]);

  if (!open) return null;

  // L3 requires typing PURGE to enable the button (防误点).
  const isL3 = level === 3;
  const canConfirm = !isL3 || confirmText.trim() === 'PURGE';

  const handleConfirm = async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await invoke<ResetStateResult>('reset_app_state', { level });
      // Rust cleared the L1 keys from settings.json. From the FE
      // perspective, also best-effort drop them from the in-memory
      // Redux + slice caches that shadow them — the next reload
      // re-reads from store so this is just an in-session nicety.
      // We don't have a single `purgeStoreFields` helper yet; doing
      // it here would couple this dialog to many slices. Out of
      // scope for v1; users get clean keys on next reload.
      // REFACTOR: when a real `resetSliceState` action lands, dispatch it here.
      try {
        const store = await Store.load('settings.json');
        for (const k of L1_STORE_KEYS) {
          await store.delete(k);
        }
        await store.save();
      } catch {
        // Store may not be available in some envs (test, web) —
        // non-fatal since the Rust side already cleared on disk.
      }
      // CEO chat 的持久态在 localStorage，属于应用状态，随重置一并清掉。
      try {
        localStorage.removeItem(CEO_CHAT_PERSIST_KEY);
      } catch {
        // localStorage 在某些环境（web/test）不可用——非致命。
      }
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  // 后处理:成功后父级 Redux + Toast 通知. 这里只把结果返上去.
  if (result) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
        <div className="bg-claude-surface rounded-lg shadow-xl p-6 max-w-lg w-full mx-4">
          <h3 className="text-lg font-semibold mb-3 text-claude-text">
            {t('reset.success.title', '已重置 (Level {{level}})', { level: result.level })}
          </h3>
          <div className="text-sm text-claude-textMuted space-y-2 max-h-72 overflow-auto">
            {result.cleared_keys.length > 0 && (
              <div>
                <div className="font-medium text-claude-text mb-1">
                  {t('reset.clearedKeys', '已清理 Settings 项 ({{n}})', {
                    n: result.cleared_keys.length,
                  })}
                </div>
                <ul className="list-disc list-inside text-xs">
                  {result.cleared_keys.map((k) => (
                    <li key={k}>{k}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.cleared_db_tables && result.cleared_db_tables.length > 0 && (
              <div>
                <div className="font-medium text-claude-text mb-1">
                  {t('reset.clearedDbTables', '已清理 DB 表 ({{n}})', {
                    n: result.cleared_db_tables.length,
                  })}
                </div>
                <ul className="list-disc list-inside text-xs font-mono">
                  {result.cleared_db_tables.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.cleared_paths.length > 0 && (
              <div>
                <div className="font-medium text-claude-text mb-1">
                  {t('reset.clearedPaths', '已清理目录 ({{n}})', {
                    n: result.cleared_paths.length,
                  })}
                </div>
                <ul className="list-disc list-inside text-xs font-mono">
                  {result.cleared_paths.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.retained_paths.length > 0 && (
              <div>
                <div className="font-medium text-claude-text mb-1">
                  {t('reset.retainedPaths', '保留路径 ({{n}})', {
                    n: result.retained_paths.length,
                  })}
                </div>
                <ul className="list-disc list-inside text-xs font-mono">
                  {result.retained_paths.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.tombstoned_paths.length > 0 && (
              <div>
                <div className="font-medium text-claude-text mb-1">
                  {t('reset.tombstonedPaths', '建议墓碑 ({{n}})', {
                    n: result.tombstoned_paths.length,
                  })}
                </div>
                <ul className="list-disc list-inside text-xs font-mono">
                  {result.tombstoned_paths.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <p className="text-xs text-claude-textMuted mt-3">
            {t('reset.restartHint', '重启应用后所有内存中的旧状态（界面缓存、CEO chat、后台服务）才会彻底清空。')}
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <button
              onClick={() => onResolve(result)}
              className="px-4 py-2 rounded border border-claude-border bg-claude-surfaceInset hover:bg-claude-border text-claude-text"
            >
              {t('common.close', '关闭')}
            </button>
            <button
              onClick={() => {
                setRestarting(true);
                // Rust 端 app.restart() 不会返回——应用直接重启。
                invoke('restart_app').catch(() => setRestarting(false));
              }}
              disabled={restarting}
              className="px-4 py-2 rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
              data-testid="reset-restart-app"
            >
              {restarting
                ? t('reset.restarting', '重启中...')
                : t('reset.restartNow', '立即重启')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-claude-surface rounded-lg shadow-xl p-6 max-w-lg w-full mx-4 max-h-[80vh] overflow-auto">
        <div className="flex items-start gap-3 mb-4">
          <ExclamationTriangleIcon className="w-6 h-6 text-claude-warning shrink-0 mt-1" />
          <div>
            <h3 className="text-lg font-semibold text-claude-text">
              {t('reset.title', '重置应用状态')}
            </h3>
            <p className="text-sm text-claude-textMuted mt-1">
              {t(
                'reset.subtitle',
                '选择要执行的清理级别。此操作不可撤销。凭据、用户项目目录、UI 偏好不会被删除。',
              )}
            </p>
          </div>
        </div>

        <div className="space-y-3 mb-4">
          {LEVELS.map((opt) => {
            const checked = level === opt.level;
            return (
              <label
                key={opt.level}
                className={`block border rounded-lg p-3 cursor-pointer transition-colors ${
                  checked
                    ? 'border-claude-accent bg-claude-accent/10'
                    : 'border-claude-border hover:border-claude-accent'
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="reset-level"
                    value={opt.level}
                    checked={checked}
                    onChange={() => {
                      setLevel(opt.level);
                      setConfirmText('');
                    }}
                    disabled={submitting}
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <div className="font-medium text-claude-text">
                      {opt.title}{' '}
                      {opt.destructive && (
                        <span className="text-claude-warning text-xs ml-1">
                          ({t('reset.destructive', '危险操作')})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-claude-textMuted mt-1">
                      {opt.summary}
                    </div>
                    <ul className="text-xs text-claude-textMuted list-disc list-inside mt-1">
                      {opt.bullets.map((b: string) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        {isL3 && (
          <div className="mb-4">
            <label className="block text-sm font-medium text-claude-text mb-1">
              {t('reset.confirmL3Prompt', '输入 PURGE 以确认 Level 3:')}
            </label>
            <input
              type="text"
              autoFocus
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              disabled={submitting}
              placeholder="PURGE"
              className="w-full px-3 py-2 rounded border border-claude-border bg-claude-surfaceInset text-claude-text font-mono"
              data-testid="reset-confirm-input"
            />
          </div>
        )}

        {error && (
          <div className="text-sm text-claude-error mb-3 p-2 bg-claude-errorSoft rounded">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-3 mt-2">
          <button
            onClick={() => onResolve({ cancelled: true })}
            disabled={submitting}
            className="px-4 py-2 rounded border border-claude-border bg-claude-surfaceInset hover:bg-claude-border text-claude-text font-medium"
          >
            {t('common.cancel', '取消')}
          </button>
          {/* ponytail: 确认按钮以前用 `bg-claude-error` 红色,在 40% 黑色 overlay 下
              跟 DataTab 里"重置所有设置"卡片视觉撞色,而且 disabled:opacity-40 让
              L3 输错 PURGE 时的灰态完全看不出是按钮。改成蓝 accent 作主调,L3
              真正可以点的时候才升级为红色 — 这样 L1/L2 默认态有清晰可点的反馈,
              L3 用红色传递高风险语义。 */}
          <button
            onClick={handleConfirm}
            disabled={!canConfirm || submitting}
            className={`px-5 py-2 rounded font-semibold text-white border-2 transition-colors ${
              canConfirm && isL3
                ? 'bg-claude-error border-red-700 hover:bg-red-700'
                : canConfirm
                  ? 'bg-claude-accent border-claude-accentHover hover:bg-claude-accentHover'
                  : 'bg-claude-surfaceInset border-claude-border text-claude-textMuted cursor-not-allowed'
            }`}
          >
            {submitting
              ? t('reset.executing', '执行中...')
              : t('reset.confirm', '确认重置')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ResetStateDialog;
