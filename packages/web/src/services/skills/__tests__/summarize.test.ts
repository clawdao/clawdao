/**
 * Tests for summarize skill (Sub-Plan F-2 U1)
 *
 * Coverage:
 *   - happy: when a transport is provided, returns its summary
 *   - happy: when no transport (default), echoes input + hint for LLM
 *   - edge:  missing/empty text → error content
 *   - util:  ToolDefinition has the right name/label/description
 */
import { describe, it, expect } from 'vitest';
import { createSummarizeTool, type SummarizeTransport } from '../summarize';

function makeTransport(summary: string | { throws: Error }): SummarizeTransport {
  return {
    async summarize() {
      if (typeof summary !== 'string') throw summary.throws;
      return summary;
    },
  };
}

describe('createSummarizeTool', () => {
  it('has the right name/label/description', () => {
    const tool = createSummarizeTool();
    expect(tool.name).toBe('summarize');
    expect(tool.label).toBe('Summarize');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('uses injected transport when provided', async () => {
    const tool = createSummarizeTool({ transport: makeTransport('short summary') });
    const result = (await tool.execute(
      'c1',
      { text: 'long text to summarize', maxWords: 50 },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { source: string } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.summary).toBe('short summary');
    expect(payload.source).toBe('transport');
    expect(result.details.source).toBe('transport');
  });

  it('falls through to self-help echo when default transport throws', async () => {
    const tool = createSummarizeTool();
    const result = (await tool.execute(
      'c1',
      { text: 'this is the input text', maxWords: 30, style: 'concise' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { source: string; maxWords: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.source).toBe('self');
    expect(payload.text).toContain('this is the input text');
    expect(payload.hint).toMatch(/concise/i);
    expect(result.details.source).toBe('self');
    expect(result.details.maxWords).toBe(30);
  });

  it('returns error content when text is missing', async () => {
    const tool = createSummarizeTool();
    const result = (await tool.execute(
      'c1',
      { text: '' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_TEXT');
  });
});
