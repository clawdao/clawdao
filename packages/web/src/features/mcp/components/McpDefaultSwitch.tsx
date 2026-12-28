/**
 * features/mcp/components/McpDefaultSwitch.tsx —— 「设为默认 MCP」开关
 *
 * 语义（全仓真源在 `services/mcp/defaultServer.ts`）：
 *   · 同一时刻**只有一个**默认 MCP（单选）。
 *   · 打开它 ⇒ 它成为默认，顶部横幅与列表的「默认」徽标都指向它。
 *   · 关闭它（且它本来就是默认）⇒ 明确取消默认（不是「回到未设置」）。
 *
 * 用 `role="switch"` 而不是 checkbox：环境变量区**不许**出现 checkbox
 * （历史用例钉着「没有勾选框」），开关语义也不该和它混。
 */
import React from 'react';

interface McpDefaultSwitchProps {
  /** 当前是否就是默认。 */
  checked: boolean;
  onToggle: () => void;
}

export const McpDefaultSwitch: React.FC<McpDefaultSwitchProps> = ({
  checked,
  onToggle,
}) => (
  <div className="flex items-center justify-between gap-3 rounded-lg border border-claude-border bg-claude-surfaceInset px-3 py-2">
    <div className="min-w-0">
      <div className="text-xs font-medium text-claude-text">设为默认 MCP</div>
      <div className="text-[11px] text-claude-textSecondary">
        {checked
          ? '当前默认就是它 —— 顶部横幅与列表徽标都指向它'
          : '设为默认后，顶部横幅与列表的「默认」徽标都会指向它（同一时刻只有一个）'}
      </div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="设为默认 MCP"
      onClick={onToggle}
      className={`shrink-0 px-3 py-1 rounded text-xs font-medium transition-colors ${
        checked
          ? 'bg-claude-accent text-white hover:bg-claude-accent/90'
          : 'bg-claude-surface text-claude-textSecondary border border-claude-border hover:border-claude-accent/50'
      }`}
    >
      {checked ? '已设为默认' : '设为默认'}
    </button>
  </div>
);

export default McpDefaultSwitch;
