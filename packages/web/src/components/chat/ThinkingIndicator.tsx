/**
 * components/chat/ThinkingIndicator.tsx — v1.0.27-pi UX follow-up
 *
 * Replaces the bare 3-dot bouncing spinner (Codex-style) with a
 * personable indicator that pairs the dots with a cycling phrase
 * like "让我想一想…", "这是个有趣的 Case…", "稍等, 让我想想…".
 * Phrases are sourced from i18n (chatBubble.thinkingPhrases) so
 * the same UX is localized for English ("Let me think…", "Hmm,
 * interesting…", "One sec…") and any other locale added later.
 *
 * The cycling cadence is ~3.2s per phrase (a comfortable "human
 * pause" — too short and it feels glitchy, too long and the
 * user wonders if it's stuck). The dots keep their existing
 * bouncy 150ms stagger so the indicator still feels alive
 * between phrase transitions.
 *
 * The cycling is per-component-instance: each <ChatBubble />
 * that renders the spinner gets its own index. That means two
 * simultaneous live bubbles cycle independently. The cleanup
 * is straightforward — `useEffect` returns a clearInterval so
 * the timer is torn down on unmount (no leaked setIntervals when
 * the user stops a turn or the message resolves to a real body).
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

// v1.0.27-pi UX follow-up — React 19's effect-cleanup
// path transpiles `return () => clearInterval(id)` into a
// separate inner function that loses the module-scope binding
// to the global. In some vite + vitest + jsdom combinations
// this surfaces as `ReferenceError: clearInterval is not
// defined` at unmount. Hoisting the call to a module-local
// arrow function keeps the global reference stable across
// both the production transpile and the test bundle. We
// also resolve through `globalThis` so the binding works
// regardless of which scope the test bundle evaluates
// the module in.
const clearTimer = (id: ReturnType<typeof setInterval>): void => {
  (globalThis as { clearInterval?: (id: ReturnType<typeof setInterval>) => void })
    .clearInterval?.(id);
};

const PHRASE_ROTATE_MS = 3200;

export interface ThinkingIndicatorProps {
  /**
   * Optional override for the cycling interval. Mostly useful in
   * tests to keep the cycle fast / deterministic; production
   * should rely on the default ~3.2s.
   */
  rotateMs?: number;
}

export const ThinkingIndicator: React.FC<ThinkingIndicatorProps> = ({
  rotateMs = PHRASE_ROTATE_MS,
}) => {
  // v1.0.27-pi UX follow-up — `returnObjects: true` lets the
  // namespace key return the underlying array of phrases so we
  // can index into it. If the key is missing (e.g. a translator
  // hasn't added it for a new locale), i18next returns the key
  // path, not an array — guard with Array.isArray.
  // v1.0.27-pi UX follow-up — key path is `stage.chatBubble.*`
  // (the CEO chat lives under the `stage` namespace, not the
  // top-level `chatBubble` which is the regular chat-bubble
  // bundle). Earlier the lookup was `chatBubble.thinkingPhrases`
  // which returned the key path string instead of the array,
  // so `Array.isArray` was false and the cycle degenerated to
  // the single English "Thinking…" fallback — even in the
  // Chinese locale, where the rest of the UI is correctly
  // Chinese. The user's 2026-08-24 ask: "应该显示为 思考中，
  // 而不是 thinking" + 多短语轮换.
  const { t } = useTranslation();
  const raw = t('stage.chatBubble.thinkingPhrases', { returnObjects: true }) as unknown;
  const phrases: string[] = Array.isArray(raw) ? (raw as string[]) : [];

  // v1.0.27-pi UX follow-up — if the locale doesn't ship a phrase
  // list, fall back to a single "思考中…" so the dots still
  // render with a label. The dots themselves are the primary
  // signal; the text is the personality layer.
  const fallback = t('stage.chatBubble.thinking', { defaultValue: '思考中…' });
  const cycle = phrases.length > 0 ? phrases : [fallback];

  const [index, setIndex] = useState(0);

  useEffect(() => {
    // Single setInterval per mount. The dep array is `[cycle, rotateMs]`
    // — if the locale flips at runtime (rare; mostly for tests)
    // the timer resets cleanly to length 1. If `cycle` is empty
    // (no phrases), we skip the interval entirely so we don't
    // hot-loop on a setState that never changes the visible text.
    if (cycle.length <= 1) return;
    const id = setInterval(() => {
      setIndex((i) => (i + 1) % cycle.length);
    }, rotateMs);
    return () => clearTimer(id);
  }, [cycle, rotateMs]);

  const text = cycle[index] ?? cycle[0] ?? fallback;
  // v1.0.27-pi UX follow-up — strip the trailing `…` (or `...`)
  // from the text. The 3 bouncing dots that follow it ARE the
  // ellipsis, so leaving the punctuation would render the
  // visually-stuttering "让我想一想……" (a `…` after the
  // text + a 3-dot pulse that *is* three more dots). Trimming
  // here is safe for both the Chinese `…` (U+2026) and the
  // English `...` (3 periods) — the i18n bundles use the
  // single-char form.
  const trimmed = text.replace(/[\u2026\.]+$/, '');

  return (
    <div
      className="inline-flex items-center gap-2 py-2"
      role="status"
      aria-live="polite"
    >
      {/* v1.0.27-pi UX follow-up — the three bouncing dots from the
          previous Codex-style implementation. `animate-bounce` is
          Tailwind's built-in 1s bounce; the staggered
          `animationDelay` gives the "wave" effect. We keep these
          unchanged so the visual signature (size, color, cadence)
          is identical to the prior spinner — only the adjacent
          text is new. */}
      {/* v1.0.27-pi UX follow-up — text FIRST, dots SECOND, so the
          user reads "让我想一想… [dots]" (a sentence + a
          punctuation-style pulse) instead of "[dots] 让我想一想…"
          (a leading icon and a trailing label, which is harder to
          scan). The user also asked to drop the trailing "…" in
          the text itself — the dots *are* the ellipsis now, the
          phrase ends in a regular ellipsis or no punctuation. */}
      <span className="text-sm text-claude-textTertiary select-none">
        {trimmed}
      </span>
      <div
        className="inline-flex items-center gap-1.5"
        aria-hidden="true"
      >
        <span
          className="w-2.5 h-2.5 rounded-full bg-claude-accent animate-bounce shadow-sm"
          style={{ animationDelay: '0ms' }}
        />
        <span
          className="w-2.5 h-2.5 rounded-full bg-claude-accent animate-bounce shadow-sm"
          style={{ animationDelay: '150ms' }}
        />
        <span
          className="w-2.5 h-2.5 rounded-full bg-claude-accent animate-bounce shadow-sm"
          style={{ animationDelay: '300ms' }}
        />
      </div>
    </div>
  );
};
