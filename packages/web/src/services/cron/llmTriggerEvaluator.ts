/**
 * LlmTriggerEvaluator — LLM-driven "should I fire next?" decision.
 *
 * v1.0.10 — 数字员工主动任务（cron 智能规划）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Use case: monitoring / health-check cron jobs where the next interval
 * should adapt to the LLM's evaluation of the previous run's output
 * (e.g. "skip the next run because the underlying state is healthy" or
 * "fire again in 30s because the alert is escalating").
 *
 * Scoring semantics (default):
 *   score 1.0  — last run was perfect; skip next run
 *   score 0.5  — neutral; respect `cooldownMs`
 *   score 0.0  — last run failed; fire ASAP
 *
 * Threshold semantics:
 *   `score < threshold` → fire next run as soon as cooldown permits
 *   `score >= threshold` → skip next run; resume after `maxIntervalMs`
 */
import { llmComplete } from '../llm';
import { buildLlmDispatchContext } from '../llm/dispatchContext';

export interface LlmTriggerInput {
  /** Last run's output (truncated to ~2KB for the prompt). */
  lastResult: string;
  /** Last run's error message (if any). */
  lastError?: string;
  /** Optional structured data from the last run. */
  lastMetadata?: Record<string, unknown>;
  /** The `promptTemplate` configured on the cron job. */
  promptTemplate: string;
  /** Configured threshold (default 0.5). */
  threshold: number;
  /** Job name / context. */
  jobName: string;
  /** Consecutive-error count from the job state. */
  consecutiveErrors: number;
  /** Total run count. */
  runCount: number;
}

export interface LlmTriggerOutput {
  /** Score 0~1 — lower means "fire next" sooner. */
  score: number;
  /** Reasoning text from the LLM. */
  reasoning: string;
  /** Optional override for the next interval (ms). */
  overrideIntervalMs?: number;
  /** Optional confidence 0~1. */
  confidence: number;
}

/**
 * The evaluator contract — different implementations can plug in:
 *  - Real LLM (default in production)
 *  - Local LLM (offline fallback)
 *  - Mock (testing)
 */
export interface LlmTriggerEvaluator {
  evaluate(input: LlmTriggerInput): Promise<LlmTriggerOutput>;
}

/**
 * Heuristic fallback — no LLM call needed.
 *
 * Rules:
 *  - Hard error → score 0 (fire immediately)
 *  - 3+ consecutive errors → score 0 (fire immediately + alert)
 *  - Empty result → score 0.3 (re-check soon)
 *  - Default → score 0.8 (skip next run)
 */
export class HeuristicLlmTriggerEvaluator implements LlmTriggerEvaluator {
  async evaluate(input: LlmTriggerInput): Promise<LlmTriggerOutput> {
    if (input.lastError) {
      return {
        score: 0,
        reasoning: `last run errored: ${input.lastError.slice(0, 200)}`,
        confidence: 0.95,
      };
    }
    if (input.consecutiveErrors >= 3) {
      return {
        score: 0,
        reasoning: `consecutive error count ${input.consecutiveErrors} exceeded alert threshold`,
        confidence: 0.95,
      };
    }
    if (!input.lastResult || input.lastResult.trim().length === 0) {
      return {
        score: 0.3,
        reasoning: 'last run produced empty result — re-check soon',
        confidence: 0.7,
      };
    }
    return {
      score: 0.8,
      reasoning: 'last run produced a result — defer next check',
      confidence: 0.6,
    };
  }
}

/**
 * Default LLM-backed evaluator — calls the user's active LLM with a
 * structured prompt.
 *
 * Plan 037-A: the LLM call goes through the unified dispatch
 * (`llmComplete({ useCase: 'cron-trigger' })`) instead of a hand-rolled
 * fetch to `/chat/completions` that read the non-existent
 * `entry.config` (always undefined → guaranteed wrong endpoint).
 *
 * Falls back to `HeuristicLlmTriggerEvaluator` when no active model is
 * configured or when the LLM call fails.
 */
export class DefaultLlmTriggerEvaluator implements LlmTriggerEvaluator {
  constructor(
    private readonly fallback: LlmTriggerEvaluator = new HeuristicLlmTriggerEvaluator(),
  ) {}

  async evaluate(input: LlmTriggerInput): Promise<LlmTriggerOutput> {
    const prompt = this.buildPrompt(input);
    try {
      const { text } = await llmComplete(
        { useCase: 'cron-trigger', prompt },
        buildLlmDispatchContext(),
      );
      return this.parseReply(text);
    } catch (err) {
      console.warn('[LlmTriggerEvaluator] LLM call failed, falling back to heuristic:', err);
      return this.fallback.evaluate(input);
    }
  }

  private buildPrompt(input: LlmTriggerInput): string {
    const truncated = (input.lastResult || '').slice(0, 2000);
    const errorLine = input.lastError ? `\nLast error: ${input.lastError.slice(0, 500)}` : '';
    return [
      `Job: ${input.jobName}`,
      `Run #${input.runCount} (consecutive errors: ${input.consecutiveErrors})`,
      '',
      'Task context:',
      input.promptTemplate,
      '',
      'Last run result:',
      truncated || '(empty)',
      errorLine,
      '',
      'Reply with JSON only — no preamble:',
      '{"score": <0..1, lower = fire sooner>, "reasoning": "<short>", "confidence": <0..1>, "overrideIntervalMs": <number or null>}',
    ].join('\n');
  }

  private parseReply(raw: string): LlmTriggerOutput {
    // Extract the first JSON object in the reply — be lenient with code fences
    const cleaned = raw.replace(/```(?:json)?/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) {
      throw new Error('LLM reply contained no JSON');
    }
    const json = JSON.parse(cleaned.slice(start, end + 1));
    const score = Math.max(0, Math.min(1, Number(json.score) || 0.5));
    return {
      score,
      reasoning: String(json.reasoning || '').slice(0, 500),
      confidence: Math.max(0, Math.min(1, Number(json.confidence) || 0.5)),
      overrideIntervalMs: json.overrideIntervalMs ? Number(json.overrideIntervalMs) : undefined,
    };
  }
}
