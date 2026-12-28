# ClawDao 多平台开发与打包：VM 方案

> **状态**：v1.0.24+ 引入。取代 GitLab CI 不可用期间的临时方案。
> **配套决策**：[ADR-021](../adr/021-multi-platform-vm-dev.md)
> **预检脚本**：`scripts/check-build-env.mjs`

## 0. 为什么是 VM？

ClawDao 桌面端是 Tauri 2（Rust + WebView）应用，**Tauri 不能跨平台交叉编译**——每个目标平台都必须在原生主机上 build：

| 目标 | 必须的 host |
|------|------------|
| `.dmg` / `.app` (macOS) | macOS |
| `.msi` / `.exe` (Windows) | Windows + MSVC + WebView2 |
| `.deb` / `.AppImage` (Linux) | Linux + webkit2gtk |

**为什么不能把项目放在主机的「Mac 风格路径」里（如 `C:\Mac\Home\...`）？**

这些路径大多是工具自动创建的 **Projected File System**（psf 命名空间 `\\?\UNC\psf\...`）镜像或 reparse point。它们**不支持创建 junction / symlink / hard link**：

- yarn 1.x workspace 用 symlink 链接 `node_modules/@clawdao/desktop → apps/desktop`
- symlink 创建失败 → `EISDIR: illegal operation on a directory`
- → `yarn install` 整个阶段就崩

**VM 方案的核心**：每个目标平台跑在自己的真文件系统 VM 里，**完全控制路径和文件系统能力**。

---

## 1. 工具选型

| 场景 | 工具 | 备注 |
|------|------|------|
| Apple Silicon Mac 跑 Win/Linux VM | **UTM** | 免费、Apple Silicon 原生 |
| Intel Mac 跑 Win/Linux VM | **VMware Fusion** | 商业、稳 |
| 任何主机 跑 Win/Linux VM | **VirtualBox** | 免费、够用 |
| Mac 跑 Windows（UX 优先） | **Parallels** | 商业、最丝滑 |
| WSL2（仅 Win 主机） | `wsl --install` | Linux FS 走原生，但 GUI 调试 Tauri 麻烦 |

**重要**：VM 内部的项目目录必须落在**VM 自己的虚拟磁盘上**（如 `C:\dev\clawdao` 或 `~/projects/clawdao`），**不要用主机的「共享文件夹」特性**——共享文件夹落回主机 FS，reparse point 限制还会再现。

---

## 2. 三个平台 VM 搭建

### 2.1 macOS（dev 主力机）

如果你的本机就是 Mac，**直接在原生 macOS 上开发**——不需要 VM。

```bash
# 1. 安装 Xcode Command Line Tools（含 git、clang、make）
xcode-select --install

# 2. 安装 Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# 3. 安装 Node 22（推荐用 nvm）
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
nvm install 22
nvm use 22

# 4. 装 yarn（corepack 自带）
corepack enable

# 5. clone 项目
mkdir -p ~/projects && cd ~/projects
git clone git@github.com:clawdao/clawdao.git
cd clawdao

# 6. 装依赖 + 跑 dev
yarn install
yarn dev:desktop

# 7. 打 Mac 包
yarn build:mac:arm64      # Apple Silicon
yarn build:mac --notarization   # 公证（需 .env.production.local 配 Apple 凭据）
```

### 2.2 Windows（dev 或打包机）

#### 选项 A：在真 Windows 主机上 dev（推荐——主机如果是 Windows）

把项目放在**真 NTFS 路径**（如 `C:\dev\clawdao`），**不要**放在：

- ❌ `C:\Mac\Home\...`（psf 投影 FS）
- ❌ `%USERPROFILE%\OneDrive\...`（OneDrive 按需同步）
- ❌ 任何共享文件夹 / 容器映射目录
- ❌ `%USERPROFILE%\Desktop`（如果你开了 OneDrive 同步桌面）

**一键引导**（管理员 PowerShell）：

