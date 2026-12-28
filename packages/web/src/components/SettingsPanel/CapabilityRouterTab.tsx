/**
 * v1.0.23 — Capability Router Tab
 *
 * Settings panel UI for the 5-capability selection (llm / omni / embedding /
 * tts / asr). Renders one row per capability with:
 *   - The list of providers that claim the capability
 *   - The selected provider id
 *   - The model id (free-text fallback; populated from provider.models[cap])
 *
 * A "Recommend" button runs `detectCapabilitiesFromEnv(import.meta.env)` to
 * auto-fill selections from keys the user has already configured.
 */

import React, { useState } from 'react';
import {
  ALL_CAPABILITIES,
  PROVIDER_CATALOG,
  findProvider,
  detectCapabilitiesFromEnv,
  defaultModelFor,
  type ProviderCapability,
  type ProviderSelection,
} from '@clawdao/shared-utils';

export interface CapabilityRouterTabProps {
  selection: ProviderSelection;
  modelSelection: Partial<Record<ProviderCapability, string>>;
  onChangeProvider: (capability: ProviderCapability, providerId: string) => void;
  onChangeModel: (capability: ProviderCapability, modelId: string) => void;
}

const CAPABILITY_LABELS: Record<ProviderCapability, { zh: string; en: string; hint: string }> = {
  llm: { zh: 'LLM（大语言模型）', en: 'LLM', hint: '聊天补全路由' },
  omni: { zh: 'Omni（全双工实时）', en: 'Omni', hint: '音频+视频全双工；v1.0.24+ 启用' },
  embedding: { zh: 'Embedding（向量）', en: 'Embedding', hint: '文本嵌入；v1.2 RAG 准备' },
  tts: { zh: 'TTS（语音合成）', en: 'TTS', hint: '文本→语音' },
  asr: { zh: 'ASR（语音识别）', en: 'ASR', hint: '语音→文本' },
};

function readViteEnv(): Record<string, string | undefined> {
  try {
    return (import.meta as any).env ?? {};
  } catch {
    return {};
  }
}

export const CapabilityRouterTab: React.FC<CapabilityRouterTabProps> = ({
  selection,
  modelSelection,
  onChangeProvider,
  onChangeModel,
}) => {
  const [lastRecommend, setLastRecommend] = useState<ProviderSelection | null>(null);

  const recommend = () => {
    const detected = detectCapabilitiesFromEnv(readViteEnv());
    setLastRecommend(detected);
    for (const cap of ALL_CAPABILITIES) {
      if (detected[cap]) onChangeProvider(cap, detected[cap]);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-claude-text">能力路由（v1.0.23）</h3>
          <p className="text-xs text-claude-textSecondary mt-1">
            为 5 种能力（LLM / Omni / Embedding / TTS / ASR）单独选择 Provider；一个 Provider 可覆盖多种能力。
          </p>
        </div>
        <button
          onClick={recommend}
          className="px-3 py-1.5 text-sm rounded-md bg-claude-accent text-white hover:bg-claude-accent/90"
        >
          推荐配置（从 .env 自动检测）
        </button>
      </div>

      {lastRecommend && (
        <div className="text-xs px-3 py-2 rounded-md bg-claude-surfaceInset text-claude-textSecondary">
          检测到：{ALL_CAPABILITIES.filter((c) => lastRecommend[c]).map((c) => CAPABILITY_LABELS[c].en).join('、') || '无'}
        </div>
      )}

      <div className="space-y-4">
        {ALL_CAPABILITIES.map((cap) => (
          <CapabilityRow
            key={cap}
            capability={cap}
            selection={selection}
            modelSelection={modelSelection}
            onChangeProvider={onChangeProvider}
            onChangeModel={onChangeModel}
          />
        ))}
      </div>

      <details className="text-xs text-claude-textSecondary">
        <summary className="cursor-pointer">查看完整 Provider 目录（{PROVIDER_CATALOG.length} 个）</summary>
        <table className="mt-3 w-full text-left">
          <thead>
            <tr className="border-b border-claude-border">
              <th className="py-1">Provider</th>
              <th className="py-1">Capabilities</th>
              <th className="py-1">API Key Env</th>
            </tr>
          </thead>
          <tbody>
            {PROVIDER_CATALOG.map((p) => (
              <tr key={p.id} className="border-b border-claude-border/40">
                <td className="py-1">{p.displayName}</td>
                <td className="py-1">{p.capabilities.join(', ')}</td>
                <td className="py-1 font-mono">{p.apiKeyEnv || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
};

interface CapabilityRowProps {
  capability: ProviderCapability;
  selection: ProviderSelection;
  modelSelection: Partial<Record<ProviderCapability, string>>;
  onChangeProvider: (capability: ProviderCapability, providerId: string) => void;
  onChangeModel: (capability: ProviderCapability, modelId: string) => void;
}

const CapabilityRow: React.FC<CapabilityRowProps> = ({
  capability,
  selection,
  modelSelection,
  onChangeProvider,
  onChangeModel,
}) => {
  const providers = PROVIDER_CATALOG.filter((p) => p.capabilities.includes(capability));
  const current = findProvider(selection[capability]) ?? providers[0];
  const currentModel = modelSelection[capability] ?? defaultModelFor(current, capability);
  const meta = CAPABILITY_LABELS[capability];

  return (
    <div className="rounded-lg border border-claude-border p-4 bg-claude-surface">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-sm font-medium text-claude-text">{meta.zh}</div>
          <div className="text-xs text-claude-textSecondary mt-0.5">{meta.hint}</div>
        </div>
        <span className="text-xs px-2 py-0.5 rounded-full bg-claude-surfaceInset text-claude-textSecondary">
          {providers.length} providers
        </span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs text-claude-textSecondary">Provider</span>
          <select
            value={selection[capability] ?? ''}
            onChange={(e) => onChangeProvider(capability, e.target.value)}
            className="mt-1 block w-full rounded-md bg-claude-bg border border-claude-border px-2 py-1.5 text-sm"
          >
            <option value="">— 自动（第一个声明此能力的 Provider）—</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="text-xs text-claude-textSecondary">Model</span>
          <input
            type="text"
            list={`models-${capability}`}
            value={currentModel}
            onChange={(e) => onChangeModel(capability, e.target.value)}
            placeholder={defaultModelFor(current, capability)}
            className="mt-1 block w-full rounded-md bg-claude-bg border border-claude-border px-2 py-1.5 text-sm"
          />
          <datalist id={`models-${capability}`}>
            {(current?.models[capability] ?? []).map((m) => (
              <option key={m.id} value={m.id} />
            ))}
          </datalist>
        </label>
      </div>
    </div>
  );
};
