/**
 * v1.0.23 — Embedding capability routing layer.
 *
 * Resolves the active embedding provider+model via `selectProviderFor`.
 * Real RAG consumer arrives in v1.2; this module exists so v1.0.24's
 * attemptState engine can rank facts via embeddings without taking on a
 * new dependency.
 */

import {
  selectProviderFor,
  defaultModelFor,
  type Provider,
  type ProviderCapability,
  type ProviderSelection,
} from '@clawdao/shared-utils';

export interface EmbeddingRequest {
  input: string | string[];
}

export interface EmbeddingResult {
  vectors: number[][];
  model: string;
  provider: string;
  dimensions: number;
}

export interface ProviderEmbeddingImplementation {
  requiresApiKey?: boolean;
  embed(
    req: EmbeddingRequest,
    provider: Provider,
    modelId: string,
    apiKey: string,
  ): Promise<EmbeddingResult>;
}

const EMBEDDING_IMPLEMENTATIONS: Record<string, ProviderEmbeddingImplementation> = {
  openai: {
    requiresApiKey: true,
    async embed(req, provider, modelId, apiKey) {
      const res = await fetch(`${provider.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: modelId, input: req.input }),
      });
      if (!res.ok) {
        throw new Error(`OpenAI Embedding failed: ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as { data: { embedding: number[] }[] };
      const vectors = data.data.map((d) => d.embedding);
      const dimensions = vectors[0]?.length ?? 0;
      return { vectors, model: modelId, provider: provider.id, dimensions };
    },
  },
  qwen: {
    requiresApiKey: true,
    async embed(req, provider, modelId, apiKey) {
      const inputs = Array.isArray(req.input) ? req.input : [req.input];
      const vectors: number[][] = [];
      for (const text of inputs) {
        const res = await fetch(`${provider.baseUrl}/services/embeddings/text-embedding/v1`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model: modelId, input: { texts: [text] } }),
        });
        if (!res.ok) {
          throw new Error(`Qwen Embedding failed: ${res.status} ${res.statusText}`);
        }
        const data = (await res.json()) as { output: { embeddings: number[] }[] };
        vectors.push(data.output[0]?.embeddings ?? []);
      }
      const dimensions = vectors[0]?.length ?? 0;
      return { vectors, model: modelId, provider: provider.id, dimensions };
    },
  },
  gemini: {
    requiresApiKey: true,
    async embed(req, provider, modelId, apiKey) {
      const inputs = Array.isArray(req.input) ? req.input : [req.input];
      const res = await fetch(
        `${provider.baseUrl}/models/${modelId}:batchEmbedContents?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requests: inputs.map((text) => ({
              model: `models/${modelId}`,
              content: { parts: [{ text }] },
            })),
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`Gemini Embedding failed: ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as { embeddings: { values: number[] }[] };
      const vectors = data.embeddings.map((e) => e.values);
      const dimensions = vectors[0]?.length ?? 0;
      return { vectors, model: modelId, provider: provider.id, dimensions };
    },
  },
};

function readEnv(name: string): string {
  try {
    const v = (import.meta as any).env?.[name];
    if (v) return String(v);
  } catch {
    // not in Vite
  }
  if (typeof process !== 'undefined' && (process as any).env?.[name]) {
    return String((process as any).env[name]);
  }
  return '';
}

export async function embedTexts(
  selection: ProviderSelection,
  modelSelection: Partial<Record<ProviderCapability, string>>,
  req: EmbeddingRequest,
): Promise<EmbeddingResult | null> {
  const provider = selectProviderFor(selection, 'embedding');
  if (!provider) return null;
  const impl = EMBEDDING_IMPLEMENTATIONS[provider.id];
  if (!impl) return null;
  const apiKey = readEnv(provider.apiKeyEnv);
  if (impl.requiresApiKey !== false && !apiKey) return null;
  const modelId = modelSelection.embedding ?? defaultModelFor(provider, 'embedding');
  return impl.embed(req, provider, modelId, apiKey);
}

export const __test__ = { EMBEDDING_IMPLEMENTATIONS };
