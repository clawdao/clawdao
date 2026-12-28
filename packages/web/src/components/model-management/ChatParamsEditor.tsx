/**
 * components/model-management/ChatParamsEditor.tsx
 *
 * v1.0.25 fix-llm-chat-params — Dynamic editor for ModelEntry.chatParams.
 *
 * Reads a `chatParams` map and renders one control per key found in
 * `CHAT_PARAM_META` (using meta.kind / meta.group / meta.min/max/options).
 * Unregistered keys go into a "高级 / vendor 私有" raw key/value section
 * so newly-added vendor params still get a path to the UI without
 * schema changes.
 *
 * Opt-in model (2026-08-13 completion): fields render only when their
 * key exists in the map, so the form starts empty for a fresh
 * character/entry. Both directions are now wired:
 *   - "添加参数" dropdown inserts any unused registered param with a
 *     sensible default (per meta.kind).
 *   - Each rendered field has a ✕ remove button (hidden when locked),
 *     and select "（不设置）" now actually unsets (removes) the key.
 *   - The vendor-private section has an add row (key + value), with
 *     type coercion shared between add and edit (`coerceRawValue`).
 *
 * Pure: takes `value` and `onChange`. Caller wires it to Redux or local
 * form state.
 *
 * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md §7
 */
import React, { useMemo, useState } from 'react';
import {
  CHAT_PARAM_META,
  type ChatParamMeta,
  type ParamGroup,
} from '../../services/llm';
import type { ChatParamsMap } from '../../services/llm';

export interface ChatParamsEditorProps {
  value: ChatParamsMap;
  onChange: (next: ChatParamsMap) => void;
  /** Optional className applied to the root. */
  className?: string;
}

/**
 * Type coercion shared by the vendor-private add row and edit inputs:
 * numbers / booleans are preserved, empty string means "unset".
 */
export function coerceRawValue(input: string): unknown {
  if (input === '') return undefined;
  if (input === 'true') return true;
  if (input === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(input)) return parseFloat(input);
  return input;
}

/**
 * Initial value when the user opts a registered param in via the
 * "添加参数" dropdown. The field renders immediately with this value;
 * the user then edits it (or removes the key again via ✕).
 */
export function defaultValueForMeta(meta: ChatParamMeta): unknown {
  switch (meta.kind) {
    case 'slider':
    case 'number':
      return meta.min ?? 0;
    case 'toggle':
      return false;
    case 'select':
      return meta.options?.[0]?.value ?? '';
    default:
      return '';
  }
}

/** Small ✕ affordance rendered next to a field label to remove the key. */
function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="移除该参数"
      className="ml-2 text-xs text-claude-textSecondary hover:text-red-500"
    >
      ✕
    </button>
  );
}

/** Render a single field based on ChatParamMeta.kind. */
function MetaField({
  meta,
  value,
  onChange,
  onRemove,
}: {
  meta: ChatParamMeta;
  value: unknown;
  onChange: (next: unknown) => void;
  onRemove?: () => void;
}) {
  const isLocked = meta.locked === true;
  const remove = !isLocked && onRemove ? <RemoveButton onClick={onRemove} /> : null;

  if (meta.kind === 'slider') {
    const num = typeof value === 'number' ? value : (meta.min ?? 0);
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-claude-text">
            {meta.label}
            {isLocked && (
              <span className="ml-2 text-xs text-gray-500" title={meta.lockReason ?? 'vendor 限制'}>
                🔒 锁定
              </span>
            )}
            {remove}
          </label>
          <span className="text-xs text-claude-textSecondary">{num}</span>
        </div>
        <input
          type="range"
          min={meta.min ?? 0}
          max={meta.max ?? 1}
          step={meta.step ?? 0.1}
          value={num}
          disabled={isLocked}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="w-full"
        />
        {meta.hint && <p className="text-xs text-claude-textSecondary">{meta.hint}</p>}
      </div>
    );
  }

  if (meta.kind === 'number') {
    const num = typeof value === 'number' ? value : 0;
    return (
      <div className="space-y-1">
        <label className="text-sm font-medium text-claude-text">
          {meta.label}
          {isLocked && <span className="ml-2 text-xs text-gray-500">🔒 锁定</span>}
          {remove}
        </label>
        <input
          type="number"
          min={meta.min ?? 0}
          max={meta.max ?? undefined}
          value={num}
          disabled={isLocked}
          onChange={(e) => {
            const v = e.target.value === '' ? undefined : parseFloat(e.target.value);
            onChange(v);
          }}
          className="w-full px-2 py-1 border border-claude-border rounded text-sm"
        />
        {meta.hint && <p className="text-xs text-claude-textSecondary">{meta.hint}</p>}
      </div>
    );
  }

  if (meta.kind === 'select') {
    const str = typeof value === 'string' ? value : '';
    return (
      <div className="space-y-1">
        <label className="text-sm font-medium text-claude-text">
          {meta.label}
          {isLocked && <span className="ml-2 text-xs text-gray-500">🔒 锁定</span>}
          {remove}
        </label>
        <select
          value={str}
          disabled={isLocked}
          // "（不设置）" means truly unset: remove the key from the map.
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          className="w-full px-2 py-1 border border-claude-border rounded text-sm bg-white"
        >
          <option value="">（不设置）</option>
          {(meta.options ?? []).map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
        {meta.hint && <p className="text-xs text-claude-textSecondary">{meta.hint}</p>}
      </div>
    );
  }

  if (meta.kind === 'toggle') {
    const bool = value === true;
    return (
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm font-medium text-claude-text">
          <input
            type="checkbox"
            checked={bool}
            disabled={isLocked}
            onChange={(e) => onChange(e.target.checked)}
          />
          {meta.label}
          {isLocked && <span className="ml-1 text-xs text-gray-500">🔒 锁定</span>}
          {remove}
        </label>
        {meta.hint && <p className="text-xs text-claude-textSecondary">{meta.hint}</p>}
      </div>
    );
  }

  // text (default)
  const str = typeof value === 'string' ? value : '';
  return (
    <div className="space-y-1">
      <label className="text-sm font-medium text-claude-text">
        {meta.label}
        {isLocked && <span className="ml-2 text-xs text-gray-500">🔒 锁定</span>}
        {remove}
      </label>
      <textarea
        value={str}
        disabled={isLocked}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        className="w-full px-2 py-1 border border-claude-border rounded text-sm font-mono"
      />
      {meta.hint && <p className="text-xs text-claude-textSecondary">{meta.hint}</p>}
    </div>
  );
}

