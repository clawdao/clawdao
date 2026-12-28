---
title: "ADR-024: patch mdast-util-gfm-autolink-literal 去掉 lookbehind (macOS 13 Safari 16 兼容)"
type: adr
status: accepted
date: 2026-08-05
parent: AGENTS.md (v1.0.25)
related: apps/desktop/patches/marked+18.0.4.patch, apps/desktop/package.json (postinstall)

# ADR-024: patch mdast-util-gfm-autolink-literal 去掉 lookbehind (macOS 13 Safari 16 兼容)

## 状态

**⚠️ 2026-10-01：机制已撤销，需求未解决**（clawdao plan 065 Δ102）

本 ADR 提出的补丁文件 `mdast-util-gfm-autolink-literal+2.0.1.patch`
**已删除**，原因有两条**实测**结论：

1. **它从未成功应用过。** 直接跑 `node apps/desktop/scripts/postinstall-patches.mjs`
   → `patch-package 8.0.1` 报 `could not be parsed` → **exit 1**；
   而该脚本用 `process.exit(result.status)` 直接传播 ⇒ **`yarn install` 是坏的**。
   （补丁第二个 hunk 的头声明 `+/24`，实际 `+/39`，不自洽。）
2. **即使能应用也不改变行为。** rev2 确实会被打进 `lib/index.js`、结构测试也确实转绿，
   但 2 条**行为**断言纹丝不动 —— 真正的链接由
   `micromark-extension-gfm-autolink-literal` 在**解析期**完成，
   而那个 transform 带 `ignore: ['link']` 明确跳过。
   ⇒ **补丁打错了包。**

删除的代价为 **0**：`node_modules` 从未被打过补丁，删它不改变任何测试结果
（`gfm-autolink-literal.test.ts` 前后都是 3 failed / 8 passed），
而 `postinstall` 从 **exit 1 变成 exit 0**。
补丁文件是 git 跟踪的原始提交文件，可 `git checkout` 恢复。

**下方正文保持原样**（记录当时的分析与判断过程），但其中
「采用 patch-package 永久 patch `mdast-util-gfm-autolink-literal`」这条**结论已不成立**。

> **需求（macOS 13 / Safari 16 遇到 `(?<=...)` 会 `SyntaxError` 红屏）本身仍然成立**，
> 只是**实现位置错了**。要真正修，得改 `micromark-extension-*` 那条链，
> 或换别的修法（转译 / 换 markdown 栈 / 构建期替换）——
> **这是待定的功能域决策，不在 plan 065 账上。**

**accepted** — 2026-08-05（v1.0.25 阶段中途修 bug，6 周 plan 期内不重启 sub-phase）

## 背景

### 现象

2026-08-05 用户在 macOS 13.0.1 (Ventura) 上跑 `yarn dev:desktop`，CEO chat
渲染任何带 markdown 的 LLM 回复都炸：

```
[Error] SyntaxError: Invalid regular expression: invalid group specifier name
The above error occurred in the <Markdown> component.
```

整个 ClawDao App 陷入 GlobalErrorBoundary 红屏，CEO chat 完全不可用。

### 根因

`mdast-util-gfm-autolink-literal@2.0.1` 的 `transformGfmAutolinkLiterals()` 里
有一条 email autolink 的 regex：

```js
[/(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu, findEmail]
```

`(?<=^|\s|\p{P}|\p{S})` 是 **lookbehind**（zero-width assertion，2018
ES2018 引入）。**Safari 16.4 (2023-03) 之前不支持**。用户的 macOS 13.0.1 Ventura
系统自带的 Safari 是 16.0，**整条 regex 在模块加载时** `new RegExp(...)` 解析
失败，抛 `SyntaxError: Invalid regular expression: invalid group specifier name`。

`remark-gfm@4.0.1` → `mdast-util-gfm-autolink-literal@2.0.1` 是 `react-markdown`
链路上的硬依赖，CEO chat 的 `<ReactMarkdown remarkPlugins={[remarkGfm]}>` 一
渲染就炸。

