/**
 * McpServerForm — v1.0.10 MiniMax-MCP integration (round 3)
 *
 * Single unified form for all MCP flows:
 *   - 'view'              — read-only view
 *   - 'install-system'    — install/enable a system MCP. Server fields are
 *                           read-only (registry data); the form shows
 *                           pre-filled per-key rows for requiredEnvKeys +
 *                           optionalEnvKeys (key is a read-only label,
 *                           value is editable). User can add more via the
 *                           "添加自定义环境变量" button.
 *   - 'edit-enterprise'   — enterprise MCP edit. All fields editable.
 *   -create-enterprise'   — enterprise MCP create. Form is empty;
 *                           user defines env vars via the "添加自定义"
 *                           button.
 *
 * Final UX (after user feedback rounds 2 + 3):
 *   • NO comma-separated keys text inputs in either mode.
 *   • Per-key rows with key label/input + value input + delete button.
 *   • Optional env vars have NO toggle checkbox — directly editable.
 *   • "添加自定义环境变量" button is kept for both modes.
 *
 * Env var storage (for install-system):
 *   - Persisted to localStore under `mcp_env::${serverId}`.
 *   - Loaded on form open, written on submit.
 *   - Passed to `mcpBridge.startServer()` so the spawned stdio process
 *     receives API keys in its environment.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MCPServerConfig } from '../../../services/mcp/types';
import { McpEnvFields } from './McpEnvFields';
import { McpDefaultSwitch } from './McpDefaultSwitch';
import { Field, inputCls } from './McpFormField';
import type { McpServerFormMode, McpServerFormProps } from './mcpFormTypes';
import { mcpBridge } from '../../../services/mcp/tauri-bridge';
import { mcpRegistry } from '../../../services/mcp/registry';
import { pushMcpEnvToSidecar } from '../../../services/mcp/envSync';
import {
  clearDefaultMcpId,
  hydrateDefaultMcp,
  resolveDefaultMcpId,
  setDefaultMcpId,
} from '../../../services/mcp/defaultServer';
import {
  getMcpOverride,
  setMcpOverride,
  type McpServerOverride,
} from '../../../services/mcp/overrides';
import {
  loadMcpEnvVars as loadEnvVars,
  saveMcpEnvVars as saveEnvVars,
} from '../../../services/mcp/envStore';


// ── env var persistence ─────────────────────────────────────────────────
//
// ⭐ v1.0.37 / plan 162：读写规则已收进 `services/mcp/envStore.ts`
//   （`loadEnvVars` / `saveEnvVars` 由那里导出）—— 「默认 MCP 置顶卡片」
//   要判断凭证是否已配置，必须共用同一份键规则，不能各写一份。

// ── the form component ─────────────────────────────────────────────────

export const McpServerForm: React.FC<McpServerFormProps> = ({
  mode,
  initial,
  onSubmitted,
  onCancel,
}) => {
  const { t } = useTranslation();
  const isReadOnly = mode === 'view';
  const isInstall = mode === 'install-system';

  // ── form state ─────────────────────────────────────────────────────
  //
  // ⚠️ 2026-11-29：**显示名**与**英文标识**是两个字段，但用户只关心前者 ——
  // 列表卡片、顶部横幅、工具目录全都显示 `name_zh || name`。
  // 原先「服务名称」绑的是英文 `name` ⇒ 用户在卡片上看到「亿检链 LimsChain」，
  // 打开表单看到的却是「LimsChain」⇒ 「名字对不上、像是不能改」。
  // ⇒ 现在「服务名称」绑**显示名**（= 卡片上那个），英文标识单列一项。
  const [displayName, setDisplayName] = useState(
    initial?.name_zh?.trim() || initial?.name || '',
  );
  const [nameEn, setNameEn] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [descriptionZh, setDescriptionZh] = useState(initial?.description_zh ?? '');
  const [transportType, setTransportType] = useState(
    initial?.transportType ?? 'stdio',
  );
  const [command, setCommand] = useState(initial?.command ?? '');
  const [defaultArgsText, setDefaultArgsText] = useState(
    (initial?.defaultArgs ?? []).join('\n'),
  );
  const [url, setUrl] = useState(initial?.url ?? '');
  const [authType, setAuthType] = useState(initial?.authType ?? 'api_key');

  // ── env var values (loaded from store on mount for install-system) ──
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  // ── "添加自定义环境变量" rows (editable key + value, both modes) ──
  const [customEnv, setCustomEnv] = useState<Array<{ key: string; value: string }>>([]);

  // ── 「设为默认 MCP」开关 ────────────────────────────────────────────
  //
  // 「谁是默认」的真源在 `services/mcp/defaultServer.ts`（单选、可取消）。
  // 这里只负责：① 打开表单时显示当前状态 ② 保存时把选择写回去。
  const [isDefault, setIsDefault] = useState(false);
  /** 打开表单时它是不是默认（用来区分「没动过」与「用户主动取消了默认」）*/
  const [wasDefault, setWasDefault] = useState(false);

  // Load existing env values on mount (install mode pre-fills registry keys;
  // create/edit mode leaves rows empty for the user to populate via the
  // "添加自定义" button).
  useEffect(() => {
    if (!initial) return;
    let mounted = true;
    (async () => {
      const [stored, override] = await Promise.all([
        loadEnvVars(initial.id),
        getMcpOverride(initial.id),
      ]);
      if (!mounted) return;
      setEnvValues(stored);
      // Hydrate editable fields from the persisted override (system MCPs
      // only — enterprise MCPs already persist via mcpRegistry).
      if (override) {
        if (override.name !== undefined) setNameEn(override.name);
        if (override.name_zh !== undefined) {
          setDisplayName(override.name_zh);
        } else if (override.name !== undefined) {
          // 只有英文名时，显示名跟着它（避免显示名空着、卡片退化成英文）
          setDisplayName(override.name);
        }
        if (override.description !== undefined) setDescription(override.description);
        if (override.description_zh !== undefined) setDescriptionZh(override.description_zh);
        if (override.transportType !== undefined) setTransportType(override.transportType);
        if (override.command !== undefined) setCommand(override.command);
        if (override.defaultArgs !== undefined) setDefaultArgsText(override.defaultArgs.join('\n'));
        if (override.url !== undefined) setUrl(override.url);
        if (override.authType !== undefined) setAuthType(override.authType);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [initial?.id]);

  // ── 「设为默认 MCP」：读当前状态 ────────────────────────────────────
  //
  // 真源 = `services/mcp/defaultServer.ts`（单选）。
  // 这里读一次「它是不是当前默认」，开关的初始状态 = 该结果。
  useEffect(() => {
    if (!initial) return;
    let mounted = true;
    (async () => {
      await hydrateDefaultMcp();
      await mcpRegistry.init();
      if (!mounted) return;
      const currentId = resolveDefaultMcpId(mcpRegistry.getAllServers());
      const isCurrent = currentId === initial.id;
      setIsDefault(isCurrent);
      setWasDefault(isCurrent);
    })();
    return () => {
      mounted = false;
    };
  }, [initial?.id]);

  // ── derived ────────────────────────────────────────────────────────
  const isStdio = transportType === 'stdio';
  const registryRequired = initial?.requiredEnvKeys ?? [];
  const registryOptional = initial?.optionalEnvKeys ?? [];

  // v1.0.10 round 7 — every field (name, command, args, transport,
  // authType, etc.) is editable in install-system mode too, not just env
  // vars. Users configuring a system MCP should be able to override the
  // default command, args, transport type, or auth type when their
  // environment requires it (e.g. swap a stdio server to HTTP, or change
  // auth from 'api_key' to 'http_header' for GitLab). The values are
  // persisted as a per-server override in localStorage; the bridge picks
  // up the relevant ones via /api/mcp/env.
  const fieldsReadOnly = isReadOnly;

  const title =
    mode === 'create-enterprise'
      ? '新建 MCP 服务器'
      : mode === 'edit-enterprise'
        ? `编辑 MCP 服务器（${initial?.name_zh || initial?.name || ''}）`
        : mode === 'install-system'
          ? `安装 ${initial?.name_zh || initial?.name || ''}`
          : initial?.name_zh || initial?.name || 'MCP 服务器';

  const submitLabel =
    mode === 'install-system' ? '安装' :
    mode === 'create-enterprise' ? '创建' : '保存';

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── submit handler ─────────────────────────────────────────────────
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      // Collect final env map: registry keys (required + optional) with
      // values read from `envValues`, PLUS user-added custom env vars read
      // from `customEnv` directly (CustomEnvRow keeps its own state).
      const finalEnv: Record<string, string> = {};
      for (const k of registryRequired) {
        const v = envValues[k]?.trim();
        if (v) finalEnv[k] = v;
      }
      for (const k of registryOptional) {
        const v = envValues[k]?.trim();
        if (v) finalEnv[k] = v;
      }
      for (const r of customEnv) {
        const k = r.key.trim();
        const v = r.value.trim();
        if (k && v) finalEnv[k] = v;
      }

      // Validate: in install-system mode, all required keys must have values.
      if (mode === 'install-system' && initial) {
        const missing = registryRequired.filter((k) => !envValues[k]?.trim());
        if (missing.length > 0) {
          throw new Error(`请填写所有必需环境变量：${missing.join(', ')}`);
        }
      }

      // Build server config payload
      //
      // ⚠️ 名称的两个字段必须**都非空**：
      //   · `name`（英文标识）被搜索（`s.name.toLowerCase()`）等处直接当字符串用
      //     ⇒ 空值会把它变成 undefined ⇒ 搜索时崩。
      //   · `name_zh`（显示名）是卡片 / 横幅 / 工具目录上看到的那个
      //     ⇒ 空值会让卡片退化成英文名（用户又看到「名字对不上」）。
      const finalDisplayName = displayName.trim() || nameEn.trim();
      const finalName = nameEn.trim() || finalDisplayName;
      const payload: MCPServerConfig = {
        ...(initial ?? { id: `enterprise-${Date.now()}` } as MCPServerConfig),
        name: finalName,
        name_zh: finalDisplayName || undefined,
        description: description.trim(),
        description_zh: descriptionZh.trim() || undefined,
        category: initial?.category ?? 'enterprise',
        transportType,
        command: isStdio ? command.trim() || undefined : undefined,
        defaultArgs: isStdio
          ? defaultArgsText
              .split('\n')
              .map((a) => a.trim())
              .filter(Boolean)
          : undefined,
        url: !isStdio ? url.trim() || undefined : undefined,
        authType,
        requiredEnvKeys: isInstall
          ? registryRequired
          : customEnv
              .filter((r) => r.key && r.value)
              .map((r) => r.key),
        optionalEnvKeys: isInstall ? registryOptional : [],
        type: initial?.type ?? (mode === 'create-enterprise' ? 'enterprise' : 'system'),
        enabled: initial?.enabled ?? false,
      };

      // Persist env vars
      if (initial) {
        await saveEnvVars(initial.id, finalEnv);
      }

      // v1.0.10 round 7 — for system MCPs, persist editable overrides
      // (command, args, transport, authType, etc.) to localStorage so
      // re-opening the form shows the user's changes. The bridge still
      // reads the static registry JSON; the override is rendered-side
      // only at this stage (push to sidecar is a future round).
      if (mode === 'install-system' && initial) {
        const override: McpServerOverride = {
          name: finalName,
          name_zh: finalDisplayName || undefined,
          description: description.trim() || undefined,
          description_zh: descriptionZh.trim() || undefined,
          transportType,
          command: isStdio ? command.trim() || undefined : undefined,
          defaultArgs: isStdio
            ? defaultArgsText.split('\n').map((a) => a.trim()).filter(Boolean)
            : undefined,
          url: !isStdio ? url.trim() || undefined : undefined,
          authType,
        };
        await setMcpOverride(initial.id, override);
      }

      // ── 「设为默认 MCP」落盘（单选；用户主动取消 ⇒ 明确置为「无默认」）──
      //
      // ⚠️ 只在**用户动过开关**时才写：
      //   · 打开 ⇒ 它成为默认（旧的自动失效，因为存的是单条 id）
      //   · 关闭且它原本就是默认 ⇒ 明确取消默认（不是「回到未设置」）
      if (initial) {
        if (isDefault) {
          await setDefaultMcpId(initial.id);
        } else if (wasDefault) {
          await clearDefaultMcpId();
        }
      }

      // For install-system: start the server with env + enable
      if (mode === 'install-system' && initial && payload.command) {
        // v1.0.10 round 7 — push env into the sidecar's process.env so
        // the clawdao-mcp-bridge extension can spawn the MCP subprocess
        // with the API key. Without this sync, the renderer keeps the
        // env in localStorage but the sidecar sees nothing — every MCP
        // call fails with "env not set". The route handler reads
        // `process.env.CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` to build the
        // spawn env map (see extensions/clawdao-mcp-bridge.ts).
        try {
          await pushMcpEnvToSidecar(payload.id, finalEnv, true);
        } catch (e) {
          console.warn('[McpServerForm] push env to sidecar failed (non-fatal):', e);
        }

        try {
          await mcpBridge.startServer(
            payload.id,
            payload.command,
            payload.defaultArgs ?? [],
            finalEnv,
          );
        } catch (e) {
          // v1.0.10 round 6 — auto-kick stale Rust plugin entries.
          //
          // Root cause: `tauri/plugins/mcp.rs:start_server` only checks
          // `processes.contains_key(id)` and refuses with "already
          // running" — but never calls `try_wait()` to verify the child
          // is alive. After a failed first install (env wrong, command not
          // found, fast exit), the HashMap entry is permanent until the app
          // restarts. Calling `stopServer` clears the slot and retries
          // succeeds without needing an app restart.
          const msg = e instanceof Error ? e.message : String(e);
          if (/already running/i.test(msg)) {
            console.warn('[McpServerForm] stale plugin entry for', payload.id, '— kicking');
            try {
              await mcpBridge.stopServer(payload.id);
            } catch {
              // stopServer may itself fail on already-dead state; safe to ignore
            }
            await mcpBridge.startServer(
              payload.id,
              payload.command,
              payload.defaultArgs ?? [],
              finalEnv,
            );
          } else {
            console.warn('[McpServerForm] startServer failed:', e);
            throw e;
          }
        }
      }

      await onSubmitted?.(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  // ── env row helpers ──────────────────────────────────────────────
  const setEnvValue = (k: string, v: string) => {
    setEnvValues((prev) => ({ ...prev, [k]: v }));
  };
  const addCustomEnv = () => setCustomEnv((p) => [...p, { key: '', value: '' }]);
  const updateCustomEnv = (
    idx: number,
    patch: Partial<{ key: string; value: string }>,
  ) => {
    setCustomEnv((p) => p.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };
  const removeCustomEnv = (idx: number) => {
    setCustomEnv((p) => p.filter((_, i) => i !== idx));
  };

  // ── render ────────────────────────────────────────────────────────
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-claude-surface rounded-xl shadow-modal w-[90vw] max-w-xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-medium text-claude-text">{title}</h3>
          <button
            type="button"
            onClick={onCancel}
            className="text-claude-textSecondary hover:text-claude-text text-xl leading-none"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* ── 显示名（列表卡片 / 顶部横幅上看到的那一个）─────────── */}
          {/*
            ⚠️ 故意**不**加 required：显示名留空时提交会自动回落到英文标识
            （`finalDisplayName = displayName.trim() || nameEn.trim()`），
            卡片上永远有一个非空名字 ⇒ 不会出现「卡片标题空着」。
          */}
          <Field
            label="服务名称"
            help={isReadOnly ? undefined : '显示在列表卡片与顶部横幅上'}
          >
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="例如：亿检链MCP"
              readOnly={fieldsReadOnly}
              className={inputCls(fieldsReadOnly)}
            />
          </Field>

          {/* ── 英文标识 ─────────────────────────────────────── */}
          <Field
            label="服务标识（英文名）"
            required={!isReadOnly}
            help={isReadOnly ? undefined : '英文，作为 server-id 候选'}
          >
            <input
              type="text"
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              placeholder="My Enterprise MCP"
              readOnly={fieldsReadOnly}
              required={!isReadOnly}
              className={inputCls(fieldsReadOnly)}
            />
          </Field>

          {/* ── 设为默认 MCP（全仓单选；真源 defaultServer.ts）──── */}
          {!isReadOnly && (
            <McpDefaultSwitch
              checked={isDefault}
              onToggle={() => setIsDefault((v) => !v)}
            />
          )}

          {/* ── description (EN) ─────────────────────────── */}
          <Field label="描述">
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="这个 MCP 服务器的功能..."
              rows={2}
              readOnly={fieldsReadOnly}
              className={inputCls(fieldsReadOnly) + ' resize-none'}
            />
          </Field>

          {/* ── description (ZH) ─────────────────────────── */}
          <Field label="描述（中文）">
            <textarea
              value={descriptionZh}
              onChange={(e) => setDescriptionZh(e.target.value)}
              placeholder="中文描述..."
              rows={2}
              readOnly={fieldsReadOnly}
              className={inputCls(fieldsReadOnly) + ' resize-none'}
            />
          </Field>

          {/* ── transport ─────────────────────────────────── */}
          <Field label="传输类型">
            <select
              value={transportType}
              onChange={(e) => setTransportType(e.target.value as MCPServerConfig['transportType'])}
              disabled={fieldsReadOnly}
              className={inputCls(fieldsReadOnly)}
            >
              <option value="stdio">stdio（标准输入输出）</option>
              <option value="streamable_http">HTTP Streamable</option>
              <option value="http">HTTP</option>
              <option value="sse">SSE（服务器推送事件）</option>
            </select>
          </Field>

          {/* ── stdio: command + args ─────────────────────── */}
          {isStdio && (
            <>
              <Field label="命令" required={!isReadOnly}>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                  readOnly={fieldsReadOnly}
                  required={!isReadOnly}
                  className={inputCls(fieldsReadOnly)}
                />
              </Field>
              <Field
                label="参数"
                help="每行一个 token，例如 -y 和 包名各占一行"
              >
                <textarea
                  value={defaultArgsText}
                  onChange={(e) => setDefaultArgsText(e.target.value)}
                  placeholder={'-y\nminimax-mcp-js'}
                  rows={3}
                  readOnly={fieldsReadOnly}
                  className={inputCls(fieldsReadOnly) + ' resize-none font-mono text-xs'}
                />
              </Field>
            </>
          )}

          {/* ── http/sse: url ─────────────────────────────── */}
          {!isStdio && (
            <Field label="服务 URL" required={!isReadOnly}>
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://your-mcp-server.example.com/mcp"
                readOnly={fieldsReadOnly}
                required={!isReadOnly}
                className={inputCls(fieldsReadOnly)}
              />
            </Field>
          )}

          {/* ── auth ──────────────────────────────────────── */}
          <Field label="认证方式">
            <select
              value={authType}
              onChange={(e) => setAuthType(e.target.value as MCPServerConfig['authType'])}
              disabled={fieldsReadOnly}
              className={inputCls(fieldsReadOnly)}
            >
              <option value="none">无需认证</option>
              <option value="api_key">API Key</option>
              <option value="bearer_token">Bearer Token</option>
              <option value="http_header">HTTP Header（自定义请求头，如 GitLab Private-Token）</option>
              <option value="oauth">OAuth</option>
            </select>
          </Field>

          {/* ── ENV VARS (unified per-key form, both modes) ── */}
          <McpEnvFields
            mode={mode}
            isInstall={isInstall}
            isReadOnly={isReadOnly}
            registryRequired={registryRequired}
            registryOptional={registryOptional}
            customEnv={customEnv}
            envValues={envValues}
            initialId={initial?.id}
            setEnvValue={setEnvValue}
            updateCustomEnv={updateCustomEnv}
            removeCustomEnv={removeCustomEnv}
            addCustomEnv={addCustomEnv}
          />

          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* ── footer ─────────────────────────────────────── */}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accent/90 transition-colors disabled:opacity-60"
            >
              {submitting ? `${submitLabel}中…` : submitLabel}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="flex-1 px-4 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors disabled:opacity-60"
            >
              取消
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default McpServerForm;