```powershell
# 1. 在真 NTFS 路径下 clone
mkdir C:\dev
cd C:\dev
git clone git@github.com:clawdao/clawdao.git
cd clawdao

# 2. 跑引导脚本（装 VS Build Tools + Rust + Node + NSIS + Developer Mode）
powershell -ExecutionPolicy Bypass -File scripts\lib\vm-bootstrap.ps1

# 3. 装依赖 + build
yarn install
yarn build:win

# 4.（可选）打 unsigned + 自动更新包
yarn build:win
# 产物: apps\desktop\src-tauri\target\release\bundle\{msi,nsis}\...
```

#### 选项 B：在 Windows VM 内 dev

在 macOS 或 Linux 主机上用 UTM/VMware/Parallels 跑一个 Windows 11 VM。VM 创建流程：

1. 下载 Windows 11 ISO（微软官方或 VLSC）
2. VM 配置：4+ CPU、8+ GB RAM、60+ GB 磁盘、启用虚拟化
3. 安装完后，按「选项 A」的 1-4 步骤操作

---

### 2.2.1 Windows 架构：一份安装包同时兼容 x64 与 ARM64

> **一句话**：`yarn build:win:universal` 产出的 NSIS 安装包，在 x64 和 ARM64
> Windows 上都能装、能跑，ARM64 机器上走**原生**二进制。**只需要一台 x64
> Windows 构建机。**

#### 为什么需要这个（一次真实事故）

v1.0.32 之前，Windows 走的是 `build-desktop.mjs` 的 win32 分支，它跑
`tauri build` **不带 `--target`** —— 于是**宿主 CPU 静默决定了产物架构**。

在 Apple Silicon Mac mini 的 ARM64 Windows VM（UTM/Parallels）里执行
`yarn build` 或 `yarn release`，产出的是 **ARM64 安装包**。它装得上
（NSIS 的 `setup.exe` 是 32 位 x86 stub，两边都装得进去），但拷到 Intel
机器上双击 `clawdao.exe` 时弹的是系统级对话框：

> 此应用无法在你的电脑上运行
> 若要找到适用于你的电脑的版本，请咨询软件发布者。

对终端用户零信息量，而且**构建过程没有任何警告**。

#### 三道防线（任何一条都能单独挡住事故，v1.0.32 起全部就位）

| # | 位置 | 作用 |
|---|------|------|
| 1 | `build-desktop.mjs` `resolveWindowsTargetTriple()` | ARM64 宿主上跑 `yarn build` **直接失败**，并列出四条出路。宁可构建失败，不要静默产出错架构的包 |
| 2 | `build-win.mjs` / `build-desktop.mjs` 导出 `CLAWDAO_BUN_TARGET_TRIPLE` | 内嵌 bun 按 **build target** 而非 `os.arch()` 下载。没有它会出现"主程序是 x64、内嵌 bun 是 ARM64"的包 —— 能启动，第一次跑 agent 任务才崩 |
| 3 | `build-win.mjs` `verifyBuiltExeArch()` | 打包后读 `clawdao.exe` 的 PE machine 字段断言（x64=`0x8664` / ARM64=`0xAA64`），不符即失败 |

第 3 条的对偶实现在 mac 侧早就有了（`build-mac.mjs` 的 `verifyBundledBunArch()`，
读 Mach-O header），Windows 侧此前完全缺失。

#### Windows 没有 universal2，单包双架构怎么做

macOS 有 `universal2`（`lipo` 把两个 Mach-O slice 塞进一个文件，运行时按
CPU 选）。**Windows 生态没有对应机制** —— 一个 PE 只有一个 `Machine` 字段。
行业通行做法是：安装包里带两份二进制，**安装期由安装器按 CPU 选**。

本仓库的实现（`scripts/ci/build-win-universal.mjs`）：

```
Phase 1  编译 aarch64-pc-windows-msvc（--no-bundle，只要 clawdao.exe）
Phase 2  把 clawdao.exe + bun.exe 复制成
         resources/embedded/arch/{clawdao,bun}-arm64.exe
         → 对两者做 PE 断言
Phase 3  编译 x86_64-pc-windows-msvc（Tauri 唯一会产出 NSIS 的 target），
         用 `tauri build --config` 把 embedded/arch 作为普通资源一起打进去
Phase 4  installer.nsh 的 customInstall 宏读 $PROCESSOR_ARCHITECTURE，
         ARM64 机器上把 arch/ 里的两份 Rename 到正式位置
```

