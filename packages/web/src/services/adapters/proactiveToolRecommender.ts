/**
 * ProactiveToolRecommender — recommends tools based on user input + context.
 *
 * v1.0.11 — 数字员工主动工具调用。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.11。
 *
 * The recommender is consulted after every `onInputText` execution so the
 * next agent turn can include `recommendedTools` in its output event.
 *
 * Two implementations:
 *  - `LlmProactiveToolRecommender` (default) — calls the active LLM with
 *    the available tool list + recent context.
 *  - `KeywordProactiveToolRecommender` (offline fallback) — uses keyword
 *    matching against tool descriptions.
 *
 * Pluggable via the `ProactiveToolRecommender` interface; consumers can
 * supply their own implementation for tests or special domains.
 */
import type { ToolDefinition, ToolCallContext, ToolRecommendation } from './toolCallContext';
import { llmComplete } from '../llm';
import { buildLlmDispatchContext } from '../llm/dispatchContext';

export interface ProactiveToolRecommender {
  recommend(input: string, context: ToolCallContext): Promise<ToolRecommendation[]>;
}

/**
 * Default LLM-backed recommender.
 *
 * Plan 037-A: the LLM call goes through the unified dispatch
 * (`llmComplete({ useCase: 'tool-rec' })`) instead of a hand-rolled
 * fetch that read the non-existent `entry.config` (always undefined).
 *
 * Calls the active LLM with a structured prompt asking for top-K tool
 * recommendations.  Falls back to KeywordProactiveToolRecommender when
 * no model is configured or the call fails.
 */
export class LlmProactiveToolRecommender implements ProactiveToolRecommender {
  constructor(
    private readonly fallback: ProactiveToolRecommender = new KeywordProactiveToolRecommender(),
  ) {}

  async recommend(input: string, context: ToolCallContext): Promise<ToolRecommendation[]> {
    if (context.availableTools.length === 0) return [];

    try {
      const prompt = this.buildPrompt(input, context);
      const { text } = await llmComplete(
        { useCase: 'tool-rec', prompt },
        buildLlmDispatchContext(),
      );
      return this.parseReply(text, context.availableTools);
    } catch (err) {
      console.warn('[ProactiveToolRecommender] LLM call failed, falling back to keyword:', err);
      return this.fallback.recommend(input, context);
    }
  }

  private buildPrompt(input: string, context: ToolCallContext): string {
    const toolsList = context.availableTools
      .map((t, i) => `${i + 1}. ${t.name} — ${t.description}`)
      .join('\n');
    const recent = context.recentToolCalls
      .slice(-3)
      .map((c) => `${c.toolName}(${JSON.stringify(c.args).slice(0, 80)})`)
      .join(', ');
    return [
      `User input: ${input.slice(0, 500)}`,
      `Recent tool calls: ${recent || '(none)'}`,
      '',
      'Available tools:',
      toolsList,
      '',
      'Reply with JSON array of up to 3 recommendations:',
      '[{"toolName": "<name>", "reason": "<short>", "confidence": <0..1>, "argsPreview": {}}]',
    ].join('\n');
  }

  private parseReply(raw: string, available: ToolDefinition[]): ToolRecommendation[] {
    const cleaned = raw.replace(/```(?:json)?/g, '').trim();
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start === -1 || end === -1 || end < start) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const names = new Set(available.map((t) => t.name));
    return parsed
      .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
      .map((x) => ({
        toolName: String(x.toolName || ''),
        reason: String(x.reason || '').slice(0, 200),
        confidence: clamp01(Number(x.confidence) || 0),
        argsPreview: (typeof x.argsPreview === 'object' && x.argsPreview !== null ? x.argsPreview : {}) as Record<string, unknown>,
      }))
      .filter((r) => names.has(r.toolName))
      .slice(0, 3);
  }
}

/**
 * Keyword-based offline recommender.
 *
 * Scores each tool by counting keyword overlaps between the user input
 * and the tool name + description.  Returns the top-K above a
 * configurable confidence threshold.
 */
export class KeywordProactiveToolRecommender implements ProactiveToolRecommender {
  constructor(private readonly minConfidence = 0.3, private readonly topK = 3) {}

  async recommend(input: string, context: ToolCallContext): Promise<ToolRecommendation[]> {
    if (context.availableTools.length === 0) return [];
    const tokens = tokenize(input);
    if (tokens.size === 0) return [];

    const recentNames = new Set(context.recentToolCalls.slice(-5).map((c) => c.toolName));

    const scored = context.availableTools.map((tool) => {
      const toolTokens = tokenize(`${tool.name} ${tool.description}`);
      const overlap = countOverlap(tokens, toolTokens);
      const uniqueTokens = toolTokens.size;
      const score = uniqueTokens > 0 ? overlap / uniqueTokens : 0;
      const recentlyUsed = recentNames.has(tool.name) ? 0.2 : 0;
      return {
        tool,
        confidence: clamp01(score + recentlyUsed),
        reason: `keyword overlap ${overlap}/${uniqueTokens}${recentlyUsed ? ' (recently used)' : ''}`,
      };
    });

    return scored
      .filter((s) => s.confidence >= this.minConfidence)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, this.topK)
      .map((s) => ({
        toolName: s.tool.name,
        reason: s.reason,
        confidence: s.confidence,
        argsPreview: s.tool.defaultArgs || {},
      }));
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

function countOverlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n += 1;
  return n;
}

function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}