/** Raw key/value editor for unregistered (vendor-private) keys. */
function RawKeyValueSection({
  raw,
  onChange,
}: {
  raw: ChatParamsMap;
  onChange: (next: ChatParamsMap) => void;
}) {
  const entries = Object.entries(raw);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [hint, setHint] = useState<string | null>(null);

  const addEntry = () => {
    const key = newKey.trim();
    const valueInput = newValue.trim();
    if (!key) {
      setHint('请输入字段名');
      return;
    }
    if (key in CHAT_PARAM_META) {
      setHint(`「${key}」是已注册参数，请通过上方「添加参数」下拉框使用`);
      return;
    }
    if (key in raw) {
      setHint(`字段 ${key} 已存在，直接在上方编辑即可`);
      return;
    }
    if (!valueInput) {
      setHint('请输入字段值（数字 / true / false / 字符串）');
      return;
    }
    onChange({ ...raw, [key]: coerceRawValue(valueInput) });
    setNewKey('');
    setNewValue('');
    setHint(null);
  };

  return (
    <div className="space-y-2">
      {entries.length === 0 && (
        <p className="text-xs text-claude-textSecondary italic">
          暂无 vendor 私有字段，可在下方添加（如厂商文档中的未注册参数）。
        </p>
      )}
      {entries.map(([k, v]) => (
        <div key={k} className="flex items-center gap-2">
          <code className="text-xs font-mono text-claude-text bg-claude-surface px-2 py-1 rounded min-w-[120px]">
            {k}
          </code>
          <input
            type="text"
            value={v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)}
            onChange={(e) => {
              // Re-merge from the current raw map (not from string)
              onChange({ ...raw, [k]: coerceRawValue(e.target.value) });
            }}
            className="flex-1 px-2 py-1 border border-claude-border rounded text-xs font-mono"
          />
          <button
            type="button"
            onClick={() => {
              const next = { ...raw };
              delete next[k];
              onChange(next);
            }}
            className="text-xs text-red-500 hover:underline"
          >
            删除
          </button>
        </div>
      ))}

      {/* Add row: the only path to introduce a new vendor-private key. */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={newKey}
          onChange={(e) => { setNewKey(e.target.value); setHint(null); }}
          placeholder="字段名（如 enable_search）"
          className="w-[160px] px-2 py-1 border border-claude-border rounded text-xs font-mono"
        />
        <input
          type="text"
          value={newValue}
          onChange={(e) => { setNewValue(e.target.value); setHint(null); }}
          placeholder="值（数字 / true / false / 字符串）"
          className="flex-1 px-2 py-1 border border-claude-border rounded text-xs font-mono"
        />
        <button
          type="button"
          onClick={addEntry}
          className="text-xs px-2 py-1 border border-claude-border rounded text-claude-textSecondary hover:text-claude-accent hover:border-claude-accent/50"
        >
          添加
        </button>
      </div>
      {hint && <p className="text-xs text-amber-600">{hint}</p>}
    </div>
  );
}

