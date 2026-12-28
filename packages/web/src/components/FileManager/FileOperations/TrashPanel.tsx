/**
 * TrashPanel —— 垃圾箱面板（plan 166 W0-4）。
 *
 * ## 为什么它存在
 *
 * 删除以前是永久的（`rmSync`），而帮助文档写着「30 天内可恢复」—— 文档在骗人。
 * W0-4 把删除改成「移入 `<root>/.trash/` + 记 `trash_entries`」，这个面板是**唯一**
 * 能看到 / 还原 / 彻底删除的地方。
 *
 * ## 必须显示的三件事（plan §6 判据 9）
 *
 * 1. **保留期**（30 天，来自 sidecar 的 `retention_days`，不写死）；
 * 2. **当前占用**（`total_bytes`）；
 * 3. **一键清空**（不可还原 ⇒ 必须二次确认）。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  deleteTrashEntry,
  emptyTrash,
  formatBytes,
  listTrash,
  restoreTrashEntry,
  type TrashEntry,
  type TrashListResult,
} from '../../../services/space/trash';

interface Props {
  /** 垃圾箱所属的 root（空间 scope 下就是空间根）。 */
  rootPath: string;
  onClose: () => void;
  /** 还原 / 彻底删除之后让文件树刷新。 */
  onChanged?: () => void;
}

const TrashPanel: React.FC<Props> = ({ rootPath, onClose, onChanged }) => {
  const [data, setData] = useState<TrashListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await listTrash(rootPath));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [rootPath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      onChanged?.();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const entries: TrashEntry[] = data?.entries ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={onClose}
      data-testid="trash-panel"
    >
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-[32rem] max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-claude-text">垃圾箱</h3>
          <button
            onClick={onClose}
            className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
          >
            关闭
          </button>
        </div>

        {/* ⭐ 保留期与占用 —— 来自 sidecar，不写死 */}
        <p className="text-xs text-claude-textSecondary mb-3">
          删除的东西会先放进这里，保留 <b>{data?.retention_days ?? 30}</b> 天（到期自动清除）。
          当前占用 <b>{formatBytes(data?.total_bytes ?? 0)}</b>，共 <b>{data?.count ?? 0}</b> 项。
          {data && data.purged > 0 ? `（本次已清除 ${data.purged} 项超期条目）` : ''}
        </p>

        {error && (
          <div className="mb-2 px-2 py-1 text-xs rounded bg-red-500/10 text-red-500">{error}</div>
        )}

        <div className="flex-1 overflow-auto border border-claude-border rounded">
          {loading ? (
            <div className="p-4 text-xs text-claude-textSecondary">加载中…</div>
          ) : entries.length === 0 ? (
            <div className="p-4 text-xs text-claude-textSecondary">垃圾箱是空的</div>
          ) : (
            <ul className="divide-y divide-claude-border">
              {entries.map((e) => (
                <li key={e.id} className="p-2 flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-claude-text truncate" title={e.original_path}>
                      {e.is_dir ? '📁 ' : '📄 '}
                      {e.original_path}
                    </div>
                    <div className="text-[11px] text-claude-textSecondary">
                      {formatBytes(e.size)} · {e.deleted_at.slice(0, 19).replace('T', ' ')}
                      {e.exists ? '' : ' · 实体已丢失'}
                    </div>
                  </div>
                  <button
                    disabled={busyId === e.id || !e.exists}
                    onClick={() => run(e.id, () => restoreTrashEntry(rootPath, e.id))}
                    className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
                    title={e.exists ? '还原到原位置' : '实体已丢失，无法还原'}
                  >
                    还原
                  </button>
                  <button
                    disabled={busyId === e.id}
                    onClick={() => run(e.id, () => deleteTrashEntry(rootPath, e.id))}
                    className="px-2 py-1 text-xs rounded bg-red-500/10 text-red-500 hover:bg-red-500/20 disabled:opacity-40"
                    title="彻底删除（不可还原）"
                  >
                    彻底删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          {confirmEmpty ? (
            <>
              <span className="text-xs text-red-500">清空后不可恢复，确定？</span>
              <button
                onClick={() => setConfirmEmpty(false)}
                className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
              >
                取消
              </button>
              <button
                disabled={busyId === '__empty__'}
                onClick={() =>
                  run('__empty__', async () => {
                    await emptyTrash(rootPath);
                    setConfirmEmpty(false);
                  })
                }
                className="px-2 py-1 text-xs rounded bg-red-500 text-white hover:bg-red-600 disabled:opacity-50"
              >
                {busyId === '__empty__' ? '清空中…' : '确认清空'}
              </button>
            </>
          ) : (
            <button
              disabled={entries.length === 0}
              onClick={() => setConfirmEmpty(true)}
              className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
            >
              一键清空
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export { TrashPanel };
