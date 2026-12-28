/**
 * Accent color helpers.
 *
 * ADR-025: the accent is stored as a hex string (e.g. `#6366f1`) and applied
 * to the document root. To make Tailwind opacity modifiers (`bg-claude-accent/10`)
 * work on every supported browser (including macOS 13 Safari 16.0-16.3, which
 * lacks CSS relative-color syntax), we also publish the color as an "R G B"
 * triplet and build the Tailwind token as `rgb(var(--claude-accent-rgb) / <alpha-value>)`.
 */

/**
 * 默认主题色。必须与 `services/settings.ts` 的 `defaultSettings.accentColor`
 * 以及设置 → 外观 → 主题色 里的第一个预设保持一致（Indigo #6366f1），
 * 否则首帧（设置还没读出来）会闪一下旧色。
 */
const DEFAULT_ACCENT = '#6366f1';
const FALLBACK_TRIPLET = '99 102 241';

export function hexToRgbTriplet(hex: string): string {
  let value = (hex || '').trim().replace(/^#/, '');
  if (value.length === 3) {
    value = value.split('').map((c) => c + c).join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return FALLBACK_TRIPLET;
  const int = parseInt(value, 16);
  return `${(int >> 16) & 255} ${(int >> 8) & 255} ${int & 255}`;
}

/**
 * Publish the accent color (and its RGB triplet) as CSS variables on
 * `document.documentElement`. Call whenever the accent color changes.
 *
 * Also republishes `--cs-accent` / `--cs-accent-rgb`: the inline splash in
 * `index.html` reads those (see its `:root` block), so a user who picked a
 * non-default 主题色 sees it on the launch screen too — the splash is still
 * on screen while settings load, so this lands before it fades out.
 */
export function applyAccentColor(accent?: string): void {
  const color = accent || DEFAULT_ACCENT;
  const triplet = hexToRgbTriplet(color);
  const root = document.documentElement;
  root.style.setProperty('--claude-accent', color);
  root.style.setProperty('--claude-accent-hover', color);
  root.style.setProperty('--claude-accent-rgb', triplet);
  root.style.setProperty('--claude-accent-hover-rgb', triplet);
  root.style.setProperty('--cs-accent', color);
  root.style.setProperty('--cs-accent-rgb', triplet);
}
