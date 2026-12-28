---
title: "ADR-021: 多平台开发与打包采用 VM 方案"
type: adr
status: accepted
date: 2026-07-21
parent: AGENTS.md (v1.0.24)
related: scripts/check-build-env.mjs, scripts/lib/vm-bootstrap.{sh,ps1}, docs/guides/multi-platform-vm-dev.md
---

# ADR-021: 多平台开发与打包采用 VM 方案

## 状态

**accepted** — 2026-07-21（v1.0.24 阶段切换时确立）

## 背景

ClawDao 桌面端是 Tauri 2（Rust + WebView）应用，Tauri **不支持跨平台交叉编译**——每个目标产物必须在原生 host 上 build：

| 目标 | 必须的 host |
|------|------------|
| `.dmg` / `.app` | macOS |
| `.msi` / `.exe` | Windows + MSVC + WebView2 |
| `.deb` / `.AppImage` | Linux + webkit2gtk |

历史上项目用 GitLab CI（`.gitlab-ci.yml`）做这件事——4 阶段流水线（prepare / validate / build / release）配 Windows / macOS / Linux native runner，build job 跑 `yarn build`（即 `apps/desktop/scripts/ci/build-desktop.mjs` 串联 install → build:shared → setup:embedded → release:inject-endpoint → tauri build）。

**触发本次决策的问题**：

1. GitLab CI 在团队内部署没跑通（`build:macos` job 被 `CLAWDAO_ENABLE_MACOS_BUILD: "false"` 整体关掉；Windows runner 也没稳定）
2. 团队里有同事在 Windows 上用 macOS 风格工具（比如把项目落在 `C:\Mac\Home\Documents\projects\windows\clawdao`），这条路径是 Projected File System（psf 命名空间 `\\?\UNC\psf\...`）的镜像
3. psf 文件系统**不支持 reparse point**——junction、symlink、hard link 都建不出来
4. → `yarn install` 在 workspace symlink 阶段报 `EISDIR: illegal operation on a directory, symlink 'apps/desktop' -> 'node_modules/@clawdao/desktop'`
5. 同一个 Windows 主机的 `mklink` / `mklink /J` / `New-Item HardLink` 也都失败（无关权限，因为是 FS 能力问题）
6. macOS 上原始开发路径不存在这个问题（mac 文件系统原生支持 symlink）

> Developer Mode 开不开都救不了——这是 FS 能力问题，不是 NTFS 权限问题。

## 决策

**v1.0.24 起，多平台开发与打包走「目标平台 VM」方案**：

1. **删除 GitLab CI 干扰项**：`.gitlab-ci.yml`、`infra/`、`scripts/ci/upload-gitlab-package-assets.mjs`、`scripts/ci/publish-gitlab-release.mjs` 全部 `git rm`（这些脚本只在 GitLab CI runner 里有意义）
2. **保留所有跨平台 build 入口脚本**：`build-desktop.mjs` / `build-win.mjs` / `build-mac.mjs` / `consolidate-bundles.mjs` / `prebuild-clean.mjs` / `setup-embedded-services.cjs` 等不变（这些是 host 平台无关的，VM 里直接 `yarn build` 就会调到它们）
3. **新增 `scripts/check-build-env.mjs`**：构建预检脚本，**仅 Windows 平台生效**（mac / Linux 直接 exit 0），探测当前路径所在 FS 是否支持 reparse point，不支持就 fail with 清晰 actionable error
4. **接入两个守门点**：
   - 根 `package.json` `preinstall` 钩子（任何 `yarn install` 之前必跑）
   - `build-win.mjs` 和 `build-desktop.mjs` 的 `main()` 开头（即使有人手动 `node build-win.mjs` 也会被守门）
5. **新增 VM 一键引导脚本**：
   - `scripts/lib/vm-bootstrap.sh`（Linux VM：apt + rustup + nvm + corepack）
   - `scripts/lib/vm-bootstrap.ps1`（Windows VM：VS Build Tools + Rust + Node + NSIS + WebView2 + Developer Mode）
6. **新增 `docs/guides/multi-platform-vm-dev.md`**：完整三平台 VM 搭建指南
7. **build 命令本身不变**：`yarn build` / `yarn build:mac:arm64` / `yarn build:win` / `yarn build:linux` 一字不变（与 `docs/guides/releases/2-build-and-release.md` 完全对齐）

