/**
 * scripts/dreaming-reflect.mjs — Dreaming REM 阶段（v1.0.28 U4）。
 *
 * 输入 Light 候选集（信号摘要 + content 截断），请 LLM 做主题聚类反思，
 * 返回：
 *   - themes: 反复出现的主题列表
 *   - scores: 每条候选的 relevance / richness（0-1，Deep 打分门的 36% 权重输入）
 *   - diary: DREAMS.md 日记条目的四小节原文（格式拼装由渲染侧
 *     services/memory/dreaming/diary.ts 完成，本脚本只产出内容）
 *
 * 无凭证 / 空候选集 → 优雅降级（不调 LLM）；LLM 返回非 JSON →
 * json-recovery 兜底，仍失败则返回 notes 说明，由编排层标记 skipped。
 * prompt 全部在 dreaming-reflect.skill.md（§6 模式 A）。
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
  const raw = await readFile(resolveSkillPath('dreaming-reflect.skill.md'), 'utf-8');
  const m = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  _skillBodyCache = m ? m[1].trim() : raw.trim();
  return _skillBodyCache;
}

const DURABILITIES = ['likely_durable', 'likely_situational', 'unclear'];

function clamp01(v) {
  const n = Number(v);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export async function main(input) {
  if (!input || typeof input !== 'object') {
    return { themes: [], scores: {}, diary: null, notes: 'empty input' };
  }
  const candidates = Array.isArray(input.candidates) ? input.candidates : [];
  if (candidates.length === 0) {
    return { themes: [], scores: {}, diary: null, notes: 'no candidates' };
  }
  // Guard mirrors daily-consolidate.mjs: without renderer-resolved credentials
  // (services/memory/llmCredentials.ts) skip the LLM call gracefully instead
  // of firing at the hardcoded Anthropic default with no apiKey.
  if (!input.apiKey && !input.provider && !input.model) {
    return { themes: [], scores: {}, diary: null, notes: 'skipped: no-credentials' };
  }

  const knownIds = new Set(candidates.map((c) => c.memoryId).filter(Boolean));
  const compact = candidates.slice(0, 100).map((c) => ({
    memoryId: c.memoryId,
    subject: c.subject ?? null,
    snippet: String(c.snippet ?? '').slice(0, 200),
    recallCount: c.recallCount ?? 0,
    uniqueQueryCount: c.uniqueQueryCount ?? 0,
    lastRecalledAt: c.lastRecalledAt ?? null,
    accessCount: c.accessCount ?? 0,
    importanceScore: c.importanceScore ?? 0.5,
  }));

  const skill = await loadSkillBody();
  const userPayload = JSON.stringify(
    { date: input.date ?? new Date().toISOString().slice(0, 10), candidates: compact },
    null,
    2,
  );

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
      temperature: 0.3,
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
    return { themes: [], scores: {}, diary: null, notes: 'unable to parse LLM response', _raw: text.slice(0, 500) };
  }
  return normalize(parsed, knownIds);
}

function normalize(obj, knownIds) {
  const themes = Array.isArray(obj.themes)
    ? obj.themes.filter((t) => typeof t === 'string' && t.trim()).slice(0, 10)
    : [];

  const scores = {};
  if (obj.scores && typeof obj.scores === 'object') {
    for (const [id, s] of Object.entries(obj.scores)) {
      // 只保留已知候选的评分——LLM 幻觉出的 id 直接丢弃
      if (!knownIds.has(id) || !s || typeof s !== 'object') continue;
      scores[id] = {
        relevance: clamp01(s.relevance),
        richness: clamp01(s.richness),
        reason: typeof s.reason === 'string' ? s.reason.slice(0, 200) : undefined,
      };
    }
  }

  let diary = null;
  if (obj.diary && typeof obj.diary === 'object') {
    const d = obj.diary;
    diary = {
      whatHappened: typeof d.whatHappened === 'string' ? d.whatHappened : '',
      reflections: typeof d.reflections === 'string' ? d.reflections : '',
      candidates: Array.isArray(d.candidates)
        ? d.candidates.slice(0, 20).map((c) => ({
            memoryId: c && knownIds.has(c.memoryId) ? c.memoryId : null,
            durability: DURABILITIES.includes(c?.durability) ? c.durability : 'unclear',
            text: String(c?.text ?? '').slice(0, 200),
          })).filter((c) => c.text)
        : [],
      lastingUpdates: typeof d.lastingUpdates === 'string' ? d.lastingUpdates : '',
    };
  }

  return {
    themes,
    scores,
    diary,
    notes: typeof obj.notes === 'string' ? obj.notes : undefined,
  };
}
