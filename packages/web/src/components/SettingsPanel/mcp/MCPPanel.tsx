/**
 * MCPPanel —— MCP 子面板（**薄壳**）
 *
 * ⭐ v1.0.37 / plan 162：原先这里有 441 行的独立实现（横幅 + 搜索 + 分类 +
 *   两段列表），与能力中心页各写一套 ⇒ 同一机制两份实现，必然漂移。
 *
 *   现在 MCP 页的**唯一实现**是 `features/mcp/components/McpPage.tsx`
 *   （Tab 化 + 默认 MCP 置顶卡片 + 分页）。本组件只做转发：
 *   设置面板与能力中心渲染的是同一棵树。
 */

import React from 'react';
import { McpPage } from '../../../features/mcp/components/McpPage';

interface MCPPanelProps {
  onChange?: () => void;
}

export const MCPPanel: React.FC<MCPPanelProps> = ({ onChange }) => {
  return <McpPage onChange={onChange} />;
};

export default MCPPanel;
