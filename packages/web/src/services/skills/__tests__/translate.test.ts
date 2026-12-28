/**
 * Tests for translate skill (Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: when a transport is provided, returns its translation
 *   - happy: when no transport (default), echoes input + hint for LLM
 *   - edge:  missing/empty text → error content
 *   - edge:  missing/empty targetLang → error content
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createTranslateTool, type TranslateTransport } from '../translate';

function makeTransport(translated: string | { throws: Error }): TranslateTransport {
  return {
    async translate() {
      if (typeof translated !== 'string') throw translated.throws;
      return translated;
    },
  };
}

describe('createTranslateTool', () => {
  it('has the right name/label/description', () => {
    const tool = createTranslateTool();
    expect(tool.name).toBe('translate');
    expect(tool.label).toBe('Translate');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('uses injected transport when provided', async () => {
    const tool = createTranslateTool({ transport: makeTransport('bonjour') });
    const result = (await tool.execute(
      'c1',
      { text: 'hello', targetLang: 'French' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { source: string; targetLang: string } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.translatedText).toBe('bonjour');
    expect(payload.targetLang).toBe('French');
    expect(payload.source).toBe('transport');
    expect(result.details.source).toBe('transport');
    expect(result.details.targetLang).toBe('French');
  });

  it('falls through to self-help echo when default transport throws', async () => {
    const tool = createTranslateTool();
    const result = (await tool.execute(
      'c1',
      { text: 'good morning', targetLang: 'zh' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { source: string; targetLang: string } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.source).toBe('self');
    expect(payload.text).toContain('good morning');
    expect(payload.hint).toMatch(/zh/);
    expect(result.details.targetLang).toBe('zh');
  });

  it('returns error content when text is missing', async () => {
    const tool = createTranslateTool();
    const result = (await tool.execute(
      'c1',
      { text: '', targetLang: 'en' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_TEXT');
  });

  it('returns error content when targetLang is missing', async () => {
    const tool = createTranslateTool();
    const result = (await tool.execute(
      'c1',
      { text: 'hi', targetLang: '' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_TARGET');
  });
});
