import React from 'react';

export interface SelectionCheckboxProps {
  checked: boolean;
  /** 无障碍名字，如实传 `选择 ${name}`。 */
  label: string;
  onChange: () => void;
  className?: string;
}

/**
 * 文件管理区的多选勾选框。
 *
 * ⭐ v1.0.34 —— 用户反馈「文件管理区默认只能选一项」：多选逻辑
 * （ctrl/cmd + 单击、shift 区间）一直存在，但**没有任何可见入口** ⇒
 * 用户根本发现不了。给列表行 / 网格卡片 / 文件树行各挂一个显式勾选框。
 *
 * ⭐ 两条硬约束：
 *   1. **点击必须 stopPropagation** —— 行的单击 / 双击有自己的语义
 *      （打开预览、进文件夹、展开目录），勾选只是「选中」，不能顺带
 *      触发那些动作。双击同理（否则双击勾选框会顺带打开文件）。
 *   2. 复选框本身**不参与文本选中**（`select-none` 由外层行负责），
 *      用户拖拽扫过列表时不该出现文字被拖蓝的高亮。
 */
const SelectionCheckbox: React.FC<SelectionCheckboxProps> = ({
  checked,
  label,
  onChange,
  className = '',
}) => (
  <input
    type="checkbox"
    checked={checked}
    aria-label={label}
    title={label}
    onChange={onChange}
    onClick={(e) => e.stopPropagation()}
    onDoubleClick={(e) => e.stopPropagation()}
    className={`w-3.5 h-3.5 shrink-0 cursor-pointer accent-claude-accent ${className}`}
  />
);

export { SelectionCheckbox };