`marked` 包里**也**有一处 `(?<=1)(?<!1)` lookbehind，但那条有 try-catch
feature detection 兜底（IIFE 在模块加载时跑，不支持就返回 false 走 fallback），
所以不触发这个 bug（⚠️ 2026-09-27 Addendum 修订：marked 另有命名捕获组
正则字面量，仍会触发，见文末）。`mdast-util-gfm-autolink-literal` 没人加
try-catch，直接抛到外层。

### 诊断证据

1. 用户 DevTools 跑 `try { new RegExp("(?<=a)b") } catch(e) { console.log(e.message) }`
   → 输出 `Invalid regular expression: invalid group specifier name` → **100%
   确认是 Safari lookbehind 兼容性问题**
2. 静态分析 `node_modules/.vite/deps/remark-gfm.js:5961` 直接定位
   `mdast-util-gfm-autolink-literal` 的 `(?<=...)` 为唯一可疑点
3. Node 22.21.1 (V8) + Safari 17 (WebKit) 都正常 parse 这条 regex → 跨引擎
   复现失败，确认是引擎版本问题
4. macOS `sw_vers` 输出 `ProductVersion: 13.0.1` → Safari 16.0-16.3 → lookbehind
   不支持

## 决策

**采用 patch-package 永久 patch `mdast-util-gfm-autolink-literal@2.0.1`，
不升级系统，不换 remark-gfm 版本。**

### 为什么不升级系统

- 用户的 macOS 13.0.1 物理机 **明确说升级不了**（用户原话「本机器升级不了
  系统了」）。可能是公司配发机器、IT 锁定、或者用户主观不想升级。
- 升级路径不在我们控制范围内。

### 为什么不 pin `remark-gfm@3.0.1`（方案 C）

- v3 没有 GFM autolink literal 特性（用户写 `foo@bar.com` 不会自动转链接），
  退步太明显
- 还要连带降级其他子模块（gfm-table、gfm-strikethrough 等）
- 治标不治本——`mdast-util-gfm-autolink-literal@2.x` 是 v4 链路独有，等
  升级 `remark-gfm` 时这个 patch 自然失效

### 为什么不直接 pin `mdast-util-gfm-autolink-literal` 到旧版本

- 该包 v1 和 v2 之间 API 改了，v1 不能直接放进 v4 链路
- 拆包降级会让 `yarn install` 锁文件打架

### 为什么是 patch-package 而不是手写 postinstall 脚本

- patch-package 是社区标准，unified diff 是 git 友好的可审计格式
- 不引入 patch-package 就得手写 diff 应用器 + parser，引入的 bug 风险比
  修的 bug 更大
- patch-package 8.0.1 只有 1 个 devDep（open/fs-extra/klaw/slash），都是
  Node.js 标准包，无 native 依赖

## 方案

### Patch 内容

`apps/desktop/patches/mdast-util-gfm-autolink-literal+2.0.1.patch`：

1. **regex 改造**：`(?<=^|\s|\p{P}|\p{S})` (lookbehind) → `(^|\s|\p{P}|\p{S})`
   (capture group)。Lead 字符从 zero-width 变成消耗 1 字符。
2. **`findEmail` 签名调整**：`(_, atext, label, match)` → `(_, lead, atext,
   label, match)`，把新 capture 的 `lead` 拿来替代原来的 `previous(match,
   true)` 检查。语义完全等价：
   - 原 `previous()` 检查 `charCodeAt(match.index - 1)` 必须满足
     `index === 0` 或 `unicodeWhitespace` 或 `unicodePunctuation` (即
     `\p{P}|\p{S}`)，且 email 模式不能是 `/` (path slash)
   - 新检查 `lead === '/'` 或 `(lead !== '' && !/[\s\p{P}\p{S}]/u.test(lead))`
   - `lead === ''` 等价 `^` (文本节点起点)
   - 字符类 `[\s\p{P}\p{S}]` 等价 `unicodeWhitespace ∪ unicodePunctuation`

### 为什么不只改 regex 不改 `findEmail`

- 只改 regex 保留 `previous(match, true)`：因为 regex 消耗了 1 个 lead
  字符，`match.index` 指向 lead 起点，`previous()` 的
  `charCodeAt(match.index - 1)` 会读到 lead 之前那个字符（多读 1 位），
  导致边界 case 漏判（如 `text "foo bar@baz.com"` 中 `r` 不再是 previous
  检查的目标）
