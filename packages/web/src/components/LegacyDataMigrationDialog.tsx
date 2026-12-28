/**
 * LegacyDataMigrationDialog — Plan 28 Stage 6.
 *
 * One-time prompt shown when a user upgrading from a pre-1.0.31 install
 * is detected: `~/.clawdao/` has user data (sessions / memories /
 * knowledge / skills / services / employees / voices / videos / images)
 * but the new `~/ClawDao/` layout doesn't exist yet.
 *
 * Decisions the user can make:
 *   - Migrate: move all user-data subdirs into `~/ClawDao/`
 *              (system config like `auth.json` / `runtimes/` / `logs/`
 *              stays in `~/.clawdao/`).
 *   - Skip:    leave everything where it is. App falls back to
 *              reading from `~/.clawdao/...` via `CLAWDAO_HOME`
 *              (future work — for now Skip just dismisses the
 *              prompt; legacy paths are reached through env).
 *   - Cancel:  do nothing and stay on the old layout. The app will
 *              keep reading from `~/.clawdao/` because the new
 *              home wasn't created.
 *
 * Failures during the move are reported per-subdir. The dialog shows
 * the partial result instead of crashing — a half-moved layout is
 * easier to clean up by hand than a fully-failed one.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@/services/tauri';
import {
  ArrowRightCircleIcon,
  ExclamationTriangleIcon,
  FolderOpenIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline';

interface LegacyDataReport {
  legacy_dir: string;
  target_dir: string;
  user_data_entries: string[];
  system_config_entries: string[];
  needs_migration: boolean;
}

interface MigrationResult {
  moved: string[];
  failed: Array<{ subdir: string; reason: string }>;
  skipped: string[];
}

interface Props {
  /** Initial report from the Rust `detect_legacy_data` call. */
  report: LegacyDataReport;
  /** User clicked Migrate / Skip — hide the dialog and resolve the result. */
  onResolve: (result: { migrated: boolean; error?: string }) => void;
}

