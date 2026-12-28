/**
 * services/memory/extractor/quick.ts — regex-based "quick rule" extractor.
 *
 * Catches the obvious patterns deterministically so the LLM has less to do
 * and so we get *some* memories even when the LLM is unavailable. Designed
 * for low-effort precision — false positives are worse than misses here.
 *
 * Split out of extractor.ts (review fix #23) so the LLM orchestrator and
 * the regex rules can evolve independently — the regex set in particular
 * is the easiest part to test in isolation.
 */

import type { MemoryType, MemoryScope } from '../types';
import type { NewMemoryInput } from '../manager';

export interface QuickContext {
  scope: MemoryScope;
  scopeOwner: string | null;
}

export interface QuickMemory extends NewMemoryInput {
  type: MemoryType;
  content: string;
  scope: MemoryScope;
}

export type ExtractMessages = Array<{
  role: 'user' | 'assistant' | 'system';
  content: string;
}>;

export function extractQuickFacts(
  messages: ExtractMessages,
  ctx: QuickContext,
): QuickMemory[] {
  const out: QuickMemory[] = [];
  const userMessages = messages.filter((m) => m.role === 'user');

  for (const msg of userMessages) {
    if (typeof msg.content !== 'string') continue;
    out.push(...extractFromUserText(msg.content, ctx));
  }

  // De-dup within this batch by content (case-insensitive, normalized whitespace).
  const seen = new Set<string>();
  return out.filter((m) => {
    const key = `${m.type}::${normalize(m.content)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractFromUserText(text: string, ctx: QuickContext): QuickMemory[] {
  const out: QuickMemory[] = [];
  // Trim and skip ultra-short utterances that are unlikely to encode lasting info.
  const t = text.trim();
  if (t.length < 4 || t.length > 400) return out;

  // Pattern 1: "我喜欢/讨厌/不喜欢/想要/需要 X"  → preference
  for (const m of t.matchAll(/我(喜欢|讨厌|不喜欢|不爱|不想|想要|需要)([^。！？\n.!?]{2,80})/g)) {
    const verb = m[1];
    const target = m[2].trim();
    if (!target) continue;
    out.push({
      type: 'preference',
      content: `用户${verb}${target}`,
      subject: 'user',
      predicate: verb,
      scope: ctx.scope,
      scopeOwner: ctx.scopeOwner,
      tags: ['quick-rule', 'preference'],
      source: 'quick_rule',
      priority: 'long_term',
      confidence: 0.7,
      importanceScore: 0.6,
    });
  }

  // Pattern 2: "我叫/我是 X"  → fact (identity)
  for (const m of t.matchAll(/我(叫|是)\s*([^\s，。！？,.!?\n]{1,40})/g)) {
    const name = m[2].trim();
    if (!name) continue;
    out.push({
      type: 'fact',
      content: `用户自称「${name}」`,
      subject: 'user',
      predicate: 'name',
      scope: ctx.scope,
      scopeOwner: ctx.scopeOwner,
      tags: ['quick-rule', 'identity'],
      source: 'quick_rule',
      priority: 'permanent',
      confidence: 0.8,
      importanceScore: 0.8,
    });
  }

  // Pattern 3: "X 使用/用 Y"  → fact (tooling, simple)
  //   matches "项目使用 React", "我们用 pnpm" etc.
  for (const m of t.matchAll(/(项目|我们|系统|应用)(?:使用|用)\s*([A-Za-z0-9_+\-\.\/]{2,30})/g)) {
    // Canonicalize the project-ish subjects to a single 'project' so the
    // manager's write-time dedup (subject+predicate) converges instead of
    // storing one copy per surface form ("项目"/"我们"/"系统").
    const subject = m[1] === '应用' ? m[1] : 'project';
    const tool = m[2].trim();
    out.push({
      type: 'fact',
      content: `${subject}使用 ${tool}`,
      subject,
      predicate: 'uses-tool',
      scope: ctx.scope,
      scopeOwner: ctx.scopeOwner,
      tags: ['quick-rule', 'tooling'],
      source: 'quick_rule',
      priority: 'long_term',
      confidence: 0.7,
      importanceScore: 0.65,
    });
  }

  // Pattern 4: "记住：X" / "记住，X" → fact, explicit user request
  for (const m of t.matchAll(/记住[：:,，]\s*(.{4,200})/g)) {
    out.push({
      type: 'fact',
      content: m[1].trim(),
      scope: ctx.scope,
      scopeOwner: ctx.scopeOwner,
      tags: ['quick-rule', 'user-marked'],
      source: 'quick_rule',
      priority: 'long_term',
      confidence: 0.9,
      importanceScore: 0.85,
    });
  }

  return out;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}
