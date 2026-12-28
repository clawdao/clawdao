import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import { ask } from '@tauri-apps/plugin-dialog';
import {
  ArrowUpTrayIcon,
  ArrowDownTrayIcon,
  TrashIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
} from '@heroicons/react/24/solid';
import { invoke } from '../../services/tauri';
import { loadSessions } from '../../store/sessionSlice';
import { listSessions, deleteSessionOnDisk } from '../../services/http/gatewayService';
import { PERSIST_KEY as CEO_CHAT_PERSIST_KEY } from '../../store/slices/ceoChat.slice';
import {
  migrateCeoChatArchive,
  restoreCeoChatArchive,
  CEO_CHAT_ARCHIVE_KEY,
} from '../../store/slices/ceoChat.archive';
import type { AppDispatch } from '../../store';
import { ResetStateDialog } from '../ResetStateDialog';

interface ExportData {
  version: string;
  exported_at: string;
  agents: unknown[];
  instances: unknown[];
  logs: unknown[];
  memories: unknown[];
  telemetry: unknown[];
  // 2026-08-27 — Memory v2（真实记忆系统）。v1.1 起导出；
  // 旧备份（v1.0）没有这些字段，导入时按空数组处理。
  memories_v2?: unknown[];
  episodes_v2?: unknown[];
  scratchpad_v2?: unknown[];
  memory_kb_links?: unknown[];
}

