/**
 * scripts/pi-gateway/src/scripts/daily-consolidate.mjs
 *
 * Daily memory consolidation script — Phase 5 M5.1 of the memory system redesign.
 *
 * Reads the live memory list (passed in by the renderer), asks an LLM to
 * propose deletions / merges / promotions per the rules in daily-consolidate.skill.md,
 * returns the proposal verbatim. The actual write-back (apply deletions, do
 * merges, push promotions through kb_add) happens in TypeScript on the
 * renderer side so the user has a chance to approve.
 */

import { readFile } from 'node:fs/promises';
// ⭐ v1.0.34 / plan 080 —— skill.md 的**唯一解析入口**。
//   打包后 `import.meta.url` 指向 `bin/launcher.js` ⇒ 旧的
//   `dirname(fileURLToPath(import.meta.url))` 会去 `bin/` 找 skill.md
//   ⇒ 真机 ENOENT ×744。解析顺序与依据见 skill-path.mjs 头注。
import { resolveSkillPath } from './skill-path.mjs';
import { safeParseJsonObject, extractFirstJsonObject } from './json-recovery.mjs';
import { llmHeaders, resolveLlmEndpoint } from './llm-auth.mjs';

// ⚠️ **在用到时**才解析（而不是模块加载时）：四个脚本都被内联进
//   `bin/launcher.js` ⇒ 顶层抛错会让**整个 sidecar 起不来**；
//   放进 `loadSkillBody()` 则保持原来的失败语义（该次脚本降级，进程仍活）。

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_PROVIDER = 'anthropic';
const LLM_ENDPOINT = resolveLlmEndpoint();

let _skillBodyCache = null;
async function loadSkillBody() {
  if (_skillBodyCache) return _skillBodyCache;
  const raw = await readFile(resolveSkillPath('daily-consolidate.skill.md'), 'utf-8');
  const m = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  _skillBodyCache = m ? m[1].trim() : raw.trim();
  return _skillBodyCache;
}

export async function main(input) {
  if (!input || typeof input !== 'object') {
    return { deletions: [], merges: [], promotions: [], notes: 'empty input' };
  }
  const memories = Array.isArray(input.memories) ? input.memories : [];
  if (memories.length === 0) {
    return { deletions: [], merges: [], promotions: [], notes: 'no memories to consolidate' };
  }

  // When no credentials are provided, skip the LLM call gracefully — mirrors
  // the guard in memory-extract.mjs. Without it the script would fire at the
  // hardcoded Anthropic default with no apiKey and the failure would only
  // surface as a silent entry in the consolidation report's errors array.
  // Credentials arrive via input (renderer resolves them from the model
  // store — see services/memory/llmCredentials.ts); when present they
  // override the DEFAULT_PROVIDER/DEFAULT_MODEL fallback below.
  if (!input.apiKey && !input.provider && !input.model) {
    return { deletions: [], merges: [], promotions: [], notes: 'skipped: no-credentials' };
  }

  // Trim per-memory payload to keep prompts manageable — drop very long content
  const compact = memories.slice(0, 500).map((m) => ({
    id: m.id,
    type: m.type,
    subject: m.subject ?? null,
    predicate: m.predicate ?? null,
    content: (m.content ?? '').slice(0, 400),
    scope: m.scope,
    scopeOwner: m.scopeOwner ?? null,
    tags: Array.isArray(m.tags) ? m.tags.slice(0, 8) : [],
    confidence: m.confidence ?? 0.7,
    importanceScore: m.importanceScore ?? 0.5,
    accessCount: m.accessCount ?? 0,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    kbSourceIds: Array.isArray(m.kbSourceIds) ? m.kbSourceIds : [],
    priority: m.priority,
  }));

  const skill = await loadSkillBody();
  const userPayload = JSON.stringify({ memories: compact }, null, 2);

  // input.provider/model/apiKey (resolved from the model store by the
  // renderer) override the hardcoded defaults; the defaults only apply when
  // the caller explicitly passes a partial credential set.
  const response = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: llmHeaders(input, LLM_ENDPOINT),
    body: JSON.stringify({
      provider: input.provider ?? DEFAULT_PROVIDER,
      model: input.model ?? DEFAULT_MODEL,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      api: input.api,
      messages: [
        { role: 'system', content: skill },
        { role: 'user', content: userPayload },
      ],
      temperature: 0.1,
      maxTokens: 8000,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`LLM call failed: HTTP ${response.status} ${text.slice(0, 200)}`);
  }
  const body = await response.json();
  if (body && body.success === false) {
    throw new Error(`LLM call failed: ${body.error ?? 'unknown'}`);
  }
  const text = typeof body.text === 'string' ? body.text : '';

  const parsed = safeParseJsonObject(text) ?? extractFirstJsonObject(text);
  if (!parsed) {
    return {
      deletions: [],
      merges: [],
      promotions: [],
      notes: 'unable to parse LLM response',
      _raw: text.slice(0, 500),
    };
  }
  return normalize(parsed);
}

// safeParseJsonObject / extractFirstJsonObject moved to ./json-recovery.mjs
// (review fix #32 — shared between memory-extract and daily-consolidate).

function normalize(obj) {
  return {
    deletions: Array.isArray(obj.deletions) ? obj.deletions.filter((d) => typeof d === 'string') : [],
    merges: Array.isArray(obj.merges) ? obj.merges : [],
    promotions: Array.isArray(obj.promotions) ? obj.promotions : [],
    notes: typeof obj.notes === 'string' ? obj.notes : undefined,
  };
}
