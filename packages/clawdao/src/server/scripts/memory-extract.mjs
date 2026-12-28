/**
 * scripts/pi-gateway/src/scripts/memory-extract.mjs
 *
 * Memory extraction script — Phase 1 M1.2 of the memory system redesign.
 *
 * Reads conversation messages, asks an LLM to extract structured memories,
 * returns parsed JSON. The actual extraction intelligence lives in
 * `memory-extract.skill.md` (the system prompt loaded below). This script
 * is *just transport* — keep it dumb on purpose.
 *
 * Invoked via the Pi Gateway script registry:
 *   POST /api/scripts/run { name: 'memory-extract', input: {...} }
 *
 * Input shape — see memory-extract.skill.md
 * Output shape — same (validated minimally before return).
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
  const raw = await readFile(resolveSkillPath('memory-extract.skill.md'), 'utf-8');
  // Strip the YAML frontmatter — only the markdown body becomes the system prompt.
  const fmMatch = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  _skillBodyCache = fmMatch ? fmMatch[1].trim() : raw.trim();
  return _skillBodyCache;
}

/**
 * @typedef {Object} ExtractInput
 * @property {string} sessionId
 * @property {string} [scope]
 * @property {string|null} [scopeOwner]
 * @property {Array<{role:string, content:string}>} messages
 * @property {Array} [quickMemories]
 * @property {string} [model]
 * @property {string} [provider]
 * @property {string} [apiKey]
 */

export async function main(/** @type {ExtractInput} */ input) {
  // Basic shape validation — the renderer should send the right thing,
  // but failing loudly here saves debugging later.
  if (!input || typeof input !== 'object') {
    return { extracted: [], episode: null, scratchpad: null, _error: 'empty input' };
  }
  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    return { extracted: [], episode: null, scratchpad: null };
  }

  // When no API key or model is configured, skip the LLM call gracefully.
  // The caller (extractFromSession in llm.ts) already handles this case by
  // falling through to quick-rule extraction. This avoids noisy 403 errors
  // from the default provider (Anthropic) when the user hasn't configured one.
  if (!input.apiKey && !input.provider && !input.model) {
    return { extracted: [], episode: null, scratchpad: null };
  }

  const skill = await loadSkillBody();
  const userPayload = JSON.stringify(
    {
      sessionId: input.sessionId,
      scope: input.scope ?? 'global',
      scopeOwner: input.scopeOwner ?? null,
      messages: input.messages,
      quickMemories: input.quickMemories ?? [],
    },
    null,
    2,
  );

  const requestBody = {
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
  };

  const response = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: llmHeaders(input, LLM_ENDPOINT),
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`LLM call failed: HTTP ${response.status} ${text.slice(0, 200)}`);
  }

  const body = await response.json();
  if (!body || body.success === false) {
    throw new Error(`LLM call failed: ${body?.error ?? 'unknown error'}`);
  }

  const text = typeof body.text === 'string' ? body.text : '';
  const parsed = safeParseJsonObject(text);
  if (!parsed) {
    // Be tolerant — if the model wrapped the JSON in a code fence or prose,
    // try to extract the first JSON object from anywhere in the text.
    const recovered = extractFirstJsonObject(text);
    if (recovered) return normalizeOutput(recovered);
    return { extracted: [], episode: null, scratchpad: null, _raw: text.slice(0, 500) };
  }

  return normalizeOutput(parsed);
}

// ── helpers ────────────────────────────────────────────────────────────────
// safeParseJsonObject / extractFirstJsonObject moved to ./json-recovery.mjs
// (review fix #32 — shared between memory-extract and daily-consolidate).

function normalizeOutput(obj) {
  return {
    extracted: Array.isArray(obj.extracted) ? obj.extracted : [],
    episode: obj.episode && typeof obj.episode === 'object' ? obj.episode : null,
    scratchpad: obj.scratchpad && typeof obj.scratchpad === 'object' ? obj.scratchpad : null,
  };
}