Rust 侧**一行都不用改** —— `embedded.rs` 按路径解析
`embedded/agent-server/bin/bun.exe`，把底下的文件换掉对它完全透明。

**体积代价**（这是方案可行的关键）。实测 `release/1.0.31/mac-x64/ClawDao.app`
共 439MB，其中只有 **86MB 与架构有关**：

| 部分 | 体积 | 架构相关 |
|---|---|---|
| Tauri 主程序 `clawdao` | 17MB | ✅ 每 arch 一份 |
| `agent-server/bin/bun` | 69MB | ✅ 每 arch 一份 |
| `node_modules` + `deps` | 325MB | ❌ 完全通用 |

而且 325MB 里唯一带原生模块的依赖 `@earendil-works/pi-tui`，在**单个 npm
包内**就同时提供了 `win32-x64` 和 `win32-arm64` 两份 prebuild，不需要额外
处理。净增 ~86MB 原始体积，NSIS lzma 压缩后约 **+30~40MB**。

#### 构建 host 要求：只需要一台 x64 Windows 机器

MSVC 提供 **ARM64 build tools** 组件，它在 x64 Windows 上以模拟方式运行并
原生链接 `aarch64-pc-windows-msvc` 产物 —— 这是"装个工具链"，不是"找个
交叉编译器"。所以 `x64 host → ARM64 target` 是官方支持的路径。

前置条件（VS Installer → Individual components）：

- ✅ `MSVC v143 x64/x86 build tools`（`Microsoft.VisualStudio.Component.VC.Tools.x86.x64`）
- ✅ `MSVC v143 ARM64 build tools`（`Microsoft.VisualStudio.Component.VC.Tools.ARM64`）

反向（ARM64 host 编 x64）没有原生 MSVC 路径，需要 cargo-zigbuild。

另外，**Bun 必须有 Windows ARM64 版本**。已验证 `bun-windows-aarch64.zip`
在 bun v1.4.x 官方镜像上存在（HTTP 200）。若上游撤下该 artifact，Phase 2
的 PE 断言会直接失败，而不是让一个装着 x64 bun 的 ARM64 包流到用户手上。

#### 用法

```powershell
# 完整双架构（Phase 1 → 2 → 3）
yarn build:win:universal

# 外层换 ARM64（只想服务 ARM64 用户时）
node apps/desktop/scripts/ci/build-win-universal.mjs --primary arm64

# 复用已有的 embedded/arch 暂存，只重跑 Phase 3
node apps/desktop/scripts/ci/build-win-universal.mjs --skip-arm64
```

单架构路径依然可用，且**不受影响**：

```powershell
yarn build:win:x64       # x64 单包（ARM64 机器靠系统 x64 模拟跑）
yarn build:win:arm64     # ARM64 单包
```

#### 验证产物架构

在**打包机**上跑（不需要装到目标机器）：

```powershell
function Get-PeArch($p) {
  $b = [IO.File]::ReadAllBytes($p); $off = [BitConverter]::ToUInt32($b, 0x3C)
  switch ([BitConverter]::ToUInt16($b, $off + 4)) {
    0x8664 { 'x64' } 0xAA64 { 'ARM64' } 0xA641 { 'ARM64EC' } 0x14C { 'x86' }
    default { 'unknown' }
  }
}
Get-PeArch apps\desktop\src-tauri\resources\embedded\arch\clawdao-arm64.exe   # → ARM64
Get-PeArch apps\desktop\src-tauri\resources\embedded\arch\bun-arm64.exe        # → ARM64
Get-PeArch target\x86_64-pc-windows-msvc\release\clawdao.exe                   # → x64
```

