/**
 * MCPTab —— 能力中心的 MCP 页（薄壳）
 *
 * ⭐ v1.0.37 / plan 162：MCP 页的**唯一实现**是 `features/mcp/components/McpPage.tsx`
 *   （Tab 化 + 默认 MCP 置顶卡片 + 分页）。设置面板的 `MCPPanel` 也渲染它
 *   ⇒ 不存在两份 MCP 列表 UI。
 */

import React from 'react';
import { McpPage } from '../../../features/mcp/components/McpPage';

interface MCPTabProps {
  onChange?: () => void;
}

export const MCPTab: React.FC<MCPTabProps> = ({ onChange }) => {
  return <McpPage onChange={onChange} />;
};

export default MCPTab;
