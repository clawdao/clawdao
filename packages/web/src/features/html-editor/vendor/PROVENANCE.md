# vendored: slide-editor

本目录的 `slide-editor.bundle.js` 是**上游第三方产物**，由 `build-bundle.sh` 生成，
**不要手改**（手改会在下次重建时被覆盖，且无法与上游对账）。

## 上游

| 项 | 值 |
|---|---|
| 项目 | `slide-editor`（reveal.js 风格幻灯片的画布编辑器，MIT） |
| commit | `d84ac4b` |
| 许可 | MIT |
| 上游契约 | `docs/EDITOR_CONTRACT.md`（**生成即可编辑**的结构契约） |

## 为什么选它

- 它是**单文件可注入 bundle**（esbuild IIFE → `window.__openclawEditor`），
  零运行时依赖、不用 `localStorage` / `fetch` ⇒ 能跑在 ClawDao 的
  `sandbox` 预览 iframe（opaque origin）里；
- 无需额外起 Node 服务 / 登录 CLI / 平台限定，避免在 ClawDao 里再内嵌一套服务端。

## 重建

```bash
# 用 ClawDao 自带的 esbuild（无需在上游仓库里 npm install）；
# 先设置 SLIDE_EDITOR_SRC 指向 slide-editor 上游源码目录
cd "$SLIDE_EDITOR_SRC" && \
  /path/to/clawdao/node_modules/.bin/esbuild src/index.ts \
    --bundle --minify --outfile=/tmp/slide-editor.bundle.js --format=iife --global-name=SlideEditor
```

再把产物拷到本目录。**重建后必须**：

1. 确认 `window.__openclawEditor` / `exportClean` / `enable` 三个符号仍在；
2. 跑 `packages/web` 全量测试（守卫里钉住了「注入脚本必须被剔除」等契约）；
3. 用真实 deck 做一次浏览器验收（见 plan `fix-48`）。

## ⚠️ 上游的两个已知行为（我们在**宿主侧**规避，不改上游）

1. `exportClean()` 会**无条件**给多页 deck 追加一段 nav script
   （`window.showSlide = showSlide`）⇒ 用户自己的 deck 已有一套翻页脚本时，
   **一次按键会翻两页** ⇒ 由 `exportSanitizer.ts` 按特征串精确剔除。
2. `exportClean()` 只剔除**内联**脚本（按 `textContent` 匹配）⇒ 我们注入的
   `<script src="...">`（`textContent` 为空）会**漏进导出结果** ⇒ 注入时打上
   `data-clawdao-editor="1"` 标记，由 `exportSanitizer.ts` 剔除。
