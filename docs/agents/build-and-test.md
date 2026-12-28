# ClawDao 构建与测试命令（分册）

> ⭐ 从 `AGENTS.md` 拆出（2026-11-17）。**常驻层在 `AGENTS.md`；本册按需读。**
>
> ## 为什么拆
>
> `AGENTS.md` 曾膨胀到 **366KB / 232,801 字符**，而 Pi SDK 会把项目上下文文件
> **全文**注入 `system.sections.project_context`（`resource-loader.js` 的
> `loadContextFileFromDir()` 是 `readFileSync` 全文，**无任何长度上限**）
> ⇒ **每个新会话一开门就自带约 11 万 token 的固定前缀**
> ⇒ 真机实测（2026-11-17）：全新员工会话（仅 1 条 user 消息）首轮
> `usage.input = 114,893` tokens ⇒ 一次性占满 128k 窗口的 89.8%
> ⇒ 用户报「我这是开启的新会话，怎么出现上下文达到上限？」。
>
> ⭐ 压缩救不了：SDK 压缩排除 system 消息（`compaction.js:51`）、压缩条目把
> `systemMessage` 原样复制回去（`session-manager.js:895`）、ClawDao 护栏把前缀当
> `protectedPrefix` 永不裁剪（`sdk-context-budget.ts:383`）
> ⇒ 「新建会话 / 点压缩」只是重新灌一遍同样的前缀 ⇒ 必然重现。

> ## 何时读本册
>
> - **动手前先扫一眼**（尤其「改了 sidecar 没重建 ⇒ 测的是旧 dist」这类坑）
> - 要发版 / 要清缓存 / 排查「改了代码没生效」时
>
> ## 与既有机制的关系
>
> - `yarn preflight:*` 是「检测 stale dist + 重建 + sidecar 同步」的**唯一入口**
>   （v1.0.29+ 引入，为了消灭「改了 src 但 dist 没被打包进 release」）。

---

## Build/Lint/Test Commands

```bash
# Install dependencies
yarn install

# Development (Vite + Tauri dev server)
yarn dev                                   # 自动跑 preflight:dev 再起 Vite
yarn dev:desktop                           # 自动跑 preflight:dev 再起 Tauri dev

# Build — 所有 build:* 都自动先跑 preflight (检测 + 重建 stale workspace dist)
yarn build                                 # desktop build:ci
yarn build:desktop                         # build:shared + desktop tsc + vite
yarn build:mac                             # macOS 全架构 (arm64/x64/universal)
yarn build:mac:arm64                       # 单架构
yarn build:mac:x64
yarn build:mac:universal
yarn build:win                             # 同上 Windows
yarn build:win:x64
yarn build:win:arm64
yarn build:linux                           # Linux
yarn build:linux:vm                        # Linux VM (auto delegate)

# Release — 同样先跑 preflight
yarn release                               # 本地 build + 推 GitHub release
yarn release:verify                        # 校验 release 链路 (不真发布)
yarn upload-release                        # 上传 .dmg/.tar.gz + .sig 到 GitHub
yarn generate-manifest                     # 重建 Tauri updater manifest
yarn deprecate-release                     # 标记旧 release 为废弃

# Rust compilation (in apps/desktop/src-tauri/)
cargo build                                # Debug build
cargo build --release                      # Release build

# Type checking — 先 preflight + build:shared, 再各 workspace typecheck
yarn typecheck

# Linting / Testing — 先 preflight:dev, 再各 workspace
yarn lint
yarn test
yarn workspace @clawdao/desktop run test   # Desktop tests only

# ─── Build pipeline 自检 (新增 v1.0.29+ 防止 "改代码没打包") ───────
yarn preflight                             # 自动: 检测 stale + 重建 + sidecar 同步
yarn preflight:dev                         # dev 模式: 跳过 sidecar 强制同步 (setup-embedded-services 接手)
yarn preflight:check                       # 只检查, 不重建 (退出码报告状态)
yarn preflight:rebuild                     # 强制全量重建所有 workspace dist
yarn preflight --verbose                   # 显示每个 package 的 mtime 详情

# ─── Clean — 全量清理 ────────────────────────────────────────
yarn clean                                 # 清理所有 workspace 的 dist/ + desktop node_modules/.vite
yarn clean:all                             # 额外清 Tauri target/ + 嵌入服务 deps/bin + turbo cache + sidecar
yarn clean --dry                           # 只打印, 不删
yarn rebuild                               # yarn clean + build:shared + preflight:dev (回到干净可跑状态)

# Sidecar 同步 — im-gateway-generic dist → Tauri resources/sidecars/
# 自动由 preflight 处理, 不需要手动跑
# 历史教训: v1.0.29.1 前 desktop beforeBuildCommand 缺这一步 → 飞书/微信
# adapter 始终是 v1 dist, placeholder + markdown 渲染不生效
```