## 不做什么

- **不改 macOS / Linux 打包逻辑**——核心约束是用户明确要求"不要破坏 mac、Linux 的打包逻辑和操作"
- **不改 `docs/guides/releases/2-build-and-release.md` 描述的命令**——`yarn build` / `yarn build:mac --notarization` / `yarn upload-release` 等保持原样；只是「CI」描述部分变得历史性（CI 文件已删）
- **不写跨平台交叉编译的 workaround**——Tauri 本身不支持，强行走只会更乱
- **不自动迁移用户现有的 psf 路径**——主动迁移可能破坏用户当前数据；只给方案（`robocopy` / VM / WSL2），让用户自己选

## 影响

### 正面

- 每个 build host 是真文件系统（VM 内的 NTFS / ext4 / APFS），`yarn install` 必能成功
- `check-build-env.mjs` 在两个入口守门，**早爆**：错误在 1 秒内给出，不让用户等到 `yarn install` 跑了几分钟才失败
- VM 隔离：开发环境污染、依赖冲突、toolchain 版本差异都收敛在 VM 内
- VM 可丢弃重建：测试新 toolchain 升级、新 Node 版本时直接 `mavis-trash` 旧 VM
- 命令层与 `releases/2-build-and-release.md` 完全对齐：CI 删了但 build 命令、env 变量、产物布局、MinIO 调试流程全部不变

### 负面 / 风险

- **多 VM 维护成本**：每个 dev 至少 2 个 VM（Win + Linux），打包量大的还要加 Mac VM（如果 host 不是 Mac）
- **磁盘占用**：每个 VM 60-100 GB，3 个 VM = 200+ GB
- **首次 setup 时间**：VS Build Tools + Rust + Node + WebView2 + NSIS 全装齐，Win VM 大约 30-45 分钟
- **CI 文件删除不可逆**：如果以后想恢复 GitLab CI，需要从 git history 里 `git checkout <commit>^ -- .gitlab-ci.yml` 等——这是用户明确接受的（"如果 ci 有干扰可以先删除"）

### 兼容性

| 行为 | Mac 主机 | Linux 主机 | Windows 主机（psf 路径） | Windows 主机（真 NTFS 路径） | Windows VM |
|------|---------|-----------|-----------------------|--------------------------|------------|
| `yarn install` | ✅ 正常 | ✅ 正常 | ❌ EISDIR（preinstall 拦截） | ✅ 正常 | ✅ 正常 |
| `yarn build:mac*` | ✅ 正常 | ❌ 不支持（不在 Mac 上） | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 |
| `yarn build:win` | ❌ 不支持 | ❌ 不支持 | ❌ preflight 拦截 | ✅ 正常 | ✅ 正常 |
| `yarn build:linux` | ❌ 不支持 | ✅ 正常 | ❌ preflight 拦截 | ❌ 不支持（无 webkit2gtk） | ✅ 正常（VM 内） |
| `yarn dev:desktop` | ✅ 正常 | ✅ 正常 | ❌ preinstall 拦截 | ✅ 正常 | ✅ 正常 |

## 关键文件

| 文件 | 角色 | 状态 |
|------|------|------|
| `scripts/check-build-env.mjs` | Win 路径预检，mac/linux 透传 | **新增** |
| `scripts/lib/vm-bootstrap.sh` | Linux VM 一键装依赖 | **新增** |
| `scripts/lib/vm-bootstrap.ps1` | Windows VM 一键装依赖（含 Developer Mode 开启） | **新增** |
| `docs/guides/multi-platform-vm-dev.md` | 三平台 VM 搭建完整指南 | **新增** |
| `package.json` `preinstall` | preinstall 钩子触发预检 | **新增** |
| `apps/desktop/scripts/ci/build-win.mjs` | main() 开头调预检 | **改动** |
| `apps/desktop/scripts/ci/build-desktop.mjs` | main() 开头调预检 | **改动** |
| `.gitlab-ci.yml` | GitLab CI 流水线 | **删除** |
| `infra/` | GitLab K8s 部署配置 | **删除** |
| `apps/desktop/scripts/ci/upload-gitlab-package-assets.mjs` | GitLab 包上传 | **删除** |
| `apps/desktop/scripts/ci/publish-gitlab-release.mjs` | GitLab Release API | **删除** |
| `docs/guides/releases/2-build-and-release.md` | 打包/发布指南（命令保持） | **不动**（CI 描述变历史） |
| `docs/guides/releases/1-auto-updater-local-debugging.md` | auto-updater 本地调试 | **不动** |
| `apps/desktop/scripts/ci/build-mac.mjs` | macOS 打包入口 | **不动** |
| `apps/desktop/scripts/ci/consolidate-bundles.mjs` | 产物汇总 | **不动** |
| `apps/desktop/scripts/ci/prebuild-clean.mjs` | 构建前清理 | **不动** |
| `apps/desktop/scripts/ci/setup-embedded-services.cjs` | 装 embedded 服务 | **不动** |
| `apps/desktop/scripts/ci/notarize-macos.sh` | macOS 公证 | **不动** |
| `apps/desktop/scripts/lib/inject-update-endpoint.mjs` | 注入 updater endpoint | **不动** |
| `AGENTS.md` | 加 §X 节，指向 VM 指南 | **改动** |

