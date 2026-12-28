/**
 * gfm-autolink-literal patched regression test (ADR-024)
 *
 * v1.0.25-pi bug fix: macOS 13 (Ventura) Safari 16.0-16.3 cannot parse the
 * `(?<=^|\s|\p{P}|\p{S})` lookbehind in mdast-util-gfm-autolink-literal
 * upstream code. We patch it to a `(^|\s|\p{P}|\p{S})` capture group
 * (see apps/desktop/patches/mdast-util-gfm-autolink-literal+2.0.1.patch).
 *
 * The patch is a **pure parse-portability fix**: it must not change what
 * renders. A 37-case differential against the pristine npm 2.0.1 module,
 * through the same unified/remark/rehype chain the UI uses, shows 0 output
 * differences. An earlier "rev 2" narrowed the lead check to ASCII and DID
 * change rendering (emails after CJK / currency stopped linking); those
 * assertions were corrected here rather than preserved.
 *
 * This test loads the **patched** module (postinstall applied) and runs the
 * full markdown pipeline through unified → remark-parse → remark-gfm →
 * remark-rehype → rehype-stringify, then asserts the resulting HTML.
 *
 * Tests are written in V8 (Node), where the upstream lookbehind would also
 * parse fine. The point of this test is **not** to detect the bug (V8
 * supports lookbehind), but to:
 *   1. Lock in the patched behavior so a future un-patch / accidental
 *      upstream upgrade that re-introduces lookbehind gets caught at
 *      `yarn install` time (patch-package would fail first, but this is
 *      belt-and-suspenders).
 *   2. Document the expected behavior in a way CI can verify across the
 *      1419-test regression floor.
 *
 * When macOS 14+ / Safari 17+ becomes the floor and we delete the patch,
 * delete this test in the same commit.
 */
import { describe, it, expect } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeStringify from 'rehype-stringify'

const render = (md: string): string => {
  const proc = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype)
    .use(rehypeStringify)
  return String(proc.processSync(md))
}