const LegacyDataMigrationDialog: React.FC<Props> = ({ report, onResolve }) => {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<MigrationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reset local state whenever a new report comes in (e.g. after
  // the user re-runs detection from settings).
  useEffect(() => {
    setResult(null);
    setError(null);
    setRunning(false);
  }, [report.legacy_dir]);

  const runMigration = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await invoke<MigrationResult>('perform_legacy_migration');
      setResult(res);
      // v1.0.31-pi — once data has moved from `~/.clawdao/` to
      // `~/ClawDao/`, retarget the sidebar's persisted root so the
      // next reload doesn't keep pointing at the empty legacy dir.
      // Best-effort: a Store write failure just means the user has
      // to re-pick the directory through the FileManager picker; the
      // migration itself already succeeded.
      if (res.failed.length === 0) {
        try {
          // ⭐ plan 166 W0-8 —— 空间根的真值在 sidecar（`space_settings`）。
          //   以前这里写 Tauri `settings.json` 的 `workspaceRoot`；改成写 sidecar，
          //   否则用户已经配置过空间根时（sidecar 有行）这个 retarget 会被忽略。
          const { setSpaceRoot } = await import('../services/space/spaceRoot');
          await setSpaceRoot('~/ClawDao');
        } catch {
          // sidecar 不可用 / 写失败 —— 非致命：迁移本身已经成功，
          // 用户可以稍后在空间页重新选目录。
        }
      }
      onResolve({
        migrated: res.failed.length === 0,
        error: res.failed.length > 0
          ? res.failed.map((f) => `${f.subdir}: ${f.reason}`).join('\n')
          : undefined,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      onResolve({ migrated: false, error: msg });
    } finally {
      setRunning(false);
    }
  };

  const skip = () => onResolve({ migrated: false });

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center modal-backdrop"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="modal-content w-full max-w-lg mx-4 rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-claude-border dark:border-claude-darkBorder bg-gradient-to-r from-amber-500/10 via-transparent to-sky-500/10">
          <div className="flex items-center gap-2 text-base font-semibold text-claude-text dark:text-claude-darkText">
            <FolderOpenIcon className="w-5 h-5 text-amber-500" />
            {t('migration.title', '检测到旧版数据')}
          </div>
          <div className="mt-2 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
            {t('migration.description', '你之前的 ClawDao 数据存储在 ~/.clawdao/，1.0.31 起默认位置改为 ~/ClawDao/。')}
          </div>
        </div>

        <div className="px-5 py-4 space-y-3 text-sm">
          <div>
            <div className="text-xs uppercase tracking-wide text-claude-textSecondary dark:text-claude-darkTextSecondary mb-1">
              {t('migration.from', '旧位置')}
            </div>
            <code className="block px-3 py-2 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText break-all">
              {report.legacy_dir}
            </code>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-claude-textSecondary dark:text-claude-darkTextSecondary mb-1">
              {t('migration.to', '新位置')}
            </div>
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText break-all">
              <ArrowRightCircleIcon className="w-4 h-4 text-claude-accent shrink-0" />
              <code>{report.target_dir}</code>
            </div>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wide text-claude-textSecondary dark:text-claude-darkTextSecondary mb-1">
              {t('migration.willMove', '将移动以下子目录')}
            </div>
            <ul className="px-3 py-2 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText text-xs space-y-0.5">
              {report.user_data_entries.map((e) => (
                <li key={e} className="font-mono">• {e}</li>
              ))}
            </ul>
          </div>

          {report.system_config_entries.length > 0 && (
            <div>
              <div className="text-xs uppercase tracking-wide text-claude-textSecondary dark:text-claude-darkTextSecondary mb-1">
                {t('migration.willKeep', '将保留在原位（系统配置）')}
              </div>
              <ul className="px-3 py-2 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText text-xs space-y-0.5">
                {report.system_config_entries.map((e) => (
                  <li key={e} className="font-mono">• {e}</li>
                ))}
              </ul>
            </div>
          )}

          {result && (
            <div className="rounded-lg border border-claude-border dark:border-claude-darkBorder p-3 space-y-2">
              {result.moved.length > 0 && (
                <div className="text-xs text-claude-text dark:text-claude-darkText">
                  <span className="text-emerald-500 font-medium">{t('migration.moved', '已移动')}</span>
                  <span className="ml-2 font-mono">{result.moved.join(', ')}</span>
                </div>
              )}
              {result.skipped.length > 0 && (
                <div className="text-xs text-claude-text dark:text-claude-darkText">
                  <span className="text-sky-500 font-medium">{t('migration.skipped', '已跳过')}</span>
                  <span className="ml-2 font-mono">{result.skipped.join(', ')}</span>
                </div>
              )}
              {result.failed.length > 0 && (
                <div className="text-xs">
                  <div className="text-amber-500 font-medium flex items-center gap-1">
                    <ExclamationTriangleIcon className="w-3.5 h-3.5" />
                    {t('migration.failed', '部分失败')}
                  </div>
                  <ul className="mt-1 space-y-0.5 font-mono text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {result.failed.map((f) => (
                      <li key={f.subdir}>• {f.subdir}: {f.reason}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
              <XCircleIcon className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-all">{error}</span>
            </div>
          )}
        </div>

        <div className="px-5 py-4 border-t border-claude-border dark:border-claude-darkBorder flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={running}
            onClick={skip}
            className="px-3 py-1.5 text-sm rounded-lg text-claude-textSecondary dark:text-claude-darkTextSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover disabled:opacity-50"
          >
            {t('migration.skip', '跳过，使用旧路径')}
          </button>
          <button
            type="button"
            disabled={running || (result !== null && result.failed.length === 0)}
            onClick={runMigration}
            className="px-4 py-1.5 text-sm rounded-lg bg-claude-accent text-white hover:bg-claude-accentHover disabled:opacity-50"
          >
            {running
              ? t('migration.running', '迁移中…')
              : result
                ? t('migration.retry', '重试失败项')
                : t('migration.confirm', '开始迁移')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default LegacyDataMigrationDialog;