`ARM64EC`（`0xA641`）**不算 ARM64** —— 它是"ARM64 主程序调用 x64 依赖"的
混合产物，`pe-arch.mjs` 刻意把它和纯 ARM64 区分开，避免对"其实还带着
x64 段"的产物放行。

#### 安装路径一致性由测试守住

`build-win-universal.mjs` 里的 `INSTALLED` 常量与 `installer.nsh` 里的
`Rename` 路径分属两个世界（一个是 .mjs，一个是 Tauri 编译期 include 的
.nsh），**没有任何编译期检查能保证它们一致**。一旦漂移，NSIS 的 `Rename`
在源文件不存在时不报错（我们用 `IfFileExists` 做了防御），于是 ARM64 机器
会安安静静拿到 x64 二进制，日志里一行错误都没有。

`scripts/__tests__/universal-arch-paths.test.mjs` 逐字比对这两处路径，路径
漂移在 CI 阶段就被挡住。**改任何一边都必须改另一边。**


### 2.3 Linux（仅打包机，不开发）

Linux 主要是**出 `.deb` / `.AppImage` / `.rpm`**，dev 一般在 Mac。

**推荐 VM 配置**：Ubuntu 22.04 或 24.04（其他 Debian 系亦可，但 webkit2gtk 版本要 ≥4.0）

```bash
# 1. clone
mkdir -p /workspace && cd /workspace
git clone git@github.com:clawdao/clawdao.git
cd clawdao

# 2. 跑引导脚本
bash scripts/lib/vm-bootstrap.sh

# 3. build
yarn install
yarn build:linux
# 产物: apps/desktop/src-tauri/target/release/bundle/{deb,rpm,appimage}/...
```

---

## 3. 项目在 VM 内的「正确路径」

| OS | 推荐路径 | 避开 |
|----|---------|------|
| macOS | `~/projects/clawdao` | iCloud Drive 同步目录 |
| Windows VM | `C:\dev\clawdao` 或 `D:\projects\clawdao` | OneDrive、共享文件夹、Desktop 同步 |
| Linux VM | `/workspace/clawdao` | 主机共享目录、NFS |

`scripts/check-build-env.mjs` 会在每次 `yarn install`（preinstall hook）和 `yarn build:win` 之前自动校验当前路径。**只要路径不对，立刻 fail 并给出可操作建议**。

手动运行校验：

```bash
node scripts/check-build-env.mjs           # 当前目录
node scripts/check-build-env.mjs --path /tmp  # 指定路径
```

预期输出（正常）：

```
[check-build-env] platform=win32
[check-build-env] 项目路径: C:\dev\clawdao
[check-build-env] 真实路径: C:\dev\clawdao
[check-build-env] ✓ junction 测试通过
[check-build-env] ✓ symlink 测试通过
[check-build-env] ✓ 环境校验通过
```

预期输出（异常，psf 路径）：

```
[check-build-env] ✗ 环境不支持构建
  路径:   \\psf\Home\Documents\projects\windows\clawdao
  原因:   路径穿越了「Projected File System (psf 命名空间，\psf\ 形式)」投影/虚拟文件系统
  推荐方案（任选其一）:
    [A] 在 Windows VM 内 clone 项目（推荐）:
        git clone <repo> C:\dev\clawdao
        cd C:\dev\clawdao
        yarn install
    [B] 主机上把项目迁到真 NTFS 路径:
        robocopy "..." "C:\Users\<你>\Projects\clawdao" /E
    [C] 在 WSL2 内开发（Linux FS 走原生）:
        wsl --install
        wsl
```

---

## 4. 自动更新（auto-updater）本地调试

VM 搭好后，本地 MinIO 调试流程与主机一致（见 [`1-auto-updater-local-debugging.md`](releases/1-auto-updater-local-debugging.md)）。

**VM 内**特别注意：

1. **MinIO 也跑在 VM 内**（不要用主机上的 MinIO，否则要从 VM 里访问 host 网络，麻烦）
2. **Tauri updater 拒绝 http endpoint**——本地 MinIO 用 mkcert 签证书，或 stunnel 包一层 https（详见 1-auto-updater-local-debugging.md §9）
3. **每个 OS 的 VM 单独跑一份 MinIO**（或共用一个，但 endpoint 要能跨 VM 访问）