### Sidecar 依赖：不归 yarn 管（plan 191）

`packages/clawdao` **不是** yarn workspace 成员（根 `package.json` 的 `workspaces`
是显式列表，不含它）。原因：`packages/clawdao/node_modules` 是指向
`deps/node_modules/`（bun 按 `deps/bun.lock` 装的生产树）的符号链接，而 yarn v1
会把 workspace 的 `node_modules/` 当成自己管的目录、按根 store 的 hoist 结果做
「精确清单 + 删多余」⇒ 它顺着链接把生产树剪成残树（2026-12-13 事故：
`photon_rs_bg.wasm` 消失 ⇒ 安装包里所有图片被丢；见 plan 189 §5 / plan 191）。

```bash
yarn setup:sidecar   # = setup-embedded-services --deps-only --host-bun
                     #   装 deps/node_modules + 建 packages/clawdao/node_modules 链接
                     #   dev / CI 装 sidecar 依赖的**唯一入口**（新克隆、改过依赖后跑一次）
yarn install         # 根 install 只装其它 workspace，不再碰 sidecar 依赖
```

- `bun test` / `bun build` / 桌面 dev 都从 `packages/clawdao/node_modules` 解析
  ⇒ 跑的是 `deps/bun.lock` 的版本（此前 dev/CI 跑的是 yarn 的版本：pino 10 / zod 4.4.3，
  而产物是 pino 9 / zod 4.6.7 —— 测试绿、产物坏的那类漂移）。
- `--deps-only` **不裁** `.d.ts` / `*.map`（裁剪只服务于打包）；完整 setup / 发布构建
  才会裁。所以别拿「完整 setup 之后的树」去判断 sidecar 的 `tsc` 结果。
- `--host-bun` 要求 PATH 上的 bun 版本 == 清单钉的版本（1.4.2），不一致直接红；
  省略该 flag 会自己下载钉住的版本。整条 setup（要 bundle）不能用 `--host-bun`。

### Build pipeline 设计要点（v1.0.29+）

**核心目标**：消灭「改了 src 但 dist 没被打包进 release」这类问题。

| 关注点 | 旧行为 | 新行为 |
|--------|--------|--------|
| 谁检测 stale | 没人；Tauri 只 `cp -R` 当下 dist | `scripts/preflight-build.mjs` 比较 src vs dist mtime |
| 谁重建 | 没人；需要手动跑 | preflight 自动 `yarn workspace <name> build` |
| 谁同步 sidecar | `tauri.conf.json` 里 `cp -R ../packages/im-gateway-generic/dist/. ...` 一行命令 | preflight 强制每次都校验 mtime 再 rsync/cp |
| 自检时机 | dev/prod 都没；发版后才从用户 bug 知道 | preflight 跑在 `yarn build:*` / `yarn dev*` / `yarn release` 之前 |
| 跳过 broken package | 编译整个失败 | `main` 指向 `src/` 或没 tsconfig 的包自动跳过 (source-consumed) |

**何时手跑**：
- 修改了 `packages/im-gateway-generic/src/` → preflight 会自动重建 + 同步 sidecar；不需要手动 cp
- 修改了 `packages/clawdao/src/server/` → setup-embedded-services 内的 `setupServiceSource` mtime 检查会自动触发重建
- 改了 package.json / 加新依赖 → 跑 `yarn install && yarn preflight:rebuild`
- dev 模式看到 UI 没更新 → 先 `yarn preflight:check` 验证；stale 就 `yarn preflight:dev`
- 报 "Could not find module" → `yarn clean:all && yarn install && yarn rebuild`

**Bun 运行时缓存（2026-12-13 起）**：

`setup-embedded-services.cjs` 会把**校验通过**的 Bun 二进制留在仓库外：
`~/.cache/clawdao/bun/bun-v<版本>/<平台>-<架构>/bun[.exe]`。

- 为什么需要：仓库里的 `packages/clawdao/bin/bun` 只有一个格子，而 macOS 发版会
  arm64 → x64 → universal 连打三个架构，每换一次架构都覆盖那个格子 ⇒ 以前每次
  构建都重下 50~100MB。现在换架构直接从缓存拷贝，只有缓存缺失/损坏才联网。
- 清缓存：删掉该目录即可（只会退化成下次重新下载）。临时禁用：
  `CLAWDAO_BUN_CACHE_DIR=off`；换位置：`CLAWDAO_BUN_CACHE_DIR=/path`。
- `FORCE_SETUP=1` 会同时绕过仓库槽位和该缓存（真重新下载）。
- CI：把这个目录挂进 job cache，冷 checkout 也能命中。

