/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  // Plan 28 Stage 7: 'class' mode lets `useTheme` drive the
  // dark/light switch via the `<html>` class. Default Tailwind
  // 'media' mode would lock us to the OS preference; 'class'
  // honours the user's explicit choice (light/dark/system) and
  // is updated by `useTheme` whenever the mode or system pref
  // changes. The `dark:` utility is what the rest of the app
  // already uses; this just wires up the trigger.
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        claude: {
          bg: '#F8F9FB',
          darkBg: '#0F1117',
          surface: '#FFFFFF',
          surfaceHover: '#F7F7F8',
          surfaceInset: '#F0F0F2',
          surfaceMuted: '#E5E5E7',
          text: '#1A1D23',
          textSecondary: '#6B6E76',
          secondaryText: '#6B6E76',
          border: '#E5E5E7',
          borderLight: '#F0F0F2',
          darkBorderLight: '#1B1B1D',
          // ADR-025: dropped `rgb(from var(--claude-accent) r g b / <alpha-value>)`
          // because macOS 13 (Ventura) ships Safari 16.0-16.3 which doesn't
          // support CSS relative-color syntax. With the rgb(from …) wrapper,
          // Tailwind generated `rgb(from var(...) r g b / <alpha-value>)` for
          // every `bg-claude-accent*` utility — Safari 16.0-16.3 failed to
          // parse the entire rule, leaving the rules invisible (the "确定" /
          // "取消" button root cause).
          //
          // New form: pass-through `var(--claude-accent, #D97757)`. Tailwind
          // sees `var(...)` (not a hex/rgb) and skips its `<alpha-value>`
          // wrapper, so generated CSS is just `background-color: var(...)` —
          // compatible with every browser that has CSS variables (Safari 9+,
          // all Chromium, all Firefox).
          //
          // Trade-off (acceptable): Tailwind's opacity modifier
          // (`bg-claude-accent/30`) is silently dropped on every browser
          // because the source color isn't a `rgb(r g b / <alpha-value>)`
          // form Tailwind can splice into. macOS 13 → /30 falls back to
          // solid color (graceful). macOS 14+ → also /30 falls back to solid
          // (no longer gets the soft 30% tint that was the whole point).
          // If you need the soft tint, use a dedicated token (e.g.
          // `accent10: 'rgba(217,119,87,0.1)'`) — see ADR-025 §"Open path".
          // ADR-025 follow-up (v1.0.28-pi): build the token from the "R G B"
          // triplet var so Tailwind 3 can splice `<alpha-value>` into it.
          // `rgb(var(--claude-accent-rgb) / <alpha-value>)` uses plain
          // space-separated rgb() (Safari 12.1+), NOT the relative-color
          // syntax that macOS 13 Safari 16.0-16.3 cannot parse — so
          // `bg-claude-accent/10` finally renders as a soft tint instead of
          // being dropped (the bug behind invisible selected rows in Space).
          accent: 'rgb(var(--claude-accent-rgb) / <alpha-value>)',
          accentHover: 'rgb(var(--claude-accent-hover-rgb) / <alpha-value>)',

          // ── v1.0.33 / plan 077：补齐「死类」 ──────────────────────────
          //
          // ⭐ 背景：这四个键**以前根本不存在** ⇒ Tailwind 不生成对应类
          //   ⇒ `text-claude-textTertiary` 之类**静默落空**（文字继承父色，
          //   看起来「不淡」）。全仓 162 处用着它、60 个文件受影响。
          //   ⇒ 这里补上键（而不是逐处改用法）—— 一处补齐，全仓生效。
          //
          //   `textTertiary` = 第三级文字（时间戳 / 提示 / 次要说明），
          //   比 `textSecondary`(#6B6E76) 更弱，但**仍满足**正文可读性
          //   （浅色底对比度 ≈ 3.1:1，暗色底 ≈ 5.7:1）。
          textTertiary: '#8A8D95',
          // `textMuted` 是另一批作者写的同义类（6 处）⇒ 同值，避免两种叫法两种色。
          textMuted: '#8A8D95',
          // 语义色（错误 / 警告）—— 以前只写了 `text-claude-error` 却没有键。
          error: '#DC2626',
          // ⚠️ 用 `rgb(R G B / <alpha-value>)` 形式 ⇒ `bg-claude-errorSoft/10`
          //   这类**透明度修饰符**才能被 Tailwind 拼出来
          //   （hex 形式拼不出 `/10`；`rgb(from …)` 形式 Safari 13 解析不了 —— 见 index.css 注释）。
          errorSoft: 'rgb(220 38 38 / <alpha-value>)',
          warning: '#D97706',
          // 品牌蓝（任务中心 / 组织编辑器）—— 调色板里从来没有蓝。
          blue: 'rgb(59 130 246 / <alpha-value>)',

          // ── v1.0.34 / plan 099 §22：反馈工作台语义色补键 ──────────────
          //
          // ⭐ 背景：设计稿（ddn-hub `feedback-clawdao-client.html`）用了
          //   紫（已就绪 / 安全）与青（修复中 / 待验证 / 反馈）两个语义色，
          //   而本调色板**没有这两个键** ⇒ Tailwind 不生成对应类
          //   ⇒ `text-claude-purple` 之类**静默落空**（继承父色，看着「没上色」）。
          //
          // ⭐ 处理方式沿用 v1.0.33 / plan 077 的先例：**补键**，不改各组件的用法
          //   （改用法 = 横跨几十个文件做一次性 sweep，收益低、冲突高）。
          //
          // ⚠️ 用 `rgb(R G B / <alpha-value>)` 形式 ⇒ `bg-claude-purple/10`
          //   这类透明度修饰符才能被 Tailwind 拼出来（hex 拼不出）。
          purple: 'rgb(124 58 237 / <alpha-value>)',
          cyan: 'rgb(8 145 178 / <alpha-value>)',

          // ── 暗色变体（配合 `dark:` 前缀使用）─────────────────────────
          darkSurface: '#1B1B1D',
          darkSurfaceHover: '#2B2B2D',
          darkSurfaceInset: '#111113',
          darkSurfaceMuted: '#2B2B2D',
          darkText: '#E4E5E9',
          darkTextSecondary: '#9CA3AF',
          darkTextTertiary: '#71717A',
          darkTextMuted: '#71717A',
          darkError: '#F87171',
          darkWarning: '#FBBF24',
          darkBorder: '#2B2B2D',
        }
      },
      boxShadow: {
        subtle: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
        modal: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
      }
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
  ],
}
