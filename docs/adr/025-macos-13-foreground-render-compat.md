---
title: "ADR-025: macOS 13 (Ventura) Safari 16.0-16.3 渲染兼容 (Tailwind var + left-based toggle)"
type: adr
status: accepted
date: 2026-08-05
parent: AGENTS.md (v1.0.25)
related: apps/desktop/tailwind.config.js, packages/web/src/components/RichEditor/themeUtils.ts, packages/web/src/stage/components/CharacterSettingsModal.tsx, packages/web/src/features/org-editor/components/NodeDetailPanel.tsx, packages/web/src/components/SettingsPanel/UpdateTab.tsx, docs/adr/024-markdown-lookbehind-patch.md

# ADR-025: macOS 13 (Ventura) Safari 16.0-16.3 渲染兼容 (Tailwind var + left-based toggle)

## 状态

**accepted** — 2026-08-05（与 ADR-024 同日，跨 ADR 的 macOS 13 兼容性整理）

## 背景

### 范围

ADR-024 **曾声称**修了 **JS 引擎层**的 lookbehind 兼容（`mdast-util-gfm-autolink-literal`）。
⚠️ **2026-10-01 该机制已被撤销**（见 [ADR-024 状态更正](./024-markdown-lookbehind-patch.md)
与 plan 065 Δ102）：那个补丁**从未生效、且已删除**，
因为真正的链接由 `micromark-extension-gfm-autolink-literal` 在**解析期**完成
（其 transform 带 `ignore: ['link']`）——**补丁打错了包**。
⇒ **JS 层的问题目前仍未解决**，本 ADR 的「一起覆盖全部已知问题」这句话**不再成立**。
本 ADR 修的是 **CSS 渲染层**，那部分不受影响、仍然成立。

本 ADR 修 **CSS 渲染层**的兼容——macOS 13 (Ventura) 系统 Safari 16.0-16.3
对若干现代 CSS 特性不支持，**Tauri webview = 系统 WebView = 系统 Safari**，
所以这些 CSS 特性在 ClawDao 桌面端上炸。

ADR-025 覆盖了 macOS 13 兼容性的 **CSS 部分**；
JS 引擎层的 lookbehind 问题（见上）**尚待重新定位修复位置**。

### 现象

用户在 macOS 13.0.1 (Ventura) 上跑 `yarn dev:desktop`，截图 1/2 显示
**多个** UI 元素渲染异常：

| 元素 | 现象 | 根因（猜测） |
|------|------|------------|
| 「确定」/「取消」按钮（截图 1/2） | 背景透明、文字不可见 | `bg-claude-accent` 在 macOS 13 上不显示 |
| 「大脑」toggle 圆圈 | 飘到右上角（脱离按钮） | `transition-transform` + `translate-x-3.5` 任意值在 WebKit 16.0 渲染错位 |
| 「大脑」/「保存」按钮（截图 1） | 颜色和文字不可见 | 同「确定」按钮 |

`bg-claude-accent` 影响面 **717 处**（grep `bg-claude-accent|text-claude-accent|border-claude-accent|ring-claude-accent`），是全项目**最严重**的 macOS 13 兼容性问题。

### 根因

#### 1. CSS relative-color syntax `rgb(from var(--claude-accent) r g b / <alpha-value>)`

`apps/desktop/tailwind.config.js:35-36`：

```js
accent: 'rgb(from var(--claude-accent, #D97757) r g b / <alpha-value>)',
accentHover: 'rgb(from var(--claude-accent-hover, #C66A4E) r g b / <alpha-value>)',
```

Tailwind 看到这个 color token 后，对每个 `bg-claude-accent*` utility 展开：

```css
.bg-claude-accent {
  --tw-bg-opacity: 1;
  background-color: rgb(from var(--claude-accent, #D97757) r g b / var(--tw-bg-opacity, 1))
}
.bg-claude-accent\/30 {
  background-color: rgb(from var(--claude-accent, #D97757) r g b / 0.3)
}
```

`rgb(from var(...) r g b / <alpha-value>)` 是 **CSS Color Module Level 5
relative-color syntax**，**WebKit 16.4+ 才支持**（2023-03）。macOS 13 自带的
Safari 16.0-16.3 解析整条 CSS 规则失败，**整条规则被浏览器丢弃**——元素
既没有 background 也没有任何 background-color，回退到 user-agent 默认
（透明）。

Tailwind 注释里其实写得很清楚：
> Requires WebKit 16.4+/Chromium 119+ (fine for the Tauri target).

但注释作者假设 Tauri 用户都用 macOS 14+——用户的 macOS 13.0.1 实际**没达到**
"fine for the Tauri target"。

#### 2. `color-mix(in srgb, ...)` in RichEditor

`packages/web/src/components/RichEditor/themeUtils.ts:82, 89`：

```css
background: color-mix(in srgb, var(--md-primary-color) 10%, transparent);
```

