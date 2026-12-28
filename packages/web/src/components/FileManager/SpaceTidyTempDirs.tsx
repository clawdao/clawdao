/**
 * SpaceTidyTempDirs —— 「临时目录」页签的内容（v1.0.38 / plan 166 §4.35–§4.36）。
 *
 * ## 位置（用户 2026-12-08 批注）
 *
 * 原来是一块折叠区放在面板底部 —— 用户原话「既不能全选，也不能直接删除，这个设计有点鸡肋」
 * ⇒ 改成**页签**，放在「已保留」之后、「已删除」之前。
 *
 * ## 只负责画
 *
 * 数据与动作全在 `useTempDirs.ts`（页签标签要显示目录数 ⇒ 面板也要拿到同一份数据）。
 *
 * ## 两条不能错的
 *
 * 1. **删除只走 `deleteFiles`**（进 `.trash/`，30 天可还原）—— 不自己 invoke 删除；
 * 2. **体量如实**：磁盘真实文件数（含没进索引的）与索引里那部分分开写。
 */

import React from 'react';

import { formatBytes } from '../../services/space/trash';
import { unindexedCount } from '../../services/space/spaceTidyTempDirs';
import type { TempDirsApi } from './useTempDirs';

const SpaceTidyTempDirs: React.FC<TempDirsApi> = (api) => {
  const {
    dirs,
    existing,
    picked,
    pickedDirs,
    totalFiles,
    totalBytes,
    loading,
    busy,
    confirming,
    error,
    notice,
    reload,
    toggle,
    pickAll,
    pickAllSafe,
    clearPicked,
    setConfirming,
    trashPicked,
  } = api;

  return (
    <div className="p-2" data-testid="tidy-temp-dirs">
      <div className="px-2 pb-1 text-[11px] text-claude-textSecondary">
        整目录删除（含没进索引的文件）· 删除进垃圾箱，30 天可还原
      </div>

      {loading ? (
        <div className="p-2 text-xs text-claude-textSecondary">统计中…</div>
      ) : (
        <>
          {error && (
            <div className="mb-1 px-2 py-1 text-xs rounded bg-red-500/10 text-red-500">{error}</div>
          )}
          {notice && (
            <div className="mb-1 px-2 py-1 text-xs rounded bg-claude-surfaceInset text-claude-textSecondary">
              {notice}
            </div>
          )}

          {dirs.length === 0 ? (
            // ⭐ 读侧失败时**不许**说「没有临时目录」—— 那是在撒谎（error 已经写在上面）
            error ? null : (
              <div className="p-2 text-xs text-claude-textSecondary">
                空间里没有临时目录（.work / raw / tmp / .tmp / _scratch）。
              </div>
            )
          ) : (
            <>
              <ul className="divide-y divide-claude-border">
            {dirs.map((d) => (
              <li
                key={d.dir}
                className="py-1 px-2 flex items-center gap-2"
                data-testid="tidy-temp-dir-row"
              >
                <input
                  type="checkbox"
                  aria-label={`选择目录 ${d.dir}`}
                  checked={picked.has(d.dir)}
                  disabled={!d.exists || busy}
                  onChange={() => toggle(d.dir)}
                  className="accent-claude-accent shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-xs text-claude-text truncate" title={d.dir}>
                    📁 {d.dir}
                  </div>
                  <div className="text-[11px] text-claude-textSecondary">
                    {!d.exists
                      ? '磁盘上已经不在了（索引里还有残留）'
                      : `磁盘 ${d.fileCount} 个文件${
                          unindexedCount(d) > 0 ? `（其中 ${unindexedCount(d)} 个没进索引）` : ''
                        } · ${formatBytes(d.sizeBytes)}`}
                    {d.protectedCount > 0 && (
                      <span className="text-amber-600">
                        {' '}
                        · ⚠ 含 {d.protectedCount} 个受保护文件（标过有用 / 成稿 / 被别的文件链进来）：
                        {d.protectedSamples.join('、')}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <div className="mt-2 px-2 flex items-center gap-2">
            {confirming ? (
              <>
                <span className="text-xs text-amber-600">
                  把勾选的 {pickedDirs.length} 个目录（共 {totalFiles} 个文件、
                  {formatBytes(totalBytes)}）整棵移入垃圾箱（30 天内可还原），确定？
                </span>
                <button
                  onClick={() => setConfirming(false)}
                  className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
                >
                  取消
                </button>
                <button
                  disabled={busy}
                  onClick={() => void trashPicked()}
                  data-testid="tidy-temp-dirs-confirm"
                  className="px-2 py-1 text-xs rounded bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
                >
                  确认删除
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={pickAll}
                  disabled={busy || existing.length === 0}
                  data-testid="tidy-temp-dirs-select-all"
                  className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
                  title="勾选全部目录（含受保护的；确认框会再报一次数）"
                >
                  全选（{existing.length}）
                </button>
                <button
                  onClick={pickAllSafe}
                  disabled={busy || existing.length === 0}
                  className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
                  title="只勾选里面没有「标过有用 / 成稿 / 被链入」文件的目录"
                >
                  只选无受保护的
                </button>
                {picked.size > 0 && (
                  <button
                    onClick={clearPicked}
                    disabled={busy}
                    className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
                  >
                    清空选择
                  </button>
                )}
                <div className="flex-1" />
                <button
                  onClick={() => setConfirming(true)}
                  disabled={busy || pickedDirs.length === 0}
                  data-testid="tidy-temp-dirs-trash"
                  className="px-2 py-1 text-xs rounded bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 disabled:opacity-40"
                >
                  🗑 删除勾选的目录（{pickedDirs.length}）
                </button>
                <button
                  onClick={() => void reload()}
                  disabled={busy || loading}
                  className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text disabled:opacity-40"
                >
                  重新统计
                </button>
              </>
            )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
};

export default SpaceTidyTempDirs;
