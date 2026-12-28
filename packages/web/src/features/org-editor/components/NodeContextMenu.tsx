import React, { useState, useEffect, useCallback } from 'react';
import { useReactFlow } from '@xyflow/react';
import { PencilIcon, TrashIcon, DocumentDuplicateIcon, ClipboardDocumentListIcon } from '@heroicons/react/24/solid';
import { CreateTaskModal } from '../../task-center/CreateTaskModal';

interface NodeContextMenuProps {
  onEdit: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  onDuplicate: (nodeId: string) => void;
  /** 获取节点显示名（用于任务分配提示） */
  getNodeLabel?: (nodeId: string) => string;
}

export const NodeContextMenu: React.FC<NodeContextMenuProps> = ({
  onEdit,
  onDelete,
  onDuplicate,
  getNodeLabel,
}) => {
  const { getNode } = useReactFlow();
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [showTaskModal, setShowTaskModal] = useState(false);

  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      const target = event.target as HTMLElement;
      const nodeElement = target.closest('[data-id]');
      if (nodeElement) {
        const id = nodeElement.getAttribute('data-id');
        if (id) {
          const node = getNode(id);
          if (node) {
            setPosition({ x: event.clientX, y: event.clientY });
            setNodeId(id);
          }
        }
      }
    },
    [getNode]
  );

  const handleClose = useCallback(() => {
    setNodeId(null);
  }, []);

  useEffect(() => {
    const container = document.querySelector('.react-flow__renderer');
    if (container) {
      container.addEventListener('contextmenu', handleContextMenu as any);
      return () => container.removeEventListener('contextmenu', handleContextMenu as any);
    }
  }, [handleContextMenu]);

  useEffect(() => {
    if (nodeId) {
      window.addEventListener('click', handleClose);
      return () => window.removeEventListener('click', handleClose);
    }
  }, [nodeId, handleClose]);

  if (!nodeId) return null;

  const node = getNode(nodeId);
  const nodeLabel = getNodeLabel
    ? getNodeLabel(nodeId)
    : (String(node?.data?.name || '该员工'));

  return (
    <>
      <div
        className="fixed z-50 bg-white rounded-xl shadow-xl border border-claude-border py-1 min-w-[160px]"
        style={{ left: position.x, top: position.y }}
      >
        <button
          onClick={() => { onEdit(nodeId); handleClose(); }}
          className="w-full px-4 py-2 text-sm text-claude-text hover:bg-claude-surfaceInset flex items-center gap-2 transition-colors"
        >
          <PencilIcon className="w-4 h-4" />
          编辑
        </button>
        <button
          onClick={() => { onDuplicate(nodeId); handleClose(); }}
          className="w-full px-4 py-2 text-sm text-claude-text hover:bg-claude-surfaceInset flex items-center gap-2 transition-colors"
        >
          <DocumentDuplicateIcon className="w-4 h-4" />
          复制
        </button>
        <div className="border-t border-claude-border my-1" />
        <button
          onClick={() => { handleClose(); setShowTaskModal(true); }}
          className="w-full px-4 py-2 text-sm text-claude-blue hover:bg-claude-blue/5 flex items-center gap-2 transition-colors"
        >
          <ClipboardDocumentListIcon className="w-4 h-4" />
          分配任务
        </button>
        <button
          onClick={() => { onDelete(nodeId); handleClose(); }}
          className="w-full px-4 py-2 text-sm text-red-500 hover:bg-red-50 flex items-center gap-2 transition-colors"
        >
          <TrashIcon className="w-4 h-4" />
          删除
        </button>
      </div>

      {/* v2.10 统一任务创建弹窗 */}
      {showTaskModal && nodeId && node && (
        <CreateTaskModal
          mode="instant"
          assigneeId={nodeId}
          assigneeName={nodeLabel}
          onClose={() => { setShowTaskModal(false); handleClose(); }}
        />
      )}
    </>
  );
};

export default NodeContextMenu;