/**
 * remark-gfm wrapper that is safe on legacy WebKit (Safari < 16.4).
 *
 * Background: `mdast-util-gfm-autolink-literal@2` (a remark-gfm dependency)
 * ships a lookbehind regex at markdown-render time:
 *
 *   /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu
 *
 * Lookbehind `(?<=…)` requires JavaScriptCore from Safari 16.4 (macOS 13.3).
 * WKWebView on older macOS — which is most Intel Macs that cannot upgrade
 * past Monterey/Ventura — cannot *parse* that pattern.
 *
 * ⚠️ This wrapper does **not** protect against that. A regular-expression
 * *literal* is an early error: the engine parses it when the enclosing
 * source is compiled, not when the surrounding function runs. So on a
 * legacy WebKit the throw happens at module-parse time, before any
 * feature probe here could observe it — verified with an ESM probe (a
 * module exporting a never-called function whose body holds an unparseable
 * regex fails at `compileSourceTextModule`, before any call).
 *
 * The thing that actually fixes the crash is the source patch in
 * `apps/desktop/patches/mdast-util-gfm-autolink-literal+2.0.1.patch`,
 * which rewrites the lookbehind to a `(^|\s|\p{P}|\p{S})` capture group.
 * The whole `remark-gfm` dependency chain now contains **zero** lookbehind
 * and zero named-capture-group literals (AST-scanned with the same criteria
 * as `legacy-regex-safety.test.ts`), so this wrapper's strip is now a
 * belt-and-suspenders path that never fires on the current dependency set.
 *
 * ⚠️ The strip is **not** free, though, and this is why it must stay
 * opt-in-by-absence rather than be "harmless". Removing the autolink
 * transform costs more than the bare-email case its comment used to
 * advertise: a 36-case differential through the real
 * `unified → remark-parse → remark-gfm → remark-rehype → rehype-stringify`
 * chain, using this module's own `stripAutolinkLiteralTransforms`, shows
 * **7 cases where the stripped build renders differently** — and 6 of them
 * are `www.` links, not emails:
 *
 *   a/b/www.example.com   x=www.example.com   "www.example.com"
 *   see[www.example.com]  <www.example.com>   [a@b.co]
 *
 * So if the strip ever does run on a legacy runtime, `www.` autolinks and
 * bracketed emails stop linking too. The previous revision of this comment
 * claimed the opposite — that `www.`/`http(s):` links are "tokenized by
 * micromark, converted by the extension's enter/exit handlers, which we
 * keep" and are therefore unaffected. Measurement says otherwise: keeping
 * the enter/exit handlers is not sufficient, because the **transform**
 * (not the handlers) is what performs the conversion for those cases.
 *
 * On modern runtimes (lookbehind supported) this is a pure passthrough.
 */
import remarkGfm from 'remark-gfm';
import type { Options as RemarkGfmOptions } from 'remark-gfm';
import type { Plugin } from 'unified';

/**
 * remark-gfm 通过 `this.data('fromMarkdownExtensions', …)` 注册解析扩展。
 * 此前该字段的类型由 @mdx-js/mdx 的模块增强提供；移除 @mdx-js/mdx 后
 * 在此显式声明，保持 unified 插件类型自洽（unified 官方推荐模式）。
 */
declare module 'unified' {
  interface Data {
    fromMarkdownExtensions?: unknown[];
  }
}

/** Minimal structural view of a mdast-util-from-markdown extension. */
interface FromMarkdownExtensionLike {
  enter?: Record<string, unknown>;
  transforms?: unknown[];
}

/**
 * Runtime feature detection for RegExp lookbehind. WKWebView < Safari 16.4
 * throws a SyntaxError when the pattern is compiled, so probe with try/catch
 * instead of a UA check.
 */
export const isRegexLookbehindSupported = ((): boolean => {
  try {
    // eslint-disable-next-line prefer-regex-literals -- probing engine support requires runtime construction
    new RegExp('(?<=a)b');
    return true;
  } catch {
    return false;
  }
})();

/**
 * Remove the `transforms` array from the GFM autolink-literal extension
 * inside a `data.fromMarkdownExtensions` list (mutates in place). The
 * autolink extension is identified by its `literalAutolink` enter handler;
 * its enter/exit handlers are left intact so micromark-tokenized
 * `www.`/`http(s):` links still become `link` nodes.
 *
 * Exported for unit tests.
 */
export function stripAutolinkLiteralTransforms(fromMarkdownExtensions: unknown[]): void {
  for (const entry of fromMarkdownExtensions) {
    const extensions = Array.isArray(entry) ? entry : [entry];
    for (const extension of extensions) {
      const ext = extension as FromMarkdownExtensionLike | null | undefined;
      if (ext && ext.enter && 'literalAutolink' in ext.enter) {
        ext.transforms = [];
      }
    }
  }
}

/**
 * Drop-in replacement for `remark-gfm`. Use exactly like the upstream
 * plugin: `.use(remarkGfmSafe)` / `remarkPlugins={[remarkGfmSafe]}`.
 */
const remarkGfmSafe: Plugin<[(RemarkGfmOptions | null | undefined)?]> = function (options) {
  remarkGfm.call(this, options);
  if (isRegexLookbehindSupported) return;
  const fromMarkdownExtensions = this.data().fromMarkdownExtensions;
  if (Array.isArray(fromMarkdownExtensions)) {
    stripAutolinkLiteralTransforms(fromMarkdownExtensions);
  }
};

export default remarkGfmSafe;
