/**
 * Detect and undo "over-escaped" markdown.
 *
 * Symptom: a `.md` file shows garbled backslashes such as `\#`, `\*\*`,
 * `\!\[...\]\(...\)` and the document renders as plain text. This happens
 * when every markdown special character got a `\` prefix (and in the worst
 * case all newlines collapsed), e.g. when content passes through a markdown
 * escape routine before being written to disk.
 *
 * We only act when the file is *obviously* over-escaped (many escapes, or a
 * few escapes on a single-line document) so legitimate backslash escapes in
 * hand-written markdown are never touched.
 */

// `\` followed by any markdown punctuation that commonly gets escaped.
// Same character set used by RichEditor's comparable-text normalizer.
const MARKDOWN_ESCAPE_RE = /\\([\\`*_{}[\]()#+\-.!|>])/g;

export function countMarkdownEscapes(content: string): number {
  if (!content) return 0;
  const re = new RegExp(MARKDOWN_ESCAPE_RE.source, 'g');
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    count += 1;
  }
  return count;
}

/**
 * Heuristic: is this markdown almost certainly corrupted by over-escaping?
 */
export function isOverEscapedMarkdown(content: string): boolean {
  if (!content) return false;
  const escapes = countMarkdownEscapes(content);
  if (escapes >= 6) return true;
  // A few escapes are fine, but a single-line document with escaped markdown
  // structure (the corruption we've seen in the wild) is not.
  return escapes >= 3 && !content.includes('\n');
}

/**
 * Remove backslash escapes from markdown special characters.
 * `\#` → `#`, `\*\*bold\*\*` → `**bold**`, `\\` → `\`, etc.
 * Idempotent: clean markdown passes through unchanged.
 */
export function unescapeMarkdown(content: string): string {
  if (!content) return content;
  return content.replace(MARKDOWN_ESCAPE_RE, '$1');
}

/**
 * Detect a single-line document that lost its newlines but still carries
 * markdown structure signals (headings, table pipes, thematic breaks,
 * links/images). Such documents render as one giant paragraph unless the
 * line breaks are re-introduced.
 */
function looksLikeCollapsedMarkdown(content: string): boolean {
  if (!content || content.includes('\n')) return false;
  if (content.length < 60) return false;
  const signals: RegExp[] = [
    /#{1,6}\s/, // heading marker
    /\|.+\|.+---/, // table with separator row
    /\s---\s/, // thematic break
    /!\S*\[[^\]]*\]\([^)]*\)/, // image
    /\[[^\]]+\]\([^)]+\)/, // link
  ];
  const hits = signals.filter((re) => re.test(content)).length;
  return hits >= 2;
}

/**
 * Repair a document corrupted by over-escaping *and* newline collapse (the
 * worst case seen in the wild: every special char escaped AND all newlines
 * removed, leaving a single-line document such as
 * `\# Title > quote \*\*bold\*\* | a | b |`).
 *
 * Steps:
 *   1. unescape markdown punctuation (`\#` → `#`, `\*\*` → `**`);
 *   2. re-introduce structural line breaks (table rows, thematic breaks,
 *      headings, blockquotes, fenced code, list items) so the document
 *      renders again.
 *
 * Only applied to documents that clearly match the corruption signature, so
 * legitimate single-paragraph markdown is never rewritten. Lookahead-only
 * (no lookbehind) to stay compatible with macOS 13 Safari 16.0-16.3.
 */
export function repairOverEscapedMarkdown(content: string): string {
  if (!content) return content;
  const needsRestructure =
    isOverEscapedMarkdown(content) || looksLikeCollapsedMarkdown(content);
  if (!needsRestructure) return unescapeMarkdown(content);

  let out = unescapeMarkdown(content);
  // Multi-line documents only need the unescape — structure is intact.
  if (out.includes('\n')) return out;

  // 1) A table usually follows "如下：| ... |" — break the first row off
  //    when a sentence-ending colon/period precedes the pipe.
  out = out.replace(/([：:。！？])\s+(?=\|)/g, '$1\n');
  // 2) Adjacent table rows: `...|` followed by the next row's `|`.
  out = out.replace(/(\|[^|\n]*\|)\s+(?=\|)/g, '$1\n');
  // 3) Thematic break `---` acts as a block separator.
  out = out.replace(/([^\n])\s+---\s+(?=[^\n])/g, '$1\n\n---\n\n');
  // 4) Headings / blockquotes start a new block. Exclude table-header cells
  //    (`| # |`) — the `#` must not be preceded by `|`.
  out = out.replace(/([^|\n])\s+(?=#{1,6}\s)/g, '$1\n\n');
  out = out.replace(/([^\n])\s+(?=>\s)/g, '$1\n\n');
  // 5) Fenced code blocks.
  out = out.replace(/([^\n])\s+(?=```)/g, '$1\n\n');
  // 6) List items (`- ` / `1. `).
  out = out.replace(/([^\n])\s+(?=\s*[-*+]\s+\S)/g, '$1\n');
  out = out.replace(/([^\n])\s+(?=\s*\d+\.\s+\S)/g, '$1\n');

  return out;
}
