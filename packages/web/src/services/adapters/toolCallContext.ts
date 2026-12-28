/**
 * ToolCallContext — shared state for proactive tool calling.
 *
 * v1.0.11 — 数字员工主动工具调用。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.11。
 *
 * The context bundles everything the ProactiveToolRecommender needs to
 * make a recommendation: available tools, recent calls, last input /
 * output, and any pre-computed suggestions.
 */
import type { ModelState } from '../../store/modelSlice';

export interface ToolDefinition {
  /** Stable tool name (e.g. "github-automation", "web-search"). */
  name: string;
  /** Human-readable description (used for both LLM prompts and keyword scoring). */
  description: string;
  /** Default args to suggest when this tool is recommended. */
  defaultArgs?: Record<string, unknown>;
  /** Optional capability tags (e.g. ["web", "search"]). */
  tags?: string[];
}

export interface ToolCallRecord {
  toolName: string;
  args: Record<string, unknown>;
  result?: string;
  success: boolean;
  invokedAt: number;
  /** Session this tool was called from. */
  sessionId: string;
}

export interface ToolRecommendation {
  toolName: string;
  reason: string;
  /** 0~1; recommendations below 0.6 are filtered out by default. */
  confidence: number;
  argsPreview?: Record<string, unknown>;
}

export interface ToolCallContext {
  sessionId: string;
  agentId: string;
  lastUserInput: string;
  lastAgentOutput: string;
  availableTools: ToolDefinition[];
  recentToolCalls: ToolCallRecord[];
  suggestedNext?: ToolRecommendation[];
  /** Model state for LLM-backed recommenders. */
  modelState?: ModelState;
}

export const DEFAULT_RECOMMENDATION_THRESHOLD = 0.6;
