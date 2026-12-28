/**
 * `components/model-management/ModelContextWindowSelector.tsx` ——
 * **按模型选择上下文窗口**（2026-12-27 用户截图批注）。
 *
 * ## 它解决什么
 *
 * 真机：`aliyun/deepseek-v4.1-flash-1214` 在 `models.json` 里没有声明
 * `contextWindow`，pi-ai 内置目录里也没有这个 id ⇒ SDK 兜底 `?? 128000`
 * ⇒ 药丸显示「上下文 128k」、70% 裁剪 / 自动压缩 / 截断归因全按 128k 算，
 * 而模型实际支持 1M 上下文。
 *
 * 后端链路（声明 → `providerSync` → `models.json` → SDK → 药丸 & 护栏）
 * 早已支持 `entry.modelMeta[modelId].contextWindow`，但**没有 UI 入口**，
 * 用户只能在模型管理页眼看 128k 却改不了。
 *
 * 本组件提供与「档位选择」同款的入口：
 *   - `自动`：不写 `modelMeta`，交给 `resolveContextWindow()` 按模型真值判断
 *     （内置目录 / 已知模型真值表 / 本地保守值；未知远程仍落 SDK 128k）；
 *   - `300K / 600K / 1M`（远程）或 `32K / 64K / 128K / 256K`（本地）：
 *     显式声明一个窗口，可按预算主动收窄（例如选 300K 控制单次成本）；
 *   - `自定义`：输入任意正整数 tokens。
 *
 * ⚠️ 单一机制：本组件**不自己算窗口、不自己写盘**，只产出
 * `ModelEntry['modelMeta']`，由 ModelTab 走 `updateModel` + `persistModels`
 * 这一条既有链路落盘并同步 sidecar。
 *
 * @module components/model-management/ModelContextWindowSelector
 */
import React, { useState } from 'react';

import type { ModelEntry } from '../../services/llm';
import { isOllamaFamilyEntry } from '../../services/llm/ollamaCapabilities';
import { LocalContextWindowHint } from './LocalContextWindowHint';

/** 远程模型的常用档位（tokens）。 */
export const REMOTE_CONTEXT_WINDOW_PRESETS = [300_000, 600_000, 1_000_000] as const;
/** 本地模型的常用档位（tokens）。 */
export const LOCAL_CONTEXT_WINDOW_PRESETS = [32_768, 65_536, 131_072, 262_144] as const;

export function formatWindowLabel(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens >= 1_000 && tokens % 1_000 === 0) return `${tokens / 1_000}K`;
  return `${tokens.toLocaleString()}`;
}

/**
 * 纯函数：把某个模型的窗口声明写进 / 移出 `modelMeta`。
 *
 * `undefined` = 回「自动」；保留同模型已有的 `maxTokens` / `capabilities`。
 */
export function withContextWindow(
  modelMeta: ModelEntry['modelMeta'],
  modelId: string,
  contextWindow?: number,
): ModelEntry['modelMeta'] {
  const next: NonNullable<ModelEntry['modelMeta']> = { ...(modelMeta ?? {}) };
  const prev = { ...(next[modelId] ?? {}) };
  if (contextWindow === undefined) {
    delete prev.contextWindow;
  } else {
    prev.contextWindow = contextWindow;
  }
  if (Object.keys(prev).length === 0) delete next[modelId];
  else next[modelId] = prev;
  return next;
}

export interface ModelContextWindowSelectorProps {
  entry: ModelEntry;
  modelId: string;
  /** 提交新的 `modelMeta`（ModelTab 负责 dispatch + persistModels）。 */
  onCommit: (modelMeta: ModelEntry['modelMeta']) => void;
}

export const ModelContextWindowSelector: React.FC<ModelContextWindowSelectorProps> = ({
  entry,
  modelId,
  onCommit,
}) => {
  const declared = entry.modelMeta?.[modelId]?.contextWindow;
  const isLocal = entry.category === 'local';
  const presets = isLocal ? LOCAL_CONTEXT_WINDOW_PRESETS : REMOTE_CONTEXT_WINDOW_PRESETS;
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const commit = (next?: number) => {
    setError(null);
    onCommit(withContextWindow(entry.modelMeta, modelId, next));
  };

  const submitCustom = () => {
    const value = Number(customText.replace(/[,\s_]/g, ''));
    if (!Number.isSafeInteger(value) || value <= 0 || value > 10_000_000) {
      setError('请输入 1 ~ 10,000,000 之间的整数 tokens');
      return;
    }
    setCustomOpen(false);
    commit(value);
  };

  const selectValue = customOpen
    ? 'custom'
    : declared === undefined
      ? 'auto'
      : presets.some((p) => p === declared)
        ? String(declared)
        : 'custom';

  return (
    <div className="space-y-1" data-testid="model-context-window-selector">
      <div className="flex items-center gap-1.5 text-xs text-gray-500 flex-wrap">
        <span>{modelId}</span>
        <span className="opacity-50">·</span>
        <span>上下文窗口</span>
        <select
          aria-label={`${modelId} 上下文窗口`}
          data-testid="model-context-window-select"
          value={selectValue}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'auto') {
              setCustomOpen(false);
              commit(undefined);
              return;
            }
            if (v === 'custom') {
              setCustomText(declared !== undefined ? String(declared) : '');
              setCustomOpen(true);
              return;
            }
            setCustomOpen(false);
            commit(Number(v));
          }}
          className="px-1.5 py-0.5 rounded border border-claude-border bg-claude-surfaceInset text-claude-text"
        >
          <option value="auto">自动（按模型判断）</option>
          {presets.map((p) => (
            <option key={p} value={p}>
              {formatWindowLabel(p)} ({p.toLocaleString()})
            </option>
          ))}
          <option value="custom">自定义…</option>
        </select>
        {customOpen && (
          <span className="inline-flex items-center gap-1">
            <input
              type="text"
              inputMode="numeric"
              aria-label={`${modelId} 自定义上下文窗口 tokens`}
              data-testid="model-context-window-custom"
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="tokens"
              className="w-24 px-1.5 py-0.5 rounded border border-claude-border bg-claude-surfaceInset text-claude-text"
            />
            <button
              type="button"
              onClick={submitCustom}
              className="px-2 py-0.5 rounded bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20"
            >
              确定
            </button>
          </span>
        )}
      </div>
      {error && <div className="text-xs text-red-500">{error}</div>}
      {declared !== undefined ? (
        <div className="text-xs text-gray-500" data-testid="model-context-window-declared">
          已声明 {declared.toLocaleString()} tokens（优先级最高；新会话生效，正在运行的会话需新建或重载）
        </div>
      ) : isLocal ? (
        <LocalContextWindowHint modelId={modelId} isOllama={isOllamaFamilyEntry(entry)} />
      ) : null}
    </div>
  );
};

export default ModelContextWindowSelector;