- 所以必须**同时**把 lead 提出来 + 调整 `previous()` 等价检查

### Postinstall 钩子

`apps/desktop/package.json` 新增：

```json
"scripts": {
  "postinstall": "node scripts/postinstall-patches.mjs"
}
```

`apps/desktop/scripts/postinstall-patches.mjs`：

- `__dirname` 锁定脚本自身位置（即使从 junction 路径调用也工作）
- `realpathSync(__dirname)` 解析 Windows junction 回到真实路径
- 显式算 `repoDir = workspace/../..` 和 `patchDir = workspace/patches`
- `spawnSync(process.execPath, [patchPackageEntry, '--patch-dir', patchDir], { cwd: repoDir })`
  在 repoDir 跑 patch-package，绕开 CWD 解析
- patch-package 缺失时 warning + exit 0（不阻塞 `yarn install`）

历史（v1.0.25 早期）：

```json
"postinstall": "cd ../.. && node node_modules/patch-package --patch-dir apps/desktop/patches"
```

- 旧命令假设 yarn 1 用 `apps/desktop`（real path）作 postinstall CWD
- 但 Windows 上 yarn 1 用的是 junction path `node_modules\@clawdao\desktop`
- `..` 不跨 junction，`cd ../..` 落在 `node_modules\`，再 `node node_modules/patch-package`
  会找 `node_modules\node_modules\patch-package` 报 `MODULE_NOT_FOUND`
- macOS / Linux 的 POSIX symlink 没这问题（`..` 跨 symlink 仍到父），但为了
  三平台一致，统一切到 `realpathSync` 路径
- 详见 `apps/desktop/scripts/postinstall-patches.mjs` 顶部注释

### devDep 新增

`apps/desktop/package.json` devDeps 加 `patch-package: ^8.0.0`。
`apps/desktop/yarn.lock` 自动 lock。

## 验证

### 单元测试覆盖

新增 `packages/web/src/services/markdown/__tests__/gfm-autolink-literal.test.ts`
验证 patched 后的 `transformGfmAutolinkLiterals` 在 V8 (Node) + WebKit 16
两种引擎下都正确：

- 文本中 email 命中 → 生成 mailto link
- 文本中 email 在路径里（`/foo@bar.com`） → 不命中
- 文本中 email 在货币符号后（`€100@pay.eu`） → 命中（保留原版行为）
- 文本中 email 在中文里（`我 dev@mini.io 一下`） → 命中
- 文本中无 email → 不命中

### 行为不变性证明

在 Node 22.21.1 (V8) 上跑 patched + unpatched 各 7 个 sample（包括边界
case），所有匹配结果一致。具体见 commit message 内联 diff。

### 未来 macOS 升级后

当用户升到 macOS 14+ (Safari 17) 后：
- patch 仍然兼容（capture group 在所有引擎都支持）
- 可以在 README 提到"如已升级 macOS 14+ 可移除此 patch"，但**不强制**

## 风险

### 上游 `mdast-util-gfm-autolink-literal` 升级

- 未来如果升到 v2.1+ 或 v3，patch 文件会**应用失败**（hunk context 变了）
- 缓解：patch-package 应用失败时返回非 0 exit code，CI 会捕获
- 缓解：patch 文件的 hunk 上下文留 3 行 buffer，常规 patch 版本不会立刻失
  效
- 缓解：升级前手动 `git diff` 看一眼

### 已 ship 1419 测试不退化

- patch 是 lookbehind → capture group 的等价转换，纯前向兼容
- 没有任何 API 变更
- 跑 `yarn test` 应全绿

### 误判边界 case

- ⚠️ 2026-09-27 Addendum 修订：`marked` 包有 try-catch 兜底**不成立**，
  命名捕获组正则字面量仍需 patch（见文末）
- 其他 markdown 链路包（unified / remark-parse / mdast-util-*）已确认无
  lookbehind / 非 ASCII group name（该结论仅覆盖当时版本；marked@18.0.4
  已由 Addendum 修订）

## 引用

- Bug 报告时间：2026-08-05
- 修复 commit：（见 git log）
- Patch 文件：`apps/desktop/patches/mdast-util-gfm-autolink-literal+2.0.1.patch`
- 错误堆栈原始来源：用户截图（CEO chat 渲染 `Markdown` 组件抛
  `SyntaxError`）
- WebKit lookbehind 支持时间线：Safari 16.4 (2023-03) 首次加入
- 相关 issue：nuxt/nuxt#8027、meilisearch-js-plugins#1277、nuxt-modules/i18n#2848

## 2026-09-27 补充（Addendum）：marked 的命名捕获组同样会炸

### 为什么需要补充

上面的正文断言「`marked` 包有 try-catch 兜底，patches/ 不需要再打」，
以及「其他 markdown 链路包已确认无 lookbehind / 非 ASCII group name」。
2026-09-27 在 Mac Intel 旧机型上再次出现同一个
`SyntaxError: Invalid regular expression: invalid group specifier name`，
证明这两条断言不完整——`marked` 确实还有一处**模块顶层正则字面量**含
命名捕获组，try-catch 兜不住。

### 现象

旧版 WKWebView（Safari < 16.4，macOS < 13.3）上，`main-stage` lazy chunk
加载失败，React 掉进 `GlobalErrorBoundary`。堆栈出现：

```
Lazy@unknown:0:0
...
AppDockLayout (src/components/app-dock/AppDockLayout.tsx)
```

### 根因（两处）

1. **`marked@18.0.4` 的 `lib/marked.esm.js`**：模块顶层 `d(...)` 正则拼接链
   里有命名捕获组字面量：

   ```
   (?<a>`+)[^`]+\k<a>
   (?<b>`+)[^`]+\k<b>
   ```

   命名捕获组与 `\k<name>` 反向引用同样是 ES2018 语法，Safari 16.4 之前
   不支持。它们在**模块解析/求值阶段**直接抛 SyntaxError，不会进入任何
   try-catch。

2. **`packages/web/src/services/chat/artifactDerivation.ts`**：v1.0.30 产物内联
   派生逻辑引入了 `(?<![\d&])>>?` lookbehind 字面量（用于排除 `2>` / `&>`），
   与 ADR-024 最初的主线问题同源。

### 决策

- `marked@18.0.4` 沿用 patch-package：
  `apps/desktop/patches/marked+18.0.4.patch`，把命名组改为数字反向引用
  （link 分支第 1 组 `\1`，code 分支第 3 组 `\3`；`precode-` 分支的 `()`
  是第 2 组）。
- `artifactDerivation.ts` 去掉 lookbehind，改为先捕获 `>>?`、再手动检查
  匹配起点前一个字符是否为数字或 `&`，语义与 `(?<![\d&])` 等价。
- 新增 `packages/web/src/services/__tests__/legacy-regex-safety.test.ts`：
  用 TypeScript AST 扫描 `src/**` 与 patch 后的 `marked.esm.js`，只接受
  **正则字面量**，禁止 `(?<` / `\k<`；字符串里的 `new RegExp(...)`
  特性探测不受影响（remarkGfmSafe 的探测仍保留）。

### 验证

- `yarn typecheck` 通过；`yarn build` 成功。
- 扫描 `dist/assets`（63 个 JS）与 `node_modules/.vite/deps`（76 个 JS）：
  lookbehind / 命名捕获组正则字面量命中数为 **0**。
- `yarn vitest run` 覆盖 ChatBubble / RichEditor / markdown /
  artifactDerivation 等 17 个相关文件：**173 tests passed**。
- `node apps/desktop/scripts/postinstall-patches.mjs` 连续执行两次均成功，
  patch 幂等。

### 风险

- 未来升级 `marked` 时，`marked+18.0.4.patch` 会应用失败；这正是期望行为，
  CI/`yarn install` 应报错而不是静默退回带命名组的版本。升级后必须重新
  生成 patch，并让 `legacy-regex-safety.test.ts` 保持绿色。
- 新增的 AST 测试只覆盖本仓库源码和 `marked` ESM bundle；其他浏览器端依赖
  若引入同类字面量，仍需要在构建产物扫描时一并检查。
