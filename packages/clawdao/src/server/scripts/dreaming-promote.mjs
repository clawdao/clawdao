/**
 * scripts/dreaming-promote.mjs — Dreaming Deep 阶段晋升重写（v1.0.28 U5）。
 *
 * 输入已过打分门 + IM 确认门的候选记忆全文，请 LLM 做晋升重写：合并重复、
 * 提炼为长期记忆表述。每条产出必须带 sourceIds（源记忆 id 引用）——
 * 渲染侧 promotion.ts 的确定性安全闸会校验（丢失率 ≤25% / 源引用齐全 /
 * 长度预算），校验失败则零写回。
 *
 * 本脚本只做 IO + LLM 调用 + JSON 解析（§6 模式 A）；preimage 快照、
 * 校验、写回都在渲染侧 promotion.ts。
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
  const raw = await readFile(resolveSkillPath('dreaming-promote.skill.md'), 'utf-8');
  const m = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  _skillBodyCache = m ? m[1].trim() : raw.trim();
  return _skillBodyCache;
}

export async function main(input) {
  if (!input || typeof input !== 'object') {
    return { promotions: [], notes: 'empty input' };
  }
  const memories = Array.isArray(input.memories) ? input.memories : [];
  if (memories.length === 0) {
    return { promotions: [], notes: 'no candidates' };
  }
  // Guard mirrors daily-consolidate.mjs — credentials arrive via input
  // (renderer resolves them from the model store, llmCredentials.ts).
  if (!input.apiKey && !input.provider && !input.model) {
    return { promotions: [], notes: 'skipped: no-credentials' };
  }

  const knownIds = new Set(memories.map((m) => m.id).filter(Boolean));
  const compact = memories.slice(0, 50).map((m) => ({
    id: m.id,
    type: m.type,
    subject: m.subject ?? null,
    predicate: m.predicate ?? null,
    content: String(m.content ?? '').slice(0, 500),
    scope: m.scope,
    scopeOwner: m.scopeOwner ?? null,
    tags: Array.isArray(m.tags) ? m.tags.slice(0, 8) : [],
    importanceScore: m.importanceScore ?? 0.5,
  }));

  const skill = await loadSkillBody();
  const userPayload = JSON.stringify({ memories: compact }, null, 2);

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
    return { promotions: [], notes: 'unable to parse LLM response', _raw: text.slice(0, 500) };
  }
  return normalize(parsed, knownIds);
}

function normalize(obj, knownIds) {
  const promotions = Array.isArray(obj.promotions)
    ? obj.promotions.slice(0, 50).map((p) => ({
        winnerId: typeof p?.winnerId === 'string' && knownIds.has(p.winnerId) ? p.winnerId : null,
        sourceIds: Array.isArray(p?.sourceIds)
          ? p.sourceIds.filter((id) => typeof id === 'string' && knownIds.has(id))
          : [],
        content: String(p?.content ?? '').slice(0, 1000),
        subject: typeof p?.subject === 'string' ? p.subject : undefined,
        predicate: typeof p?.predicate === 'string' ? p.predicate : undefined,
        tags: Array.isArray(p?.tags) ? p.tags.filter((t) => typeof t === 'string').slice(0, 8) : [],
        reason: typeof p?.reason === 'string' ? p.reason.slice(0, 200) : undefined,
      })).filter((p) => p.winnerId && p.sourceIds.length > 0 && p.content)
    : [];
  return {
    promotions,
    notes: typeof obj.notes === 'string' ? obj.notes : undefined,
  };
}
