/**
 * summarize skill — Sub-Plan F-2 (U1)
 *
 * Returns a concise summary of the supplied text.
 *
 * ## Sub-Plan F-2 design choice
 * The renderer has no direct LLM-completion API (providerAuth only
 * exposes AuthStorage wiring for the Pi session itself). Calling a
 * "summary" service would require either:
 *   (a) a Tauri command that runs an LLM round-trip, or
 *   (b) a secondary Pi session dedicated to completions.
 *
 * Both are out of scope for F-2. The default transport is therefore a
 * "self-help" hint: it returns the input text length plus a strong
 * instruction the LLM can read and act on in its own context window.
 * The CEO LLM is already capable of summarising long inputs in-context;
 * this tool exists so the LLM has a *typed call* it can emit (and the
 * tool result gets recorded in the session JSONL for transparency).
 *
 * When (a) or (b) lands in a follow-up plan, swap `transport` to a
 * real implementation and the skill becomes functional without
 * touching the rest of the code.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface SummarizeResult {
  summary: string;
  inputLength: number;
  /** Source of the summary: 'self' = LLM did it in-context; 'transport' = external service. */
  source: 'self' | 'transport';
}

export interface SummarizeTransport {
  summarize(input: string, options: { maxWords?: number; style?: 'concise' | 'detailed' }): Promise<string>;
}

/** Default transport: returns null to signal "the LLM should do it itself". */
export const selfHelpSummarizeTransport: SummarizeTransport = {
  async summarize() {
    throw new Error('summarize transport not wired; LLM should produce summary from the input echoed in tool result.');
  },
};

export interface SummarizeOptions {
  transport?: SummarizeTransport;
}

const parameters: TSchema = Type.Object({
  text: Type.String({ description: '要摘要的文本' }),
  maxWords: Type.Optional(Type.Number({ description: '摘要最大字数（默认 200）', minimum: 10, maximum: 2000 })),
  style: Type.Optional(
    Type.Union([Type.Literal('concise'), Type.Literal('detailed')], {
      description: '摘要风格：concise=要点；detailed=段落',
    }),
  ),
});

export function createSummarizeTool(options: SummarizeOptions = {}): ToolDefinition {
  const transport = options.transport ?? selfHelpSummarizeTransport;
  return {
    name: 'summarize',
    label: 'Summarize',
    description:
      '对一段长文本生成摘要。当前为 "self-help" 模式：调用本工具后，工具结果会回显原文+约束，LLM 应当自己生成摘要并继续 reasoning。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      const p = (params ?? {}) as {
        text?: unknown;
        maxWords?: unknown;
        style?: unknown;
      };
      if (typeof p.text !== 'string' || p.text.trim().length === 0) {
        return encodeError('summarize', 'INVALID_TEXT', 'text 必须是非空字符串');
      }
      const maxWords = clampInt(p.maxWords, 10, 2000, 200);
      const style = p.style === 'detailed' ? 'detailed' : 'concise';
      const inputLength = p.text.length;
      try {
        const summary = await transport.summarize(p.text, { maxWords, style });
        const result: SummarizeResult = { summary, inputLength, source: 'transport' };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          details: { source: 'transport', inputLength },
        };
      } catch {
        // Transport absent → fall through to the self-help echo so the
        // LLM can act on the text in its own context window.
        const hint =
          `LLM action required: please produce a ${style} summary of the following text in ≤ ${maxWords} words. ` +
          `Echo the summary back as your next message (do not call any more tools).`;
        const result: SummarizeResult = {
          summary: '',
          inputLength,
          source: 'self',
        };
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                ...result,
                hint,
                text: p.text.length > 16_000 ? p.text.slice(0, 16_000) + '\n[原文已截断到 16K 字符]' : p.text,
              }),
            },
          ],
          details: { source: 'self', inputLength, style, maxWords },
        };
      }
    },
  } as unknown as ToolDefinition;
}

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
