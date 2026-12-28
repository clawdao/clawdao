/**
 * features/mcp/components/McpFormField.tsx —— MCP 表单的通用字段外壳
 *
 * 拆出来是因为「Field / inputCls」同时被表单主体与环境变量区使用
 * （两者在同一个 `features/mcp/components/` 目录下，互相引用会成环）。
 */
import React from 'react';

export const inputCls = (readonly: boolean) =>
  `w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm ${
    readonly ? 'opacity-70 cursor-not-allowed bg-claude-surface' : ''
  }`;

interface FieldProps {
  label: string;
  required?: boolean;
  help?: string;
  children: React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({ label, required, help, children }) => (
  <div>
    <label className="block text-xs text-claude-textSecondary mb-1">
      {label}
      {required && <span className="text-red-500 ml-1">*</span>}
    </label>
    {children}
    {help && <p className="text-[11px] text-claude-textSecondary mt-0.5">{help}</p>}
  </div>
);

export default Field;