---

## 5. 常见错误速查

| 症状 | 原因 | 解法 |
|------|------|------|
| `EISDIR: illegal operation on a directory, symlink ... -> ...` | 项目在 psf / OneDrive / 共享文件夹 | 迁到真 NTFS 路径，或换 VM |
| `symlink not supported` 警告 | Developer Mode 没开 | 设置 → 隐私和安全 → 开发者选项 → 开发人员模式 |
| `error MSB8003: Could not find WindowsSDKDir` | VS Build Tools 缺 Windows SDK | 重跑 `vm-bootstrap.ps1`，或装 VS Installer 加 Windows 11 SDK |
| `error: linker 'cc' not found` (Linux) | 缺 `build-essential` | `apt install build-essential` |
| `Package webkit2gtk-4.1 was not found` (Ubuntu 22.04 之前) | 系统太老 | 升 Ubuntu 22.04+ 或装 webkit2gtk-4.0 |
| `EACCES: permission denied` on `tauri build` | macOS 公证相关 .p12 不可读 | `chmod 600 .env.production.local` |
| `aws-lc-sys` LNK1181 / `ring` fatal: `assert.h` not found / `tract-linalg` D9024 .S ignored(Windows ARM64) | cc-rs 在 `aarch64-pc-windows-msvc` 上调不动 .S 汇编器 + 新 shell 默认没灌 MSVC INCLUDE/LIB | 详细三层修法(已合入 2026-09-23):rustls 切 ring 绕开 aws-lc-sys、`vendor/tract-linalg-0.21.10` patch 跳过 aarch64+msvc 的 .S 编译、PowerShell profile 自动 source `vcvarsall.bat arm64`。详见 [`releases/2-build-and-release.md` §12.12](releases/2-build-and-release.md#1212-cargo-build-卡在-aws-lc-sys--ring--tract-linalg-的-s-编译windows-arm64-2026-09-23) |

---

## 6. 验证清单（首次 VM 跑通后勾一遍）

- [ ] `node scripts/check-build-env.mjs` 输出 ✓
- [ ] `yarn install` 退出码 0
- [ ] `yarn build:shared` 退出码 0
- [ ] `yarn workspace @clawdao/desktop run setup:embedded` 退出码 0
- [ ] `yarn build:mac:arm64` / `yarn build:win` / `yarn build:linux` 退出码 0
- [ ] 产物落在 `apps/desktop/src-tauri/target/release/bundle/<platform>/` 或 `target/<triple>/release/bundle/<platform>/`
- [ ] MinIO 本地端到端：上传 → manifest → app 内「检查更新」

---

## 7. 与 docs/guides/2-build-and-release.md 的关系

`2-build-and-release.md` 描述的**所有 build 命令保持不变**：

- `yarn build` / `yarn build:mac` / `yarn build:win` / `yarn build:linux`
- `yarn build:mac --notarization`
- `yarn upload-release` / `yarn generate-manifest` / `yarn sync-version`

**只在哪个 host 跑上**有区别：本指南告诉你在哪个 VM 跑，原指南告诉你在原生 host 怎么跑。命令本身一字不变。

---

## 8. 配套资源

- 决策记录：[ADR-021](../adr/021-multi-platform-vm-dev.md)
- 预检脚本：[`scripts/check-build-env.mjs`](../../scripts/check-build-env.mjs)
- Windows 引导：[`scripts/lib/vm-bootstrap.ps1`](../../scripts/lib/vm-bootstrap.ps1)
- Linux 引导：[`scripts/lib/vm-bootstrap.sh`](../../scripts/lib/vm-bootstrap.sh)
- 打包命令：[`docs/guides/2-build-and-release.md`](releases/2-build-and-release.md)
- 自动更新调试：[`docs/guides/1-auto-updater-local-debugging.md`](releases/1-auto-updater-local-debugging.md)
- Tauri 跨平台要求：https://v2.tauri.org/distribute/
