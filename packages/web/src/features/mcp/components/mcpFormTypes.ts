/**
 * features/mcp/components/mcpFormTypes.ts —— MCP 表单的类型契约
 *
 * 单独成文件的原因：`McpServerForm.tsx` 与 `McpEnvFields.tsx` 都要用
 * `McpServerFormMode` ⇒ 放在独立模块里，两边都从它导入，
 * **不形成循环依赖**（类型 import 会被编译期擦除，但仍不制造环）。
 */

export type McpServerFormMode =
  | 'view'
  | 'install-system'
  | 'edit-enterprise'
  | 'create-enterprise';

export interface McpServerFormProps {
  mode: McpServerFormMode;
  initial?: import('../../../services/mcp/types').MCPServerConfig;
  onSubmitted?: (
    server: import('../../../services/mcp/types').MCPServerConfig,
  ) => void | Promise<void>;
  onCancel?: () => void;
}
