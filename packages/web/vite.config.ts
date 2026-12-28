import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'node:fs';

// v1.0.32 (2026-09-27) — `marked@18.x` Safari 16.0-16.3 compat.
//
// `marked@18.0.4` (packages/web/package.json dep) uses ECMAScript named
// capturing groups `(?<a>…)` / `\k<a>` in
// `node_modules/marked/lib/marked.esm.js`, inside the link/code-span
// extension that gets assembled via `d().replace(...).getRegex()` at
// runtime. WKWebView in macOS 13.0–13.2 ships Safari 16.0–16.3 whose
// JavaScriptCore does NOT support named groups and throws
// `SyntaxError: invalid group specifier name` the first time any chunk
// that loaded `marked` is evaluated — observed 2026-09-27 in
// AppDockLayout → AppRightDock → CurrentAppTab → FileManager →
// PreviewPanel → RichEditor → `import { marked }` chain blowing up
// GlobalErrorBoundary on every dev:desktop launch.
//
// The fix lives in `packages/web/patches/marked+18.0.4.patch`
// (applied by `packages/web/scripts/postinstall-patches.mjs` on every
// `yarn install` via patch-package 8.0.0). It rewrites the two named
// groups `(?<a>` and `(?<b>` to plain `(…)` and their `\k<a>` /
// `\k<b>` backrefs to `\1` / `\3` (`precode-`'s `()` keeps slot 2 to
// avoid colliding with the link/code captures). Behaviour-preserving
// because `marked` uses the names only for internal backreferences —
// never for `match.groups.name` access from JS.
//
// An earlier `markedCompatPlugin()` (commits 40afd0dc / c7b350d1
// history) was removed because its `JS_REGEX_LITERAL` pattern ate
// non-regex `/` characters in adjacent string literals (e.g.
// `."g").replace("link",/` in `marked.esm.js`), so it actually
// FAILED to transform the two real regex literals with named groups.
// Patch-package is unambiguous; the plugin was a dead end.
// (intentional no-op — named-groups fix now lives in the patch file)

// Multi-mode build support (Sub-Plan F-3 U2):
//   pnpm build          — default Tauri build
//   pnpm build:web      — pure Web SPA (no Tauri, requires Pi Gateway sidecar)
//
// Set VITE_MODE=web to force web mode even in dev. This is useful for
// testing the web shim without a Tauri app.