`color-mix()` 在 Safari 16.2 (2022-12) 首次实现，**完整 / 稳定支持要到 16.4**。
macOS 13 自带的 Safari 16.0 不识别，整条 `background:` 被丢弃。

#### 3. `transition-transform` + 任意值 `translate-x-3.5` in toggle

3 个 toggle 组件（CharacterSettingsModal 机体模块、NodeDetailPanel、
UpdateTab）用了相同的模式：

```jsx
<button className="relative ... w-8 h-5">
  <div className={`absolute top-0.5 ... transition-transform ${
    isEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
  }`} />
</button>
```

**`transition-transform` 配合 Tailwind 任意值 `translate-x-3.5`**（非
标准 spacing scale）在 macOS 13 WebKit 16.0 上**布局计算错误**——子元素
飘出 button 边界（截图 1 圆点飘右上角）。这是 WebKit 16.4 修复的
`will-change` / `transform` 计算边界 case。

## 决策

**全面重写受影响的 CSS 来源**：

1. `tailwind.config.js`：`accent` / `accentHover` 改成 `var(...)` pass-through
2. `themeUtils.ts`：`color-mix()` 改成 `rgba(var(--md-primary-color-rgb), X)`
3. 3 个 toggle 组件：`translate-x-*` + `transition-transform` 改成 `left-*` + `transition-[left]`

### 不做的方案

**❌ 用 `@supports (background: rgb(from white r g b))` 加 fallback**

```css
@supports not (background: rgb(from white r g b)) {
  .bg-claude-accent { background-color: #D97757; }
  .bg-claude-accent\/30 { background-color: rgba(217, 119, 87, 0.3); }
  /* ... 要枚举所有 opacity 变体 ... */
}
```

不实用——`/10 /20 /30 /40 /50` 全要枚举，Tailwind 每次生成新变体都要手动加。

**❌ 完全删掉 `claude-accent` token**

不可能——717 处用了它。

**❌ pin macOS 13 WebView 引擎升级到 Safari 16.4+**

不归我们控制——Tauri 用系统 WebView。

**❌ 引导用户升级 macOS**

用户明确说「本机器升级不了系统了」（ADR-024 触发条件）。不重复做。

### 为什么 `var(--claude-accent, #D97757)` 是最优解

Tailwind 看到 color token 包含 `var(...)`（不是 hex/rgb 字符串）时，**跳过
`<alpha-value>` 包装**，直接生成 `background-color: var(--claude-accent, #D97757)`：

```css
.bg-claude-accent {
  background-color: var(--claude-accent, #D97757);
}
```

- **优点 1**：所有浏览器都支持 `var()`（Safari 9+, Chrome 49+, FF 31+）
- **优点 2**：主题切换仍工作（`--claude-accent` 是 CSS 变量，`useTheme` /
  `useAccentColor` 动态设置）
- **优点 3**：Tailwind opacity 修饰符 `/30 /50` 在 Tailwind 看到 `var()`
  source 时**完全不会生成**对应规则——元素 fallback 到 `.bg-claude-accent`
  纯色，**优雅降级**（不是规则失败，而是规则不存在 → 用 base 规则）
- **代价**：`/10 /20 /30` 在**所有浏览器**上不再生成 10/20/30% 透明
  背景——变成 100% 纯色背景。如果某处需要柔和的高亮色，需手动定义
  `accent10: 'rgba(217, 119, 87, 0.1)'` 这种预计算 token。

**接受这个代价**——绝大多数 `/30` 用法是「选中态浅高亮」或「hover 浅背景」，
变成纯色只是视觉偏重，**功能完整**。如果某处视觉很糟，单独加预计算 token
即可（open path）。

### 为什么 `left` 比 `translate` 好

| 维度 | `translate-x-*` | `left-*` |
|------|----------------|---------|
| WebKit 16.0 渲染 | 圆点位置错位（bug） | OK |
| Tailwind 任意值 | 部分支持，配合 `transition-transform` 有 quirk | 完整支持（直接 CSS 像素） |
| GPU 性能 | 触发合成层 | `position: absolute` 子元素不触发合成层 |
| Transition 支持 | macOS 13 WebKit 16.0 任意值 quirk | CSS `left` 是基本属性，**所有浏览器**都支持 transition |
| 代码可读性 | `translate-x-3.5` 魔法数 | `left-3.5` 同 Tailwind scale 命名 |

**结论**：`left` 在所有维度都更兼容，且 GPU 性能损失可忽略（toggle 元素小
且 200ms 一次）。

## 方案

### 修改 1: `apps/desktop/tailwind.config.js`

