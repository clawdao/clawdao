/**
 * features/mcp/components/McpEnvFields.tsx —— MCP 表单的「环境变量」区
 *
 * 三种形态共用一块 UI（2026-11-29 从 McpServerForm.tsx 拆出）：
 *   · view              —— 只读列表
 *   · install-system    —— 清单预填的必填项（密码框）+ 可选项 + 自定义行
 *   · create/edit-enterprise —— 空列表，用户用「添加自定义环境变量」加行
 *
 * 拆分的理由不是「行数好看」，而是这块 UI 有自己的状态语义（三种形态
 * 三套渲染规则），与表单主体的「提交 / 持久化 / 启停」是两种关注点。
 */
import React from 'react';
import { PlusIcon, XCircleIcon, CommandLineIcon } from '@heroicons/react/24/solid';
import type { McpServerFormMode } from './mcpFormTypes';

export interface McpEnvFieldsProps {
  mode: McpServerFormMode;
  isInstall: boolean;
  isReadOnly: boolean;
  registryRequired: string[];
  registryOptional: string[];
  customEnv: Array<{ key: string; value: string }>;
  envValues: Record<string, string>;
  initialId?: string;
  setEnvValue: (k: string, v: string) => void;
  updateCustomEnv: (idx: number, patch: Partial<{ key: string; value: string }>) => void;
  removeCustomEnv: (idx: number) => void;
  addCustomEnv: () => void;
}

/**
 * 每个 MCP 的「凭证从哪来」提示（serverId → 文案）。
 *
 * ⚠️ 为什么写在代码里而不是注册表：
 *   `MCPServerConfig` 没有「安装说明」字段；加一个就得改类型 + 注册表 JSON +
 *   导入导出三处，而这几行只在「安装」这一个界面读一次 ⇒ 用 id → 文案映射最省。
 */
const SERVER_SETUP_HINTS: Record<string, string> = {
  limschain:
    '凭证去亿检链网页端「我的 API 令牌」新建一张**用户级令牌**（plan 159：桌面端登录签发，'
    + '不绑定组织，一张令牌可操作你所属的全部组织），复制 `lims_` 开头的令牌粘进 '
    + 'limschain_api_key 即可。要操作哪个组织由 AI 在对话中确认（select_tenant），'
    + '不需要也不支持填 limschain_dao_id（MCP 显式模式下该变量被忽略）。',
};

export const McpEnvFields: React.FC<McpEnvFieldsProps> = ({
  mode, isInstall, isReadOnly,
  registryRequired, registryOptional, customEnv, envValues,
  initialId, setEnvValue, updateCustomEnv, removeCustomEnv, addCustomEnv,
}) => {
  // view mode: show a static list
  if (isReadOnly) {
    return (
      <div className="rounded-lg border border-claude-border bg-claude-surfaceInset p-3 space-y-1">
        <span className="text-xs font-medium text-claude-textSecondary">环境变量（只读）</span>
        {registryRequired.length === 0 && registryOptional.length === 0 && (
          <div className="text-[11px] text-claude-textSecondary">— 无 —</div>
        )}
        {registryRequired.map((k) => (
          <EnvKeyValueRow key={`req-${k}`} envKey={k} value={envValues[k] ?? ''} readOnly />
        ))}
        {registryOptional.map((k) => (
          <EnvKeyValueRow key={`opt-${k}`} envKey={k} value={envValues[k] ?? ''} readOnly />
        ))}
      </div>
    );
  }

  // install-system: pre-filled from registry + editable custom
  if (isInstall) {
    const setupHint = initialId ? SERVER_SETUP_HINTS[initialId] : undefined;
    return (
      <div className="space-y-2">
        {/* 凭证获取指引（只有需要额外说明的 MCP 才有） */}
        {setupHint && (
          <div className="rounded-lg border border-claude-border bg-claude-surfaceInset p-3">
            <div className="flex items-start gap-2">
              <CommandLineIcon className="w-4 h-4 text-claude-accent mt-0.5 shrink-0" />
              <div className="text-[11px] text-claude-textSecondary whitespace-pre-line">{setupHint}</div>
            </div>
          </div>
        )}
        {/* 必填 env vars (registry pre-filled, password input) */}
        {registryRequired.length > 0 && (
          <div className="rounded-lg border border-claude-accent/30 bg-claude-accent/5 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-claude-text">必填环境变量</span>
              <CommandLineIcon className="w-4 h-4 text-claude-accent" />
            </div>
            {registryRequired.map((k) => (
              <EnvKeyValueRow
                key={`req-${k}`}
                envKey={k}
                value={envValues[k] ?? ''}
                onChange={(v) => setEnvValue(k, v)}
                inputType="password"
                required
              />
            ))}
          </div>
        )}
        {/* 可选 env vars (registry pre-filled, directly editable, no toggle) */}
        {registryOptional.length > 0 && (
          <div className="rounded-lg border border-claude-border bg-claude-surfaceInset p-3 space-y-2">
            <span className="text-xs font-medium text-claude-textSecondary">可选环境变量</span>
            {registryOptional.map((k) => (
              <EnvKeyValueRow
                key={`opt-${k}`}
                envKey={k}
                value={envValues[k] ?? ''}
                onChange={(v) => setEnvValue(k, v)}
                inputType="text"
              />
            ))}
          </div>
        )}
        {/* 自定义 env vars (added via button, both modes) */}
        {customEnv.map((row, idx) => (
          <CustomEnvRow
            key={`custom-${idx}`}
            row={row}
            onChange={(patch) => updateCustomEnv(idx, patch)}
            onRemove={() => removeCustomEnv(idx)}
          />
        ))}
        <button
          type="button"
          onClick={addCustomEnv}
          className="flex items-center gap-1 text-xs text-claude-accent hover:underline"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          添加自定义环境变量
        </button>
      </div>
    );
  }

  // create-enterprise / edit-enterprise: empty rows, user uses button
  return (
    <div className="space-y-2">
      {/* Help text — explains how to add env vars */}
      <div className="rounded-lg border border-claude-border bg-claude-surfaceInset p-3">
        <div className="flex items-start gap-2">
          <CommandLineIcon className="w-4 h-4 text-claude-accent mt-0.5 shrink-0" />
          <div className="text-[11px] text-claude-textSecondary">
            使用下方「添加自定义环境变量」按钮添加 key-value 对。保存时所有自定义 env 将记入 MCP 的 requiredEnvKeys，
            在用户安装此 MCP 时必填。
          </div>
        </div>
      </div>
      {/* User-added rows */}
      {customEnv.map((row, idx) => (
        <CustomEnvRow
          key={`custom-${idx}`}
          row={row}
          onChange={(patch) => updateCustomEnv(idx, patch)}
          onRemove={() => removeCustomEnv(idx)}
        />
      ))}
      <button
        type="button"
        onClick={addCustomEnv}
        className="flex items-center gap-1 text-xs text-claude-accent hover:underline"
      >
        <PlusIcon className="w-3.5 h-3.5" />
        添加自定义环境变量
      </button>
    </div>
  );
};

