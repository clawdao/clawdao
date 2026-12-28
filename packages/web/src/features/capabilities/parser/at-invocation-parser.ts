/**
 * @-invocation parser — explicit user syntax.
 *
 * Recognized:
 *   @skill:<skill-id>[ args...]
 *   @mcp:<server-id>:<tool-name>[ args...]
 *
 * Args are a flat key=value list, e.g.
 *   @mcp:minimax-mcp-js:tts voice="female" text="晚间新闻"
 *
 * The parser deliberately does NOT split on whitespace inside quoted
 * values — we honor JSON-ish quoting (single/double quotes).
 */

import type { ParsedInvocation } from '../types';

// Captures the full marker including trailing args. Args may span
// whitespace and quoted strings until the next @-marker or newline.
// Inner alternation is restricted to valid arg forms (quoted string OR
// unquoted key=value pair) so the trailing natural-language text is
// never swallowed.
const PATTERN = /@(skill|mcp):([a-z0-9][a-z0-9\-]*)(?::([a-z0-9][a-z0-9\-.]*))?((?:\s+(?:"[^"]*"|'[^']*'|[^\s@=]+=(?:"[^"]*"|'[^']*'|[^\s@]*)))*)/gi;

/**
 * Parse all explicit @-invocations in a user message.
 * Returns one ParsedInvocation per marker, in source order.
 *
 * Unknown prefixes (e.g. `@file:`, `@user:`) are ignored.
 */
export function parseInvocations(text: string): ParsedInvocation[] {
  if (!text) return [];
  const out: ParsedInvocation[] = [];
  // Reset stateful regex
  PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATTERN.exec(text)) !== null) {
    const [raw, kind, capability, tool, argsRaw] = match;
    if (!kind || !capability) continue;
    const inv: ParsedInvocation = {
      kind: kind.toLowerCase() === 'mcp' ? 'mcp' : 'skill',
      capability,
      tool: tool || undefined,
      args: parseArgs(argsRaw ?? ''),
      raw,
      source: 'explicit',
    };
    out.push(inv);
  }
  return out;
}

/**
 * Strip all @-invocation markers from text, leaving the natural-language
 * remainder. The remainder is what we send to the LLM as the user message.
 */
export function stripInvocationTokens(text: string): string {
  if (!text) return '';
  // Preserve the user's original whitespace — we only remove the
  // invocation markers themselves. Trim end-of-string whitespace.
  return text.replace(PATTERN, '').replace(/[ \t]+$/, '').trim();
}

/**
 * Parse a flat key=value list (space-separated, with quoted values).
 * Examples:
 *   voice="female" text=hello
 *   path='/etc/hosts' mode=rw
 */
export function parseArgs(argsRaw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const tokens = tokenizeArgs(argsRaw);
  for (const tok of tokens) {
    const eq = tok.indexOf('=');
    if (eq <= 0) continue;
    const key = tok.slice(0, eq).trim();
    let val = tok.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

/**
 * Tokenize an arg string by whitespace, but keep quoted values inside
 * the same token as their key. So `voice="female"` becomes a single
 * token — the quote stripping happens in parseArgs() below.
 */
function tokenizeArgs(s: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ' ' || ch === '\t' || ch === '\n') {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}