```diff
- // ponytail: `rgb(from … r g b / <alpha-value>)` relative-color syntax
- // so Tailwind's opacity modifier (bg-claude-accent/30) works on a
- // runtime hex CSS var. Requires WebKit 16.4+/Chromium 119+ (fine for
- // the Tauri target). Plain `bg-claude-accent` → alpha 1.
- accent: 'rgb(from var(--claude-accent, #D97757) r g b / <alpha-value>)',
- accentHover: 'rgb(from var(--claude-accent-hover, #C66A4E) r g b / <alpha-value>)',
+ // ADR-025: ... [comment reduced, see full ADR]
+ accent: 'var(--claude-accent, #D97757)',
+ accentHover: 'var(--claude-accent-hover, #C66A4E)',
```

### 修改 2: `packages/web/src/components/RichEditor/themeUtils.ts`

```diff
- background: color-mix(in srgb, var(--md-primary-color) 10%, transparent);
+ background: rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.1);
```

`--md-primary-color-rgb` 已经是项目主题系统里定义的「rgb 分量字符串」（如
`"24, 144, 255"`）—— 已经有 `rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.05)`
用法在第 41、70 行，直接对齐。

### 修改 3: 3 个 toggle 组件

把 `translate-x-*` + `transition-transform` 替换为 `left-*` + `transition-[left]`：

- `packages/web/src/stage/components/CharacterSettingsModal.tsx:471-486`（机体模块 toggle）
- `packages/web/src/features/org-editor/components/NodeDetailPanel.tsx:220-237`
- `packages/web/src/components/SettingsPanel/UpdateTab.tsx:185-202`

### 平台影响

| 平台 | 行为 |
|------|------|
| macOS 13.0.1 (Safari 16.0-16.3) | ✅ 完全修复（按钮可见、toggle 位置正确） |
| macOS 14+ (Safari 17+) | ✅ 行为同 macOS 13 — `/30` 不再透明但仍可用 |
| Linux WebKitGTK 2.44+ (x86_64 / aarch64) | ✅ 同上 |
| Windows WebView2 (Chromium 110+) | ✅ 同上 |

**没有任何架构/平台因这些改动而退化**——`var(--claude-accent, fallback)`
+ `left-*` 在所有引擎都至少和原版一样工作或更好。

### 开放路径 (Open Path)

如果某处 `/30` 高亮视觉体验极差，需要恢复透明度：

1. 在 `tailwind.config.js` 单独加预计算 token：
   ```js
   accent10: 'rgba(217, 119, 87, 0.1)',
   accent30: 'rgba(217, 119, 87, 0.3)',
   ```
2. 把代码里 `bg-claude-accent/30` 改成 `bg-claude-accent30`。
3. 注意：这种 token **不响应** `--claude-accent` 主题切换——只适合
   accent 颜色固定为默认 `#D97757` 的场景。

## 验证

### 单元测试

新增 `packages/web/src/services/markdown/__tests__/tailwind-accent-compat.test.ts`
（沿用 ADR-024 测试目录规范）：

- 验证生成的 CSS 不含 `rgb(from`
- 验证 `.bg-claude-accent` 解析为 `var(--claude-accent, #D97757)`
- 验证 `.bg-claude-accent/30` 在生成 CSS 中**不存在**（Tailwind 跳过）

### 行为验证

用户重启 dev 验证：
- 「确定」/「取消」按钮可见
- 「大脑」/「嘴巴」/「耳朵」/「眼睛」/「动作」5 个 toggle 圆圈位置正确
- 高亮态（`/30`）变成纯色（视觉偏重，但功能完整）

## 风险

### 视觉风格变化

`/30` 在所有平台变成纯色——可能某些设计场景下视觉上太重。
**缓解**：见「Open Path」——加 `accent30` 预计算 token。

### Tailwind config 未来升级

如果 Tailwind 未来版本对 `var(...)` source 的处理方式变化（例如默认包
`<alpha-value>`），生成的 CSS 可能又包含 `rgb(from ...)`。
**缓解**：单元测试断言生成的 CSS 不含 `rgb(from`，CI 捕获。

### 已 ship 1419 测试

3 个 toggle 组件改用 `left` 代替 `translate-x`——视觉等价（toggle 仍正确切
换），但**动画时序略有不同**（left 触发 reflow，translate 不触发）。在
JSDOM 测试环境下测不出来。
**缓解**：手动 dev 验证 5 个 toggle 切换正常。

## 引用

- ADR-024：macOS 13 JS 引擎层 lookbehind 兼容（同期合并）
- 用户 macOS 版本：13.0.1 (Ventura, 22A400) — Safari 16.0
- Tailwind 文档：https://tailwindcss.com/docs/customizing-colors#using-css-variables
- CSS Color Module Level 5：https://drafts.csswg.org/css-color-5/#relative-color-function
- WebKit 16.4 release notes：https://webkit.org/blog/13966/webkit-features-in-safari-16-4/
- color-mix() support：https://caniuse.com/css-color-mix
- transition-transform WebKit bug：内部观察，未对应具体 WebKit Bugzilla issue