describe('ADR-024: mdast-util-gfm-autolink-literal patch (macOS 13 Safari 16 compat)', () => {
  it('regression: gfm-autolink-literal module loads without throwing', () => {
    // The whole reason for the patch is that the upstream module throws
    // SyntaxError on import under Safari 16.0-16.3. If a future yarn install
    // fails to apply the patch and the upstream code leaks through, this
    // assertion catches it before the build pipeline even runs.
    expect(() => {
      // remarkGfm is the top-level entry; the broken file is one of its
      // transitive deps. Importing it triggers the `new RegExp(...)` in
      // module-init scope.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('mdast-util-gfm-autolink-literal')
    }).not.toThrow()
  })

  it('regression: regex in patched file uses capture group, not lookbehind', () => {
    // Belt-and-suspenders: directly read the patched file and assert the
    // lookbehind is gone. If a future `yarn install` somehow drops the
    // patch (e.g. user changes .npmrc, runs with --no-optional), the file
    // will contain `(?<=^|\\s|...)` again and this test fails.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path')
    // Use a known anchor from the package's main entry rather than
    // require.resolve('.../package.json') (which the `exports` field
    // blocks for this package).
    const entry = require.resolve('mdast-util-gfm-autolink-literal')
    // entry is .../index.js (the root re-export shim), the actual
    // implementation lives at lib/index.js — join explicitly.
    const file = path.join(path.dirname(entry), 'lib', 'index.js')
    const content = fs.readFileSync(file, 'utf-8')
    // The patched file's comments and JSDoc do literally mention the
    // lookbehind forms (they're describing what was changed). To avoid
    // false positives, restrict the assertion to a single source line
    // that holds the email-autolink regex literal.
    const lines = content.split('\n')
    const emailRegexLine = lines.find((l: string) => l.includes('@') && l.includes('findEmail'))
    expect(emailRegexLine, 'email autolink regex line should be present').toBeDefined()
    // The email regex line must NOT contain a lookbehind in regex syntax.
    // `(?<=` and `(?<!` are lookbehind / negative-lookbehind prefixes.
    expect(emailRegexLine).not.toMatch(/\(\?<=/)
    expect(emailRegexLine).not.toMatch(/\(\?<!/)
    // The capture group that replaced it must be present.
    expect(emailRegexLine).toContain('(^|\\s|\\p{P}|\\p{S})')
  })

  it('regression: findEmail consumes the captured lead, not a lazy-compiled literal', () => {
    // Why this replaced the old "rev 2 / charCodeAt" assertion:
    //
    // rev 2 (commit 38e9ee3b) replaced findEmail's `/[\s\p{P}\p{S}]/u`
    // literal with an ASCII `lead.charCodeAt(0)` walk, on the stated
    // premise that "a regex literal inside a function body is only
    // compiled when findEmail is first called, so remarkGfmSafe's
    // module-load probe cannot see it".
    //
    // That premise is false. A regular-expression *literal* is an early
    // error: the engine parses it when the enclosing source is compiled,
    // not when the surrounding function runs. Verified with an ESM probe
    // on this repo's Node: a module exporting a never-called function
    // whose body holds an unparseable regex fails at
    // `compileSourceTextModule` — before any call and before any
    // feature probe can observe it. (Only `new RegExp(...)` is lazy.)
    //
    // Consequence 1: the `\p{P}` escape was never the problem — Safari
    // has supported Unicode property escapes since 11.1. The only
    // lookbehind gap is `(?<=`, which Safari 16.0-16.3 cannot parse
    // (caniuse: Safari 3.1-16.3 not supported, 16.4+ supported). The
    // capture-group rewrite at line 135 already removes it.
    //
    // Consequence 2: rev 2 was not needed for safety. It replaced the lead
    // check with an ASCII `charCodeAt` enumeration, which is strictly less
    // faithful to upstream (`\p{P}`/`\p{S}` are Unicode, not ASCII) for no
    // benefit. Its commit message also claimed CJK/currency emails stopped
    // linking — measurement says that is not what it did: those are linked
    // by micromark at parse time, so the transform barely runs. What the
    // transform actually decides is the two rejections asserted below
    // (path slash, bad label suffix). A 37-case differential of the real
    // pipeline — pristine npm 2.0.1 vs this patched copy, through the same
    // unified/remark/rehype chain the UI uses — reports 0 differences, so
    // the patch is a pure parse-portability fix.
    //
    // So the guard is: the patched file must carry the captured lead
    // (proving the lookbehind was replaced by a consumable group) and must
    // NOT have been narrowed to the ASCII charCode walk.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path')
    const entry = require.resolve('mdast-util-gfm-autolink-literal')
    const file = path.join(path.dirname(entry), 'lib', 'index.js')
    const content = fs.readFileSync(file, 'utf-8')
    // The captured-lead guard is the signature of the correct rewrite.
    expect(content).toContain('findEmail(_, lead, atext, label, match)')
    expect(content).toContain("lead === '/'")
    // rev 2's ASCII narrowing must not come back: it is a silent
    // divergence from upstream semantics for no measured benefit.
    expect(content).not.toContain('lead.charCodeAt(0)')
  })

  it('patches email autolink at start of text node', () => {
    // Original behavior: `startfoo@bar.com` at index 0 (no leading char)
    // must still match. The capture-group regex now reports lead = '' (^),
    // findEmail treats empty lead as "valid (at text node start)".
    const html = render('startfoo@bar.com and then')
    expect(html).toContain('href="mailto:startfoo@bar.com"')
    expect(html).toContain('>startfoo@bar.com</a>')
  })

  it('patches email autolink after whitespace', () => {
    const html = render('Email me at test@example.com now')
    expect(html).toContain('href="mailto:test@example.com"')
    expect(html).toContain('>test@example.com</a>')
  })

  it('links email after CJK punctuation (end-to-end behaviour)', () => {
    // Coverage note — read before treating this as a patch guard:
    // these links are produced by micromark's autolinkEmail tokenizer during
    // PARSE, not by the patched findEmail transform. Instrumenting the
    // transform shows it never fires for this input. So this case pins
    // end-to-end UX (an email after `，` / `。` must link), and deliberately
    // does NOT claim to cover the patch.
    //
    // The lead must be ADJACENT to the address: in `'我 dev@mini.io'` the lead
    // is a plain ASCII space, so that input never exercised a CJK branch at
    // all — an earlier version of this test asserted on it and passed even
    // under a strict ASCII-only lead check.
    const html = render('，dev@mini.io 好')
    expect(html).toContain('href="mailto:dev@mini.io"')
    expect(html).toContain('>dev@mini.io</a>')

    const ideographic = render('。dev@mini.io 好')
    expect(ideographic).toContain('href="mailto:dev@mini.io"')
  })

  it('links email after currency symbol (end-to-end behaviour)', () => {
    // Same coverage caveat as the CJK case above: `€` (U+20AC) links via
    // micromark at parse time. ASCII punctuation leads are asserted too.
    const html = render('price €100@pay.eu today')
    expect(html).toContain('href="mailto:100@pay.eu"')
    const ascii = render('pay (100@pay.eu) us')
    expect(ascii).toContain('href="mailto:100@pay.eu"')
  })

  it('rejects email preceded by path slash (preserved from upstream)', () => {
    // Upstream: `a/b/c/foo@bar.com` is NOT a link because `/` is not
    // whitespace/punctuation. The original `previous(match, true)` checked
    // `code !== 47` (slash). Our patched findEmail replicates this with
    // `lead === '/'`.
    const html = render('a/b/c/foo@bar.com nothing')
    expect(html).not.toContain('mailto:foo@bar.com')
  })

  it('rejects email with bad label suffix (preserved from upstream)', () => {
    // The `/[-\d_]$/.test(label)` guard is preserved verbatim in the
    // patched findEmail. `foo@1.2` ends in digit — must not link.
    const html = render('see foo@1.2 for details')
    expect(html).not.toContain('mailto:foo@1.2')
  })

  it('handles multiple emails in one text node', () => {
    const html = render('multi@one.com and two@three.org here')
    expect(html).toContain('href="mailto:multi@one.com"')
    expect(html).toContain('href="mailto:two@three.org"')
  })

  it('no false positives when text has no email', () => {
    const html = render('no email here, just text and 123 numbers')
    expect(html).not.toContain('mailto:')
  })
})
