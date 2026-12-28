/**
 * Tailwind config macOS 13 compat test (ADR-025)
 *
 * v1.0.25-pi bug fix: tailwind.config.js used `rgb(from var(--claude-accent)
 * r g b / <alpha-value>)` for the `claude-accent` and `claude-accentHover`
 * color tokens. That CSS relative-color syntax is **WebKit 16.4+ only**;
 * macOS 13 (Ventura) ships Safari 16.0-16.3 and silently dropped the entire
 * `background-color:` rule, making every `bg-claude-accent*` button
 * (Submit/Cancel/toggle/tabs) invisible.
 *
 * The v1.0.25-pi fix passed the hex through as `var(--claude-accent, #D97757)`.
 * That works everywhere but silently **dropped opacity modifiers**: the
 * compiled CSS had no `.bg-claude-accent/10` rule at all, so "selected"
 * states that relied on a soft tint (e.g. Space file rows) rendered with
 * no background at all.
 *
 * Follow-up (Space UX pass): the tokens are built from an "R G B" triplet
 * CSS variable —
 * `accent: 'rgb(var(--claude-accent-rgb) / <alpha-value>)'` — which is
 * **not** relative-color syntax. Plain space-separated `rgb(R G B / A)` is
 * supported since Safari 12.1 / Chrome 65 / Firefox 52, so macOS 13
 * Safari 16.0-16.3 parses it fine while `bg-claude-accent/30` finally
 * generates a real translucent rule on every engine. The `--claude-accent-rgb`
 * triplet is published by `applyAccentColor()` (utils/accentColor.ts) and
 * defaults in index.css `:root`.
 *
 * The tests below lock in that contract: never `rgb(from ...)`, always
 * `rgb(var(--claude-accent-rgb) / <alpha>)`.
 */
import { describe, it, expect } from 'vitest'

// We re-derive the relevant Tailwind output by spawning the CLI — same
// approach as ADR-024's regex-shape assertion, but a bit heavier because
// Tailwind needs the project config + content scan.
//
// Why not just read the source? Because the *generated CSS* is what the
// browser actually parses. The source token could be
// `var(--claude-accent, #D97757)` but Tailwind might still emit
// `rgb(from ...)` if its own output pipeline changes. We assert on the
// pipeline's actual output.

import { execSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

function runTailwindOnce(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-accent-'))
  try {
    const inFile = join(dir, 'input.css')
    const outFile = join(dir, 'output.css')
    writeFileSync(inFile, '@tailwind utilities;')
    const contentFile = join(dir, 'content.txt')
    writeFileSync(contentFile, content)
    // Use the project's real tailwind config but with a stripped content
    // path so we only emit utilities for our test fixture.
    // Test file lives at src/services/markdown/__tests__/, so we need to
    // walk up 4 levels to reach apps/desktop/.
    const projectRoot = join(__dirname, '..', '..', '..', '..')
    const twBin = join(projectRoot, 'node_modules', '.bin', 'tailwindcss')
    execSync(
      `"${twBin}" -c "${join(projectRoot, 'tailwind.config.js')}" -i "${inFile}" -o "${outFile}" --content "${contentFile}"`,
      { stdio: 'pipe' },
    )
    return readFileSync(outFile, 'utf-8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('ADR-025: tailwind.config.js macOS 13 accent compat', () => {
  it('emits no rgb(from …) relative-color syntax anywhere', () => {
    // Belt-and-suspenders: if a future contributor reverts the config
    // back to `rgb(from var(...) r g b / <alpha-value>)` (e.g. for
    // opacity-modifier support), this test fails. Covers the entire
    // generated stylesheet, not just the accent utilities — a
    // regression in any other token also trips the alarm.
    const css = runTailwindOnce(
      '<div class="bg-claude-accent bg-claude-accent/30 text-claude-accent border-claude-accent ring-claude-accent" />',
    )
    expect(css).not.toContain('rgb(from')
  })

  it('emits .bg-claude-accent as rgb(var(--claude-accent-rgb) / 1)', () => {
    // Triplet-based token: opaque by default, but alpha-splittable.
    const css = runTailwindOnce('<div class="bg-claude-accent" />')
    expect(css).toMatch(
      /\.bg-claude-accent\s*\{\s*--tw-bg-opacity:\s*1;\s*background-color:\s*rgb\(var\(--claude-accent-rgb\)\s*\/\s*var\(--tw-bg-opacity,\s*1\)\)\s*\}/,
    )
  })

  it('emits .bg-claude-accentHover as rgb(var(--claude-accent-hover-rgb) / 1)', () => {
    const css = runTailwindOnce('<div class="bg-claude-accentHover" />')
    expect(css).toMatch(
      /\.bg-claude-accentHover\s*\{\s*--tw-bg-opacity:\s*1;\s*background-color:\s*rgb\(var\(--claude-accent-hover-rgb\)\s*\/\s*var\(--tw-bg-opacity,\s*1\)\)\s*\}/,
    )
  })

  it('emits .bg-claude-accent/30 as a real translucent rule', () => {
    // The whole point of the triplet follow-up: `bg-claude-accent/30`
    // must generate `rgb(var(--claude-accent-rgb) / 0.3)` — a true
    // soft tint — on every supported browser (Safari 12.1+).
    const css = runTailwindOnce('<div class="bg-claude-accent/30" />')
    expect(css).toMatch(
      /\.bg-claude-accent\\?\/30\s*\{\s*background-color:\s*rgb\(var\(--claude-accent-rgb\)\s*\/\s*0\.3\)\s*\}/,
    )
  })

  it('emits dark: variant of accent using the same rgb() form (theme-safe)', () => {
    // We assert that the dark variant is also free of rgb(from) — covers
    // the dark: prefix that useTheme injects via the `dark` class on
    // <html>. (Tailwind generates both base and dark variants for the
    // `colors` config regardless of darkMode; we just want to make sure
    // the dark mode path doesn't smuggle in rgb(from).)
    const css = runTailwindOnce('<div class="bg-claude-accent dark:bg-claude-accent" />')
    const matches = css.match(/var\(--claude-accent-rgb/g) ?? []
    expect(matches.length).toBeGreaterThanOrEqual(1)
    expect(css).not.toContain('rgb(from')
  })
})
