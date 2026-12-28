import React from 'react';

interface Props {
  count: number;
  /** 单选时目标是不是文件夹 —— 文案要说清「连内容一起删」 */
  isDir?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  deleting: boolean;
}

const DeleteConfirm: React.FC<Props> = ({ count, isDir = false, onConfirm, onCancel, deleting }) => {
  const target =
    count === 1 ? (isDir ? '此文件夹及其全部内容' : '此文件') : `选中的 ${count} 项`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={onCancel}>
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-80"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-medium text-claude-text mb-2">确认删除</h3>
        <p className="text-sm text-claude-textSecondary mb-4">
          确定要删除{target}吗？
          {/* ⭐ v1.0.38 / plan 166 W0-4 —— 删除不再永久：先进垃圾箱，30 天内可还原。
              ⚠️ 文案是**契约**：以前这里写「此操作不可撤销」，而帮助文档写「30 天内可恢复」
              —— 两边互相打架，且实现是永久删除。现在实现与文案一致。 */}
          <br />
          删除后会移入<b>垃圾箱</b>，30 天内可还原；到期自动清除。
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="px-3 py-1 text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={deleting}
            className="px-3 py-1 text-sm bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50 transition-all"
          >
            {deleting ? '删除中...' : '删除'}
          </button>
        </div>
      </div>
    </div>
  );
};

export { DeleteConfirm };