## 备选方案（考虑过但放弃）

### A. 改 yarn 1.x 用 copy 代替 symlink

yarn 1.x 的 workspace symlink 写死在 `node_modules/yarn/lib/cli/commands/install.js`，改起来要 fork 或 monkey-patch。yarn 升级就失效。**放弃**。

### B. 用 pnpm

pnpm 用 hard link + symlink（store 在 `~/.pnpm-store`）。在 psf FS 上 hard link 同样建不出来（psf 不支持）。**放弃**。

### C. 用 WSL2 在 Windows 主机上开发

WSL2 内是 Linux ext4 FS，没有 psf 问题。但 Tauri 需要 GUI 调试（dev 模式下打开 WebView 窗口），WSL2 的 GUI 通过 WSLg 转发到 Windows host——能用但延迟、显示偶有问题；出 Windows 打包仍然要在 Windows host 上跑（因为 Tauri 链接的是 Windows webview2 DLL）。**半放弃**——作为「C 选项」保留在 guide 里。

### D. 用 Docker / WSL2 跑 build

Tauri 编译需要**完整 host 平台**（链接 host 的 GUI framework），Docker 里跑不通。**放弃**。

### E. 修复 GitLab CI 跑通

用户原话：「目前没有跑通，只能在各自平台手动打包处理」。**主动放弃**——本次决策的范围就是「VM 优先」，CI 修复不在 scope。

### F. 跨平台交叉编译（zigbuild 等）

Tauri 2.1+ 支持 `cargo-zigbuild` 减少跨编译痛苦，但**仍然不能在没 host toolchain 的环境产出可运行的 bundle**。**放弃**——不是解决 fs 限制的方向。

## 验证

本次决策落地后必须验证（**v1.0.24 收尾**）：

- [x] `node scripts/check-build-env.mjs` 在 psf 路径 fail with exit 1
- [x] `node scripts/check-build-env.mjs` 在真 NTFS 路径 pass with exit 0
- [x] `node apps/desktop/scripts/ci/build-win.mjs` 在 psf 路径上因 preflight 拦截而 fail（不进入 tauri build）
- [x] `node --check` 校验 `build-win.mjs` / `build-desktop.mjs` 语法通过
- [ ] 在真 NTFS 路径（`C:\Users\devuser\Projects\clawdao`）上 `yarn install` + `yarn build:shared` + `setup:embedded` 退出码 0
- [ ] 在真 NTFS 路径上 `yarn build:win` 成功（受限于 host 是否装 MSVC + Rust；可后续补）
- [ ] `bash -n scripts/lib/vm-bootstrap.sh`（需要 Linux 环境）通过
- [ ] PowerShell 解析 `scripts/lib/vm-bootstrap.ps1` 通过（语法级）

## 后续

- 当团队补齐 GitLab runner / Woodpecker / Drone 等 CI 时，可把 `build:windows` / `build:linux` / `build:macos` job 在新 CI 上重写（参考 v1.0.22 之前的 `.gitlab-ci.yml` 结构，但**仍然保留 preflight check**——任何 CI runner 都有路径问题风险）
- `check-build-env.mjs` 未来可以扩展为「诊断」模式（`--json` 输出机器可读结果），方便 CI 系统聚合
- 如果 yarn 升级到 4.x（berry）配合 `nodeLinker: node-modules`，workspace symlink 不再是硬依赖——届时可以弱化 preflight 严格度