// ── internal row components ────────────────────────────────────────────

// Row used in install mode for pre-filled registry keys (key is read-only label).
interface EnvKeyValueRowProps {
  envKey: string;
  value: string;
  onChange?: (v: string) => void;
  readOnly?: boolean;
  inputType?: 'text' | 'password';
  required?: boolean;
}
const EnvKeyValueRow: React.FC<EnvKeyValueRowProps> = ({
  envKey, value, onChange, readOnly, inputType = 'text', required,
}) => (
  <div className="flex items-center gap-2">
    <label
      className="text-[11px] font-mono text-claude-textSecondary shrink-0 w-1/2 truncate"
      title={envKey}
    >
      {envKey}
      {required && <span className="text-red-500 ml-0.5">*</span>}
    </label>
    <input
      type={inputType}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      placeholder={required ? '输入必填值' : '输入可选值'}
      readOnly={readOnly}
      autoComplete="off"
      className="flex-1 px-3 py-1.5 bg-claude-surface border border-claude-border rounded text-xs font-mono focus:outline-none focus:border-claude-accent read-only:opacity-70"
    />
  </div>
);

// Row used in both modes for user-added custom env vars (key + value both editable).
interface CustomEnvRowProps {
  row: { key: string; value: string };
  onChange: (patch: Partial<{ key: string; value: string }>) => void;
  onRemove: () => void;
}
const CustomEnvRow: React.FC<CustomEnvRowProps> = ({ row, onChange, onRemove }) => (
  <div className="flex items-center gap-2">
    <input
      type="text"
      value={row.key}
      onChange={(e) => onChange({ key: e.target.value })}
      placeholder="EXTRA_KEY"
      className="w-1/3 px-3 py-1.5 bg-claude-surface border border-claude-border rounded text-xs font-mono focus:outline-none focus:border-claude-accent"
    />
    <input
      type="text"
      value={row.value}
      onChange={(e) => onChange({ value: e.target.value })}
      placeholder="value"
      className="flex-1 px-3 py-1.5 bg-claude-surface border border-claude-border rounded text-xs font-mono focus:outline-none focus:border-claude-accent"
    />
    <button
      type="button"
      onClick={onRemove}
      className="p-1.5 rounded text-red-500 hover:bg-red-50"
      aria-label="删除"
    >
      <XCircleIcon className="w-4 h-4" />
    </button>
  </div>
);

export default McpEnvFields;