const GROUP_LABELS: Record<ParamGroup, string> = {
  sampling: '采样参数',
  length: '输出长度',
  reasoning: '推理 / 思考',
  tools: '工具调用',
  advanced: '高级 / vendor 私有',
};

export const ChatParamsEditor: React.FC<ChatParamsEditorProps> = ({
  value,
  onChange,
  className,
}) => {
  const grouped = useMemo(() => {
    const result: Record<ParamGroup, ChatParamMeta[]> = {
      sampling: [], length: [], reasoning: [], tools: [], advanced: [],
    };
    for (const meta of Object.values(CHAT_PARAM_META)) {
      // Only render meta if the value map declares this key (so the form
      // doesn't show fields the user hasn't opted into).
      if (meta.key in value) {
        result[meta.group].push(meta);
      }
    }
    return result;
  }, [value]);

  const registeredKeys = new Set(Object.keys(CHAT_PARAM_META));
  const rawKeys = Object.keys(value).filter((k) => !registeredKeys.has(k));
  const rawSection: ChatParamsMap = {};
  for (const k of rawKeys) rawSection[k] = value[k];

  const setKey = (key: string, next: unknown) => {
    if (next === undefined) {
      const { [key]: _, ...rest } = value;
      onChange(rest);
    } else {
      onChange({ ...value, [key]: next });
    }
  };

  // Registered params not yet present in the map — offered via the
  // "添加参数" dropdown so the opt-in loop is complete (add ↔ remove).
  const [pendingKey, setPendingKey] = useState('');
  const unusedByGroup = useMemo(() => {
    const result: Record<ParamGroup, ChatParamMeta[]> = {
      sampling: [], length: [], reasoning: [], tools: [], advanced: [],
    };
    for (const meta of Object.values(CHAT_PARAM_META)) {
      if (!(meta.key in value)) result[meta.group].push(meta);
    }
    return result;
  }, [value]);
  const hasUnused = Object.values(unusedByGroup).some((list) => list.length > 0);

  const addRegistered = () => {
    const meta = CHAT_PARAM_META[pendingKey];
    if (!meta) return;
    setKey(meta.key, defaultValueForMeta(meta));
    setPendingKey('');
  };

  return (
    <div className={className ?? 'space-y-4'}>
      {hasUnused && (
        <div className="flex items-center gap-2">
          <select
            value={pendingKey}
            onChange={(e) => setPendingKey(e.target.value)}
            className="flex-1 px-2 py-1 border border-claude-border rounded text-xs bg-white"
          >
            <option value="">选择要添加的注册参数（top_p / reasoning / thinking …）</option>
            {(Object.entries(unusedByGroup) as [ParamGroup, ChatParamMeta[]][])
              .filter(([, metas]) => metas.length > 0)
              .map(([group, metas]) => (
                <optgroup key={group} label={GROUP_LABELS[group]}>
                  {metas.map((meta) => (
                    <option key={meta.key} value={meta.key}>
                      {meta.label}（{meta.key}）
                    </option>
                  ))}
                </optgroup>
              ))}
          </select>
          <button
            type="button"
            onClick={addRegistered}
            disabled={!pendingKey}
            className="text-xs px-2 py-1 border border-claude-border rounded text-claude-textSecondary hover:text-claude-accent hover:border-claude-accent/50 disabled:opacity-50"
          >
            添加
          </button>
        </div>
      )}

      {(Object.entries(grouped) as [ParamGroup, ChatParamMeta[]][]).map(
        ([group, metas]) =>
          metas.length > 0 ? (
            <section key={group} className="space-y-3">
              <h4 className="text-sm font-semibold text-claude-text">
                {GROUP_LABELS[group]}
              </h4>
              <div className="space-y-3 pl-2 border-l-2 border-claude-border">
                {metas.map((meta) => (
                  <MetaField
                    key={meta.key}
                    meta={meta}
                    value={value[meta.key]}
                    onChange={(v) => setKey(meta.key, v)}
                    onRemove={() => setKey(meta.key, undefined)}
                  />
                ))}
              </div>
            </section>
          ) : null,
      )}

      <section className="space-y-2">
        <h4 className="text-sm font-semibold text-claude-text">
          {GROUP_LABELS.advanced}
          <span className="ml-2 text-xs text-claude-textSecondary font-normal">
            vendor 私有 / 未注册字段
          </span>
        </h4>
        <RawKeyValueSection
          raw={rawSection}
          onChange={(next) => {
            // Merge with the registered keys
            const merged: ChatParamsMap = {};
            for (const k of Object.keys(value)) {
              if (registeredKeys.has(k)) merged[k] = value[k];
            }
            onChange({ ...merged, ...next });
          }}
        />
      </section>
    </div>
  );
};
