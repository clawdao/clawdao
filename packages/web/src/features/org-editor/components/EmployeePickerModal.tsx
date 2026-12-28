/**
 * EmployeePickerModal — 组织编排「添加员工」的选择器
 *
 * v1.0.33 / plan 052 §0.2.4
 *
 * ⚠️ 抽出来的理由有二：
 *  1. **行数**：`OrgEditorCanvas.tsx` 已接近仓库的 800 行软阈值
 *     （coding-standards 的软约束），把弹窗逻辑塞进去会让它超标。
 *  2. **可测**：原来那段 JSX 内联在 canvas 里，要测「能不能选中真实员工」
 *     就得把整个画布挂起来；独立组件可以直接渲染测试。
 *
 * 行为（用户 2026-10-12 实测反馈）：
 * 旧实现在画布上凭空造一个 `{employeeId:'node-<ts>', name:'新员工'}`，
 * 那不是员工（不写表、查不到字段）⇒ 详情面板只有占位信息。
 * 这里**只列当前组织的真实员工**，已在画布上的禁用标注。
 */
import React from 'react';
import { Modal } from 'antd';
import type { Employee } from '@clawdao/shared-types';

export interface EmployeePickerModalProps {
  open: boolean;
  employees: Employee[];
  /** 已在画布上的员工 id（据此禁用重复添加） */
  onCanvasEmployeeIds: string[];
  onPick: (employee: Employee) => void;
  onClose: () => void;
}

export const EmployeePickerModal: React.FC<EmployeePickerModalProps> = ({
  open,
  employees,
  onCanvasEmployeeIds,
  onPick,
  onClose,
}) => {
  if (!open) return null;

  const onCanvas = new Set(onCanvasEmployeeIds);

  return (
    <Modal
      title="添加员工到组织编排"
      open
      onCancel={onClose}
      footer={null}
      width={420}
      destroyOnClose
    >
      <p className="text-xs text-claude-textSecondary mb-3">
        节点对应**真实员工**。选中后它会出现在画布上，可继续拖拽调整位置与连线。
      </p>
      <div style={{ maxHeight: 320, overflow: 'auto' }}>
        {employees.length === 0 && (
          <div className="text-sm text-claude-textSecondary text-center py-6">
            当前组织还没有员工。请先到「员工」页或 CEO 右栏的「员工模板」新建员工。
          </div>
        )}
        {employees.map((e) => {
          const used = onCanvas.has(e.id);
          return (
            <button
              key={e.id}
              type="button"
              disabled={used}
              onClick={() => onPick(e)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                width: '100%',
                padding: '8px 10px',
                marginBottom: 4,
                border: '1px solid #e5e5e8',
                borderRadius: 6,
                background: used ? '#f5f5f5' : '#fff',
                color: used ? '#a1a1aa' : 'inherit',
                cursor: used ? 'not-allowed' : 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ fontSize: 18 }}>{e.icon || '👤'}</span>
              <span style={{ fontWeight: 600, fontSize: 13 }}>{e.name}</span>
              <span style={{ fontSize: 12, color: '#71717a' }}>
                {e.title || e.roleTitle || e.role}
              </span>
              {used && (
                <span style={{ marginLeft: 'auto', fontSize: 10, color: '#a1a1aa' }}>
                  已在画布上
                </span>
              )}
              {!used && e.isFallback && (
                <span
                  style={{
                    marginLeft: 'auto',
                    fontSize: 10,
                    padding: '1px 6px',
                    borderRadius: 10,
                    background: '#fffbeb',
                    color: '#d97706',
                  }}
                >
                  兜底
                </span>
              )}
            </button>
          );
        })}
      </div>
    </Modal>
  );
};