export const DataTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const [status, setStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState<boolean>(false);

  const showStatus = (type: 'success' | 'error', message: string) => {
    setStatus({ type, message });
    setTimeout(() => setStatus(null), 5000);
  };

  // ponytail: pure localStorage probes — the tab doesn't subscribe to
  // a slice for these; the buttons are run-once so a one-shot read
  // at click time is enough.
  const hasPersisted = (): boolean =>
    typeof localStorage !== 'undefined' && !!localStorage.getItem(CEO_CHAT_PERSIST_KEY);
  const hasArchive = (): boolean =>
    typeof localStorage !== 'undefined' && !!localStorage.getItem(CEO_CHAT_ARCHIVE_KEY);

  const formatBytes = (n: number): string => {
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  };

  // v1.0.30 — enumerate every localStorage key with its raw byte size.
  // WebKit serializes values as UTF-16LE in the backing SQLite, so
  // each JS string takes 2 bytes on disk. The enumeration is
  // best-effort: any per-key getItem() throw is reported as
  // `bytes: -1` so the caller can see which keys are corrupt without
  // the whole enumeration aborting.
  const enumerateLocalStorage = (): Array<{ key: string; bytes: number }> => {
    if (typeof localStorage === 'undefined') return [];
    const out: Array<{ key: string; bytes: number }> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      try {
        const raw = localStorage.getItem(key);
        out.push({ key, bytes: raw == null ? 0 : raw.length * 2 });
      } catch {
        out.push({ key, bytes: -1 });
      }
    }
    return out;
  };

  const handleArchiveCeo = async () => {
    setLoading('archive');
    try {
      const r = migrateCeoChatArchive(window.localStorage);
      if (!r) {
        showStatus('error', '没有可归档的 CEO 历史');
      } else {
        showStatus(
          'success',
          `已归档 ${r.sessionCount} 个会话：${formatBytes(r.originalBytes)} → ${formatBytes(r.archivedBytes)}（节省 ${formatBytes(r.savedBytes)}）`,
        );
      }
    } catch (err) {
      showStatus('error', `归档失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleRestoreArchive = async () => {
    setLoading('restoreArchive');
    try {
      const ok = restoreCeoChatArchive(window.localStorage);
      if (!ok) {
        showStatus('error', '没有可恢复的归档');
      } else {
        showStatus('success', '已恢复 — 重启 App 后生效');
      }
    } catch (err) {
      showStatus('error', `恢复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleExport = async () => {
    setLoading('export');
    try {
      const data: ExportData = await invoke('export_data');
      const json = JSON.stringify(data, null, 2);

      const { save } = await import('@tauri-apps/plugin-dialog');
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');

      const path = await save({
        filters: [{ name: 'JSON', extensions: ['json'] }],
        defaultPath: `clawdao-backup-${new Date().toISOString().slice(0, 10)}.json`,
      });

      if (path) {
        await writeTextFile(path, json);
        showStatus('success', `数据已导出到 ${path}`);
      }
    } catch (error) {
      console.error('[DataTab] Export failed:', error);
      showStatus('error', `导出失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleImport = async () => {
    setLoading('import');
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const { readTextFile } = await import('@tauri-apps/plugin-fs');

      const path = await open({
        filters: [{ name: 'JSON', extensions: ['json'] }],
        multiple: false,
      });

      if (path && typeof path === 'string') {
        const content = await readTextFile(path);
        const data: ExportData = JSON.parse(content);

        // Validate version
        if (!data.version || !data.exported_at) {
          throw new Error('无效的备份文件格式');
        }

        await invoke('import_data', { data });

        // Refresh sessions in Redux
        dispatch(loadSessions());

        showStatus('success', '数据导入成功');
      }
    } catch (error) {
      console.error('[DataTab] Import failed:', error);
      showStatus('error', `导入失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleClearMessages = async () => {
    const confirmed = await ask('确定要清除所有会话消息吗？此操作不可恢复。', { title: '确认清除', kind: 'warning' });
    if (!confirmed) return;
    setLoading('clearMessages');
    try {
      // 会话的真实存储是 sidecar 的 JSONL 文件（~/ClawDao/sessions/，
      // disk-truth）——原 `db_clear_messages` Tauri 命令已在 Sub-Plan E
      // 删除，这里逐个走 sidecar 的 DELETE /api/sessions/:key。
      const { sessions } = await listSessions();
      let failed = 0;
      for (const s of sessions) {
        try {
          await deleteSessionOnDisk(s.key);
        } catch {
          failed += 1;
        }
      }
      // CEO chat 的持久态在 localStorage，与 sidecar 会话并列，一并清掉。
      try {
        localStorage.removeItem(CEO_CHAT_PERSIST_KEY);
      } catch {
        // localStorage 在某些环境（web/test）不可用——非致命。
      }
      dispatch(loadSessions());
      if (failed > 0) {
        showStatus('error', `已删除 ${sessions.length - failed} 个会话，${failed} 个删除失败（可重试）`);
      } else {
        showStatus('success', `会话消息已清除（${sessions.length} 个会话）`);
      }
    } catch (error) {
      showStatus('error', `清除失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleClearMemories = async () => {
    const confirmed = await ask('确定要清除所有长期记忆吗？此操作不可恢复。', { title: '确认清除', kind: 'warning' });
    if (!confirmed) return;
    setLoading('clearMemories');
    try {
      // 真实记忆系统在 5 张 v2 表（memories_v2 / episodes_v2 /
      // scratchpad_v2 / memory_kb_links / extraction_queue）——
      // memv2_clear_all 全清；db_clear_memories 清 v0.8 遗留表。
      await invoke('memv2_clear_all');
      await invoke('db_clear_memories');
      showStatus('success', '长期记忆已清除');
    } catch (error) {
      showStatus('error', `清除失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleClearLogs = async () => {
    const confirmed = await ask('确定要清除所有运行日志吗？此操作不可恢复。', { title: '确认清除', kind: 'warning' });
    if (!confirmed) return;
    setLoading('clearLogs');
    try {
      // SQLite logs 表（遗留）+ ~/.clawdao/logs/ 下的真实日志文件。
      // 当前进程占用的日志文件会被跳过并计数（重启后可再清）。
      await invoke('db_clear_logs');
      const res = await invoke<{ cleared: number; skipped: number }>('clear_log_files');
      showStatus(
        'success',
        res.skipped > 0
          ? `运行日志已清除（${res.cleared} 个文件，${res.skipped} 个被占用跳过）`
          : `运行日志已清除（${res.cleared} 个文件）`,
      );
    } catch (error) {
      showStatus('error', `清除失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  const handleClearTelemetry = async () => {
    const confirmed = await ask('确定要清除所有遥测数据吗？此操作不可恢复。', { title: '确认清除', kind: 'warning' });
    if (!confirmed) return;
    setLoading('clearTelemetry');
    try {
      await invoke('db_clear_telemetry');
      showStatus('success', '遥测数据已清除');
    } catch (error) {
      showStatus('error', `清除失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  // v1.0.30 — quick "purge top-N" localStorage cleanup for users
  // who hit the 5 MB macOS WebKit quota and can't get past the splash
  // (the data in the worst-case slot is a single message with a
  // base64 screenshot, e.g. plan 048 W6 legacy CEO chat blob).
  // We pick the top N by raw byte size (UTF-16LE → 2 bytes per JS
  // char) so the user gets the most relief per click, and we keep the
  // `clawdao.*` prefix so we never touch foreign keys (other apps
  // sharing the origin) or reserved WebKit internals.
  const handlePurgeLocalStorage = async (n: number) => {
    setLoading('purgeLs');
    try {
      const all = enumerateLocalStorage();
      const targets = all
        .filter((e) => e.bytes > 0 && e.key.startsWith('clawdao.'))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, n);
      if (targets.length === 0) {
        showStatus('error', '没有可清理的 clawdao.* 键');
        return;
      }
      const totalBytes = targets.reduce((sum, e) => sum + e.bytes, 0);
      const confirmed = await ask(
        `将删除以下 ${targets.length} 个 localStorage 键（释放 ${formatBytes(totalBytes)}）：\n\n` +
          targets.map((t) => `  • ${t.key} (${formatBytes(t.bytes)})`).join('\n') +
          '\n\n此操作不可恢复。',
        { title: '确认清理 localStorage', kind: 'warning' },
      );
      if (!confirmed) return;
      let removed = 0;
      for (const t of targets) {
        try {
          localStorage.removeItem(t.key);
          removed += 1;
        } catch (err) {
          console.warn(`[DataTab] failed to remove ${t.key}:`, err);
        }
      }
      showStatus(
        'success',
        `已清理 ${removed}/${targets.length} 个键，释放 ${formatBytes(totalBytes)}（建议重启 App 让 UI 重新读最新状态）`,
      );
    } catch (error) {
      showStatus('error', `清理失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Status Banner */}
      {status && (
        <div
          className={`p-3 rounded-lg text-sm flex items-center gap-2 ${
            status.type === 'success'
              ? 'bg-green-500/10 border border-green-500/20 text-green-400'
              : 'bg-red-500/10 border border-red-500/20 text-red-400'
          }`}
        >
          {status.type === 'success' ? (
            <CheckCircleIcon className="w-4 h-4 shrink-0" />
          ) : (
            <ExclamationTriangleIcon className="w-4 h-4 shrink-0" />
          )}
          {status.message}
        </div>
      )}

      <div className="space-y-3">
        {/* Export */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">{t('settingsData.export')}</h3>
              {/* ⭐ v1.0.39 / P0-3 —— 文案**必须与 `export_data` 的真实范围一致**。
                  改造前这里写「导出所有数据（会话、消息、记忆、Agent 配置等）」，
                  而 sidecar 的 `exportData()` 只导 **9 类数据库表**（agents / instances /
                  logs / memories / telemetry / memories_v2 / episodes_v2 / scratchpad_v2 /
                  memory_kb_links），**不含会话与消息**（会话正文是 `~/ClawDao/sessions/*.jsonl`，
                  不是数据库表）⇒ 原文案是对用户的错误承诺。 */}
              <p className="text-xs text-claude-textSecondary mt-1">
                导出本机数据库快照（Agent 配置、实例、日志、记忆与记忆关联、遥测记录等 9 类表）为 JSON。
              </p>
              <p className="mt-1 text-xs text-claude-textTertiary">
                ⚠️ <b>不含聊天会话正文</b>（会话以文件形式存放在 <code>~/ClawDao/sessions/</code>，
                要备份请直接复制该目录）。
              </p>
            </div>
            <button
              onClick={handleExport}
              disabled={loading === 'export'}
              className="px-4 py-2 rounded-lg bg-claude-accent text-white text-sm hover:bg-claude-accent/90 disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <ArrowUpTrayIcon className="w-4 h-4" />
              {loading === 'export' ? '导出中...' : t('settingsData.export')}
            </button>
          </div>
        </div>

        {/* Import */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">{t('settingsData.import')}</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                从 JSON 备份文件恢复数据（不会覆盖现有数据，会追加导入）
              </p>
            </div>
            <button
              onClick={handleImport}
              disabled={loading === 'import'}
              className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <ArrowDownTrayIcon className="w-4 h-4" />
              {loading === 'import' ? '导入中...' : t('settingsData.import')}
            </button>
          </div>
        </div>

        {/* Clear Messages */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">清除会话消息</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                删除所有聊天记录（不影响 Agent 配置）
              </p>
            </div>
            <button
              onClick={handleClearMessages}
              disabled={loading === 'clearMessages'}
              className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <TrashIcon className="w-4 h-4" />
              清除
            </button>
          </div>
        </div>

        {/* v1.0.30 — quick localStorage cache purge.
            Worst-case user (base64 screenshot in a CEO chat message)
            can fill macOS WebKit's 5 MB quota and stall the splash.
            The CEO 归档 button already covers that one slot, but
            other heavy keys (audit log, agent presets, market cache)
            can pile up too. This entry point lets the user clear
            the top-N heavy keys without poking around in DevTools. */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-medium text-claude-text">清理 localStorage 缓存</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                一键清理 WebView localStorage 中占用最大的 clawdao.* 键（解决启动卡在 splash /
                配额溢出）。比「归档 CEO 历史」更通用：audit log / agent presets / market cache
                都能清。操作后建议重启 App。
              </p>
            </div>
            <div className="shrink-0 flex gap-2">
              <button
                onClick={() => handlePurgeLocalStorage(3)}
                disabled={loading === 'purgeLs'}
                className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors"
                data-testid="purge-localstorage-top3"
              >
                {loading === 'purgeLs' ? '清理中…' : '清理 Top 3'}
              </button>
              <button
                onClick={() => handlePurgeLocalStorage(10)}
                disabled={loading === 'purgeLs'}
                className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors"
                data-testid="purge-localstorage-top10"
              >
                {loading === 'purgeLs' ? '清理中…' : '清理 Top 10'}
              </button>
            </div>
          </div>
        </div>

        {/* Plan 048 W5 — CEO 26MB archive / restore */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-medium text-claude-text">归档 CEO 历史</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                把当前 26MB+ 的 CEO 会话历史压成 1MB 以内的归档（保留标题 + 最近 20 条消息）。
                {hasArchive() && (
                  <span className="text-emerald-400 ml-1">
                    已存在归档，可恢复。
                  </span>
                )}
              </p>
            </div>
            <div className="shrink-0 flex gap-2">
              <button
                onClick={handleArchiveCeo}
                disabled={loading === 'archive' || !hasPersisted()}
                className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors"
                data-archive-button
              >
                {loading === 'archive' ? '归档中…' : '归档'}
              </button>
              <button
                onClick={handleRestoreArchive}
                disabled={loading === 'restoreArchive' || !hasArchive()}
                className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors"
              >
                {loading === 'restoreArchive' ? '恢复中…' : '恢复'}
              </button>
            </div>
          </div>
        </div>

        {/* Clear Memories */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">清除长期记忆</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                删除 AI 积累的所有长期记忆数据
              </p>
            </div>
            <button
              onClick={handleClearMemories}
              disabled={loading === 'clearMemories'}
              className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <TrashIcon className="w-4 h-4" />
              清除
            </button>
          </div>
        </div>

        {/* Clear Logs */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">清除运行日志</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                删除 Agent 运行产生的日志记录
              </p>
            </div>
            <button
              onClick={handleClearLogs}
              disabled={loading === 'clearLogs'}
              className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <TrashIcon className="w-4 h-4" />
              清除
            </button>
          </div>
        </div>

        {/* Clear Telemetry */}
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-claude-text">清除遥测数据</h3>
              <p className="text-xs text-claude-textSecondary mt-1">
                删除性能监控和遥测统计数据
              </p>
            </div>
            <button
              onClick={handleClearTelemetry}
              disabled={loading === 'clearTelemetry'}
              className="px-4 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm hover:bg-claude-surfaceHover disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              <TrashIcon className="w-4 h-4" />
              清除
            </button>
          </div>
        </div>
        {/* v1.0.31-pi §10 — 三档 reset (settings.json + workspace + skills/services)

            NOTE: removed the prior "重置所有设置" DB-only card (#features/sandbox/P3),
            because its scope (clear 6 DB tables) is now folded into L1 of this
            3-tier dialog. The 6 individual `清除会话消息 / 长期记忆 / ...` buttons
            above remain — they handle partial clears, which L1 doesn't. */}
        <div className="p-4 rounded-lg bg-orange-500/5 border border-orange-500/20">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-sm font-medium text-orange-400">重置应用状态</h3>
              <p className="text-xs text-orange-400/70 mt-1">
                三档可调：清 settings.json + 路径缓存 / 清工作空间数据 / 清 skills+services+employees（保留凭据与用户项目目录）。
              </p>
            </div>
            <button
              onClick={() => setResetOpen(true)}
              className="px-4 py-2 rounded-lg bg-orange-500/10 text-orange-400 text-sm hover:bg-orange-500/20 transition-colors flex items-center gap-2"
              data-testid="reset-state-open"
            >
              <ExclamationTriangleIcon className="w-4 h-4" />
              重置应用状态
            </button>
          </div>
        </div>
      </div>

      <ResetStateDialog
        open={resetOpen}
        onResolve={(result) => {
          setResetOpen(false);
          if ('cancelled' in result) return;
          showStatus(
            'success',
            `Level ${result.level} 已执行：清理 ${result.cleared_keys.length} 个 settings key, ${result.cleared_paths.length} 个目录`,
          );
        }}
      />
    </div>
  );
};
