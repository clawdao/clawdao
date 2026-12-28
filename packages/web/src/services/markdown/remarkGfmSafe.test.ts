/**
 * Tests for remarkGfmSafe — the legacy-WebKit-safe remark-gfm wrapper.
 *
 * Vitest runs on Node (which supports lookbehind), so the plugin itself is
 * a passthrough here; the legacy path is covered by testing
 * stripAutolinkLiteralTransforms directly.
 */
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import remarkGfmSafe, {
  isRegexLookbehindSupported,
  stripAutolinkLiteralTransforms,
} from './remarkGfmSafe';

interface MdastNode {
  type: string;
  children?: MdastNode[];
  url?: string;
}

function collectTypes(node: MdastNode, out: string[] = []): string[] {
  out.push(node.type);
  for (const child of node.children ?? []) collectTypes(child, out);
  return out;
}

function parse(markdown: string): MdastNode {
  return unified().use(remarkParse).use(remarkGfmSafe).parse(markdown) as MdastNode;
}

describe('remarkGfmSafe', () => {
  it('detects lookbehind support on the test runtime', () => {
    // Node ≥ 16 supports lookbehind; this pins the probe's sanity.
    expect(isRegexLookbehindSupported).toBe(true);
  });

  it('behaves like remark-gfm on modern runtimes (table + strikethrough + task list)', () => {
    const tree = parse('~~del~~\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done');
    const types = collectTypes(tree);
    expect(types).toContain('delete');
    expect(types).toContain('table');
    expect(types).toContain('listItem');
  });

  it('linkifies www/http literals on a runtime that keeps the transform', () => {
    // ⚠️ Read before "fixing" this: the title used to claim these links come
    // "via the kept enter/exit handlers", implying they survive the strip.
    // Measurement says otherwise — see the `legacy strip cost` test below.
    // This assertion only holds on a runtime where the strip does not run.
    const tree = parse('see www.example.com and https://example.com');
    const links: string[] = [];
    const walk = (n: MdastNode) => {
      if (n.type === 'link' && n.url) links.push(n.url);
      n.children?.forEach(walk);
    };
    walk(tree);
    expect(links).toContain('http://www.example.com');
    expect(links).toContain('https://example.com');
  });
});

describe('stripAutolinkLiteralTransforms', () => {
  it('clears transforms only on the autolink-literal extension', () => {
    const autolinkExt = {
      transforms: [() => undefined],
      enter: { literalAutolink: () => undefined },
      exit: { literalAutolinkWww: () => undefined },
    };
    const otherExt = {
      transforms: [() => undefined],
      enter: { gfmTable: () => undefined },
    };
    // remark-gfm pushes gfmFromMarkdown() (an array) as a single entry.
    const fromMarkdownExtensions: unknown[] = [[autolinkExt, otherExt]];

    stripAutolinkLiteralTransforms(fromMarkdownExtensions);

    expect(autolinkExt.transforms).toEqual([]);
    // enter/exit handlers must survive — they convert www/http tokens.
    expect(autolinkExt.enter.literalAutolink).toBeTypeOf('function');
    expect(otherExt.transforms).toHaveLength(1);
  });

  it('tolerates non-array entries and extensions without handlers', () => {
    const bare = { transforms: [() => undefined] };
    expect(() => stripAutolinkLiteralTransforms([bare, null, 42])).not.toThrow();
    expect(bare.transforms).toHaveLength(1);
  });
});

/**
 * The strip's real cost — the reason the module comment had to be rewritten.
 *
 * The previous comment claimed the only degradation was "a bare email like
 * a@b.com renders as text instead of a mailto: link", because www/http
 * tokens were said to be handled by the kept enter/exit handlers. A
 * differential through the real render chain says the handlers alone are not
 * enough: the *transform* performs the conversion for these inputs, and the
 * strip empties it.
 *
 * These tests build the legacy path by hand (Node supports lookbehind, so
 * `isRegexLookbehindSupported` is true here and the real plugin never strips)
 * while still using this module's own strip function — the measuring
 * instrument is the function under test, not a re-implementation of it.
 */
describe('legacy strip cost (what the wrapper actually gives up)', () => {
  const withStrip = (legacy: boolean) =>
    function (this: { data: (k: string) => unknown }, options?: unknown) {
      (remarkGfm as unknown as (this: unknown, o?: unknown) => void).call(this, options);
      if (!legacy) return;
      const exts = this.data('fromMarkdownExtensions');
      if (Array.isArray(exts)) stripAutolinkLiteralTransforms(exts);
    };

  const render = (markdown: string, legacy: boolean): string =>
    String(
      unified()
        .use(remarkParse)
        .use(withStrip(legacy))
        .use(remarkRehype)
        .use(rehypeStringify)
        .processSync(markdown),
    );

  it('proves the measuring setup can see a link at all (anti-vacuous)', () => {
    // Without this, a harness that silently never applied the strip would
    // report "0 differences" for every case below — the exact false
    // negative that produced the original wrong comment.
    expect(render('x=www.example.com', false)).toContain('<a href=');
  });

  it('strips www autolinks that the kept enter/exit handlers do not rescue', () => {
    // Each of these links WITH the transform and does NOT link without it.
    const cases = [
      'a/b/www.example.com',
      'x=www.example.com',
      '"www.example.com"',
      'see[www.example.com]',
      '<www.example.com>',
    ];
    for (const source of cases) {
      expect(render(source, false), `unstripped should link: ${source}`).toContain(
        '<a href=',
      );
      expect(render(source, true), `stripped should NOT link: ${source}`).not.toContain(
        '<a href=',
      );
    }
  });

  it('strips bracketed bare emails too, not only www links', () => {
    expect(render('[a@b.co]', false)).toContain('mailto:a@b.co');
    expect(render('[a@b.co]', true)).not.toContain('mailto:');
  });

  it('leaves space-separated links alone (the degradation is narrow, not total)', () => {
    // Guards the other direction: the strip must not be so broad that a
    // normal `see www.example.com` loses its link, otherwise the claim above
    // would be overstated in the opposite direction.
    expect(render('go to www.example.com now', false)).toContain('<a href=');
    expect(render('go to www.example.com now', true)).toContain('<a href=');
  });
});