export default defineConfig(({ mode }) => {
  const isWebMode = mode === 'web' || process.env.VITE_MODE === 'web';

  // ── gateway 端口：dev 与 prod **不同**，且**可由 .env 自定义** ────────
  //
  // ⭐ 2026-10-23（用户实测）：本机跑着生产版（sidecar 在 5291）时开
  //   `yarn dev:desktop` ⇒ **生产版被杀了** —— 根因是两侧共用同一个端口。
  // ⇒ 现在 dev 走 **5292**（原 toolbox 的平台 dev 端口，toolbox 已删）。
  //
  //   唯一数据源 = `packages/clawdao/manifest.json` 的 `ports` 块；
  //   **用户可覆盖层** = 仓库根的 `.env*`（`.env` / `.env.local` /
  //   `.env.[mode]` / `.env.[mode].local`），变量：
  //     · CLAWDAO_GATEWAY_PORT        —— 强制覆盖（两个形态都生效）
  //     · CLAWDAO_GATEWAY_PROD_PORT   —— 生产端口
  //     · CLAWDAO_GATEWAY_DEV_PORT    —— 开发端口
  //
  // ⚠️ 这里用 **`loadEnv`** 而不是手写解析 —— 它就是 Vite 的标准规则
  //   （文件集合 + 优先级：`.env` < `.env.local` < `.env.[mode]` <
  //   `.env.[mode].local`，且 **process.env 覆盖文件**）。
  //   ⇒ Rust 侧 `gateway_port.rs` 刻意实现了**同一套**规则 ⇒ 两边算出同一个值。
  const repoRoot = path.resolve(__dirname, '../..');
  const env = loadEnv(mode, repoRoot, '');

  // ⚠️ 这里用 `fs` 读 manifest 而不是 `import` —— manifest.json 有 13 KB /
  //   72 条路由，直接 import 会把那坨 API 目录打进前端包；而且
  //   `tsconfig.node.json` 是 composite 工程，跨包 import 会撞 rootDir 限制。
  const manifest = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/clawdao/manifest.json'), 'utf-8'),
  ) as { ports: { default: number; dev?: number } };

  const parsePort = (raw: string | undefined): number | null => {
    if (!raw) return null;
    const n = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null;
  };
  const isDevBuild = mode === 'development';
  // 优先级：强制覆盖 > 形态专属（.env） > manifest 默认
  const gatewayPort =
    parsePort(env.CLAWDAO_GATEWAY_PORT) ??
    parsePort(
      isDevBuild ? env.CLAWDAO_GATEWAY_DEV_PORT : env.CLAWDAO_GATEWAY_PROD_PORT,
    ) ??
    (isDevBuild ? (manifest.ports.dev ?? manifest.ports.default) : manifest.ports.default);

  return {
    plugins: [react()],
    // ponytail: Vite 默认从 vite.config.ts 同级目录读 .env。
    // 改成 monorepo 根目录，让 desktop 应用读到全局 .env / .env.production
    // （与 CI/S3/Apple 等其他 env 集中在仓库根一致）。
    envDir: path.resolve(__dirname, '../..'),
    // Use relative base for both Tauri (tauri://) and Web (http://) protocols
    base: './',
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@clawdao/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
        '@clawdao/shared-utils': path.resolve(__dirname, '../../packages/shared-utils/src/index.ts'),
        // ⭐ plan 076 W6：核心包（@clawdao/clawdao）是**唯一发布出去的包**
        //   ⇒ 前端与它共享的**运行时数据**（dev 种子清单）也住在它里面。
        '@clawdao/clawdao': path.resolve(__dirname, '../../packages/clawdao/src'),
      },
    },
    // PGlite uses WASM with preloaded data; Vite's esbuild pre-bundling
    // corrupts the embedded WASM binary. Exclude from optimization to
    // let the browser load PGlite modules directly.
    optimizeDeps: {
      exclude: ['@electric-sql/pglite', '@electric-sql/pglite/vector'],
    },
    build: {
      chunkSizeWarningLimit: 600,
      // ponytail: 关 cssCodeSplit —— 所有 css 合并成一个 chunk，由 index.html
      // 一次性 link。Vite 6 默认 cssCodeSplit=true 时，lazy chunk 内部的 css
      // 会被切成独立 chunk，且必须由该 lazy chunk 的 __vite__mapDeps 引用才能
      // 运行时 inject；但 vite 在某些组合下（RichEditor → FileManager lazy
      // → PreviewPanel eager 链）漏写 css 引用，导致生产环境 css 缺失
      // （v1.0.28 实测：index-DM1WXt6u.css 没出现在 index.html 也没注入，
      // 工具栏样式崩）。合并后无此风险，仅损失首屏 css 体积优化。
      cssCodeSplit: false,
      // In web mode, also split out the gateway service so it can be
      // loaded conditionally (or replaced with a real HTTP client).
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-redux', '@reduxjs/toolkit'],
            'vendor-markdown': ['react-markdown', 'remark-gfm'],
          },
        },
      },
    },
    define: {
      // Expose build mode to the app so it can show/hide Tauri-specific UI
      __APP_WEB_MODE__: JSON.stringify(isWebMode),
      // ⭐ gateway 端口（**构建期**注入 ⇒ 前端拿到的就是真实端口，
      //   不用等 `gateway_status` 回填才纠正）。
      //   值来自 `.env*` 覆盖层 → manifest 默认（见上面的 `gatewayPort`）。
      __CLAWDAO_GATEWAY_PORT__: JSON.stringify(gatewayPort),
    },
    clearScreen: false,
    server: {
      host: '0.0.0.0',
      port: 6001,
      strictPort: true,
      // ⭐ plan 076 W1（单源化）：dev 态也**同源**。
      //
      //   前端现在用**相对路径**调 API（`getGatewayUrl()` 在 http(s) 页面下一律返回
      //   空串 ⇒ `/api/xxx`）。dev 时页面在 6001、gateway 在 5292 ⇒ 没有代理的话
      //   相对路径会打到 Vite 自己 ⇒ 404。
      //
      //   ⇒ 这里加一条反向代理：**同源** ⇒ 不需要 CORS ⇒ 与浏览器形态完全同构。
      //
      //   ⚠️ 代理目标**必须跟着 dev/prod 端口走**（见上面的 `gatewayPort`）——
      //   写死 5291 会让 dev 前端去打生产实例 ⇒ 又变成「dev 与生产串台」。
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${gatewayPort}`,
          changeOrigin: false,
          // SSE（`/api/sse/:topic`）不能被代理缓冲掉
          configure: (proxy) => {
            proxy.on('proxyRes', (proxyRes) => {
              if (proxyRes.headers['content-type']?.includes('text/event-stream')) {
                proxyRes.headers['x-accel-buffering'] = 'no';
              }
            });
          },
        },
      },
      watch: {
        // ⭐ plan 076 S1.3：前端搬到 packages/web/ 后，Tauri 壳的 Rust 树
        //   在 `apps/desktop/src-tauri/`，**不再是同级目录** ⇒ 原来的
        //   `**/src-tauri/**` 匹配不到了，会让 cargo 目录的改动触发前端重建。
        ignored: ['**/apps/desktop/src-tauri/**', '**/src-tauri/**'],
      },
    },
  };
});