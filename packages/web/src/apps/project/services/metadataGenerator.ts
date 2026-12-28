/**
 * Plan 24 — LLM metadata generator
 *
 * Generates description + tags via the unified LLM dispatch
 * (Plan 037-A `llmComplete({ useCase: 'metadata-gen' })` → Pi gateway
 * `POST /api/llm/chat`). Falls back gracefully when:
 *   - the gateway sidecar isn't running
 *   - no provider is configured (dispatch throws → caught → null)
 *   - the model returns non-JSON or refuses
 *
 * Per plan 23 (no toast / undo), errors are swallowed — caller
 * proceeds with manifest-sniffed metadata only.
 *
 * ponytail: reuses dispatch → llmClient — no new HTTP path,
 * no new sidecar, no new dependency.
 *
 * Plan 037 N-3 → 037-A: provider selection goes through the unified
 * resolver (`resolveModelConfig('llm', …)` inside dispatch) instead of
 * a hardcoded `['openai','anthropic','deepseek','minimax','google']`
 * candidate poll keyed off the providerAuth cache.
 */

import { llmComplete } from '../../../services/llm';
import { buildLlmDispatchContext } from '../../../services/llm/dispatchContext';
import type { SniffResult } from './manifestSniffer';
// §6.3 — LLM prompt 不硬编码在 TS 字符串中，统一声明在 SKILL.md（构建期内联）
import skillPrompt from '../../../skills/system/clawdao-project-generate/SKILL.md?raw';

export interface GeneratedMeta {
  description?: string;
  tags?: string[];
}

/** SKILL.md body 即 system prompt（剥掉 frontmatter） */
const SYSTEM_PROMPT = skillPrompt.replace(/^---[\s\S]*?---\s*/, '');

function buildUserPrompt(
  projectName: string,
  sniff: SniffResult,
  userTags: string[],
  userAuthor?: string,
): string {
  const manifestLines = sniff.rawManifests
    .map(
      (m) =>
        `- ${m.relPath}` +
        (m.rawVersion ? ` version=${m.rawVersion}` : '') +
        (m.rawAuthor ? ` author=${m.rawAuthor}` : ''),
    )
    .join('\n');

  return [
    `Project name: ${projectName}`,
    `Detected kind: ${sniff.kind}`,
    sniff.meta.description ? `Detected description: ${sniff.meta.description}` : '',
    sniff.meta.version ? `Detected version: ${sniff.meta.version}` : '',
    sniff.meta.author ? `Detected author: ${sniff.meta.author}` : '',
    manifestLines ? `Detected manifest(s):\n${manifestLines}` : 'Detected manifest(s): (none)',
    userTags.length ? `User-supplied tags: ${userTags.join(', ')}` : '',
    userAuthor ? `User-supplied author: ${userAuthor}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Extract the first JSON object out of arbitrary text — used because
 *  some small models wrap the JSON in ```json fences or chatter. */
function extractJson(text: string): unknown | null {
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenceMatch ? fenceMatch[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags = raw
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 5);
  return tags.length ? tags : undefined;
}

/** Try the resolved LLM entry once and return a parseable result.
 *  Returns null on any failure — caller writes no LLM-derived fields.
 *
 *  Plan 037-A: provider selection + chat call go through the unified
 *  dispatch (`llmComplete({ useCase: 'metadata-gen' })`; the SKILL.md
 *  system prompt is prepended to the user prompt because the dispatch
 *  contract carries a single `prompt`). The store snapshot → context
 *  assembly lives in `buildLlmDispatchContext()`（唯一装配点）. */
export async function generateMetadata(
  projectName: string,
  sniff: SniffResult,
  userTags: string[],
  userAuthor?: string,
): Promise<GeneratedMeta | null> {
  try {
    const result = await llmComplete(
      {
        useCase: 'metadata-gen',
        prompt: `${SYSTEM_PROMPT}\n\n${buildUserPrompt(projectName, sniff, userTags, userAuthor)}`,
      },
      buildLlmDispatchContext(),
    );

    if (!result.text) {
      console.warn('[metadataGenerator] LLM metadata skipped: empty response');
      return null;
    }

    const parsed = extractJson(result.text);
    if (!parsed || typeof parsed !== 'object') {
      console.warn('[metadataGenerator] LLM metadata skipped: non-JSON response');
      return null;
    }

    const out: GeneratedMeta = {};
    const desc = (parsed as Record<string, unknown>).description;
    if (typeof desc === 'string' && desc.trim()) out.description = desc.trim();
    const tags = sanitizeTags((parsed as Record<string, unknown>).tags);
    if (tags) out.tags = tags;
    if (out.description || out.tags) return out;
    console.warn('[metadataGenerator] LLM metadata skipped: empty parsed result');
    return null;
  } catch (err) {
    console.warn('[metadataGenerator] LLM metadata skipped:', err);
    return null;
  }
}