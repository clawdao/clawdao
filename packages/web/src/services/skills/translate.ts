/**
 * translate skill — Sub-Plan F-2 (U1)
 *
 * Translates the supplied text to a target language. Mirrors `summarize`'s
 * "self-help" pattern: when no transport is wired the tool result echoes
 * the input and instructs the LLM to do the translation in-context.
 * When a real translation service is added (a Tauri command, an MCP
 * server, or a dedicated Pi session) the `transport` seam absorbs the
 * new implementation without further changes.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface TranslateResult {
  translatedText: string;
  source: 'self' | 'transport';
  targetLang: string;
  inputLength: number;
}

export interface TranslateTransport {
  translate(input: string, options: { targetLang: string; sourceLang?: string }): Promise<string>;
}

export const selfHelpTranslateTransport: TranslateTransport = {
  async translate() {
    throw new Error('translate transport not wired; LLM should translate from the input echoed in tool result.');
  },
};

export interface TranslateOptions {
  transport?: TranslateTransport;
}

const parameters: TSchema = Type.Object({
  text: Type.String({ description: '要翻译的文本' }),
  targetLang: Type.String({ description: '目标语言代码或名称（如 "en" / "English" / "zh" / "中文"）' }),
  sourceLang: Type.Optional(Type.String({ description: '源语言（可选，自动检测）' })),
});

export function createTranslateTool(options: TranslateOptions = {}): ToolDefinition {
  const transport = options.transport ?? selfHelpTranslateTransport;
  return {
    name: 'translate',
    label: 'Translate',
    description:
      '把一段文本翻译到目标语言。当前为 "self-help" 模式：调用本工具后，工具结果会回显原文+目标语言，LLM 应当自己翻译并继续 reasoning。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      const p = (params ?? {}) as {
        text?: unknown;
        targetLang?: unknown;
        sourceLang?: unknown;
      };
      if (typeof p.text !== 'string' || p.text.trim().length === 0) {
        return encodeError('translate', 'INVALID_TEXT', 'text 必须是非空字符串');
      }
      if (typeof p.targetLang !== 'string' || p.targetLang.trim().length === 0) {
        return encodeError('translate', 'INVALID_TARGET', 'targetLang 必须是非空字符串');
      }
      const targetLang = p.targetLang.trim();
      const sourceLang = typeof p.sourceLang === 'string' ? p.sourceLang.trim() : undefined;
      const inputLength = p.text.length;
      try {
        const translated = await transport.translate(p.text, { targetLang, sourceLang });
        const result: TranslateResult = { translatedText: translated, source: 'transport', targetLang, inputLength };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          details: { source: 'transport', targetLang, inputLength },
        };
      } catch {
        const hint =
          `LLM action required: please translate the following text into ${targetLang}` +
          (sourceLang ? ` (from ${sourceLang})` : ' (source language auto-detect)') +
          `. Echo the translation as your next message.`;
        const result: TranslateResult = { translatedText: '', source: 'self', targetLang, inputLength };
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
          details: { source: 'self', targetLang, sourceLang, inputLength },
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
