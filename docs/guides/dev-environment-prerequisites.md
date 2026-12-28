# 开发 / 打包环境与工具链前置条件

> **一句话自检**：`node scripts/check-toolchain.mjs`
> 缺什么、装什么，一条命令列全。已接进 `yarn preflight`，所有 `yarn build:*` 都会先跑它。

---

## 0. 为什么有这份文档

仓库原有三处环境检查，各自只覆盖一小块，合起来仍有大洞：

| 检查 | 触发时机 | 实际覆盖 | 漏了什么 |
|---|---|---|---|
| `scripts/check-build-env.mjs` | `yarn install`（preinstall 钩子） | 仅 Windows **文件系统**是否支持 reparse point | 外部工具一个都不查 |
| `scripts/preflight-build.mjs` | 每个 `yarn build:*` | stale 包 / sidecar 同步 / agent-server bundle | 同上，不查工具 |
| `build-desktop.mjs` 的 `requiredCommands` | `build-desktop.mjs` 入口 | `cargo`（Linux 再加 `pkg-config`） | 无 minisign / MSVC / rustup target；且 `yarn build:win:x64` 走 `build-win.mjs`，**根本不经过它** |

结果就是：minisign、MSVC Build Tools、rustup target 这类"装完平时用不到、缺了构建当场炸"的依赖，只能等跑到 `beforeBuildCommand` 的最后一步才发现，通常已经过去几十分钟。

**真实案例**（2026-10-03）：`yarn build:win:x64` 先挂在 `setup-embedded-services`（bun 落成无 `.exe` 的文件），修好后紧接着挂在 `verify-updater-key`（缺 minisign）。两次都是"跑到最后一秒才发现缺东西"。

---

## 1. 工具总表

`必需`列的取值：

- **必须** — 任何构建路径都要，缺了必定失败
- **本平台** — 只在该平台构建时需要
- **条件** — 由环境变量 / 构建目标触发，默认只警告

| 工具 | 必需 | 版本要求 | 用途 | 缺失后果 |
|---|---|---|---|---|
| **Node.js** | 必须 | `engines`: `>=22 <=24` | 所有脚本 / vite / tauri CLI | yarn 直接拒绝，装依赖就挂 |
| **Yarn 1.x** | 必须 | `packageManager`: `yarn@1.22.22` | workspace 依赖 + 全部 script | 装不了 workspace 依赖 |
| **Rust 工具链** | 必须 | `rustc >= 1.85` | Tauri 编译整个桌面端 | edition2024 依赖（`moxcms 0.8.1`、`image 0.25+`）编译不过 |
| **rustup target** | 本平台 | 见 §2 | cargo 编译到目标架构 | `error[E0463]: can't find crate for std` |
| **Visual Studio 2022 Build Tools** | 本平台（Win） | — | MSVC 链接：`cl.exe` / `link.exe` / `rc.exe` | 链接失败 |
| **minisign** | 条件 | 0.11+ | 校验 `UPDATER_KEY_B64` 与仓库公钥是否同一把钥匙 | **仅签名构建**：挂在 `verify-updater-key` |
| **cargo-zigbuild + zig** | 条件 | — | macOS 跨架构 / universal2；Windows 反向交叉 | 仅 universal / cross 构建 |
| **pkg-config + webkit2gtk** | 本平台（Linux） | — | 解析 `-I` / `-l` 路径 | Linux 编译失败 |
| **Xcode CLT** | 本平台（macOS） | — | 编译 + `codesign` / `notarytool` / `spctl` | 公证流程走不通 |
| **Python** | 条件 | 3.x | 只影响"用户项目是 Python 项目" | 见 §5，**不影响构建** |

### 不需要你手动装的

| 东西 | 说明 |
|---|---|
| **Bun** | `setup-embedded-services.cjs` 自动下载到 `resources/embedded/agent-server/bin/bun.exe`，版本锁 manifest 里的 `1.4.2`。可用 `BUN_MIRROR_URL` 换源。 |
| **agent-server 的 node_modules** | 同上，脚本自动 `bun install` + 建 junction。 |
| ~~WiX~~ | **默认不用装**（Windows 出 NSIS）。2026-10-14 实测：发布裁剪把进包文件数从 10,197 降到 **136** 后，WiX 3.x 的 32 位链接器 `light.exe` 一次通过，打出合法 MSI —— 所以"WiX 处理不了我们的载荷"这个 v1.0.28 结论**已不再成立**。真要出 MSI 时它会被 Tauri 自动下载到 `%LOCALAPPDATA%\tauri\WixTools314`，但**需要能访问 github.com**（见 §1.5 的镜像变量）。选型全表见 [`windows-installer-strategy.md`](windows-installer-strategy.md)。 |
| **NSIS** | ⚠️ **不用手动装，但它需要联网**——见下节。 |

---

## 1.5 NSIS：不用装，但要能下载

`tauri build --bundles nsis` 在本机没有 NSIS 时，会在**打包阶段**（Rust 编译完之后）
从 GitHub 下两个文件：

```
https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip
https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll
```

**这意味着网络抖一下，几十分钟的编译就白等了**，报错长这样：

```
Info Verifying NSIS package
 Downloading https://github.com/.../nsis-3.11.zip
failed to bundle project `Peer disconnected`
```

好消息是 Tauri 自己对两个文件都做 **SHA1 校验**（`EF7FF767...50BB10D` / `75197FEE...39860`），
下载残缺会直接报错，不会产出坏安装包。

Tauri 的缓存判定（tauri-bundler 2.10.1 `src/bundle/windows/nsis/mod.rs`）：

```
%LOCALAPPDATA%\tauri\NSIS\        ← 存在且 13 个必需文件齐全 → 完全跳过下载
```

**预置一次，之后打包就再也不联网了**（幂等，已装好只校验）：

```powershell
node scripts/ci/preseed-nsis-tools.mjs
```

它按源码里的 SHA1 逐个校验后才落盘，任何一步对不上就中止，不会留下半成品。

> **这条网络是间歇性的**（2026-10-03 实测）：2.5MB 的 nsis zip 下完、校验通过后，
> 紧接着一个 200KB 的 dll 就 `curl (28) Could not connect to server`。
> 所以脚本有两层容错：
>
> - **断点续传**：验过的文件立刻缓存到 `%LOCALAPPDATA%\tauri\.preseed-cache\`，
>   重跑只补缺的那个，不会重赌运气。缓存命中且哈希对得上时**完全不联网**。
> - **分段下载**：整体下载失败就按 512KB 一段走 HTTP Range 取回再拼接
>   （大文件被中间设备掐断时，Range 请求往往是通的）。拼完仍过 SHA1。
>
> 反复重跑即可；也可直接设镜像变量让 Tauri 自己去拉（见下）。

### 实在拉不动时的镜像开关

Tauri 支持把这两个下载指到别处（源码里确认存在的环境变量）：

```powershell
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE = "https://<你的镜像>/{owner}/{repo}/releases/download/{tag}/{file}"
# 或简单前缀替换：
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://<你的镜像>"
```

注意这两个变量只影响 **NSIS / linuxdeploy / WiX 这类打包器工具**的下载，
不影响 Cargo（走 `~/.cargo/config.toml` 的 rsproxy）和 npm。

---

## 2. 各平台要装什么

### Windows

```powershell
# Node（推荐 nvm-windows）
nvm install 24; nvm use 24
npm i -g yarn@1

# Rust
winget install Rustlang.Rustup     # 或 https://rustup.rs
rustup target add x86_64-pc-windows-msvc
# 只有 build:win:universal / build:win:arm64 才需要第二个：
rustup target add aarch64-pc-windows-msvc

# Visual Studio 2022 Build Tools（勾选"使用 C++ 的桌面开发"工作负载）
winget install Microsoft.VisualStudio.2022.BuildTools `
  --override "--add Microsoft.VisualStudio.Workload.VCTools "`
```
x64 需要组件 `Microsoft.VisualStudio.Component.VC.Tools.x86.x64`；
ARM64 需要 `Microsoft.VisualStudio.Component.VC.Tools.ARM64`。

**minisign**（签名构建才需要），三个位置脚本都会找，**放任意一个即可**：

```
C:\ProgramData\chocolatey\bin\minisign.exe                                  # choco 默认
C:\Program Files\minisign\minisign-win64\x86_64\minisign.exe                # 手工解压
C:\Tools\minisign\minisign-win64\x86_64\minisign.exe                        # 无管理员权限时用这个
```

官方下载地址（**只有 GitHub Releases 一处**，无 npm/pip 官方包）：

```
https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-win64.zip
```

装到 0.12 时核对过（2026-10-03，官方直下 vs 代理下载，两次 SHA256 完全一致）：

| 文件 | SHA256 |
|---|---|
| `minisign-0.12-win64.zip` | `37B600344E20C19314B2E82813DB2BFDCC408B77B876F7727889DBD46D539479` |
| `minisign-win64\x86_64\minisign.exe` | `5535BE9E4E123831EBE6EF324AAFE9DDE507015C176191F9E20C3AD60567F9E1` |

> ⚠️ 装**发布签名工具**时，务必从官方地址取并核对 SHA256。GitHub 不可达时若走第三方
> 代理，事后拿到官方包对一次哈希再入库 —— 别默认代理是干净的。

放别处也行，用 `MINISIGN_BIN` 指过去（**四个** minisign 调用点都认这个变量）：

```powershell
$env:MINISIGN_BIN = "D:\tools\minisign.exe"
```

> **为什么"四个调用点都认"这件事本身是硬要求**：2026-10-04 的
> `spawn minisign ENOENT` 就是因为定位逻辑有四份实现、只有一份做过解析 ——
> 构建前校验过了，发布签名却挂了。四个调用点现在统一走
> `apps/desktop/scripts/lib/minisign-resolver.mjs`，并由
> `__tests__/minisign-resolver.test.mjs` 守住"谁都不许裸 spawn"。

> **PATH 陷阱**：winget / nvm 装完，**已经开着的终端往往还看不到**新加的 PATH 条目
> （`%LOCALAPPDATA%\Microsoft\WinGet\Links` 就是典型）。开新终端，或者干脆用上面
> 的固定路径 + `MINISIGN_BIN`，省事。

### macOS

```bash
xcode-select --install
brew install yarn minisign
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
rustup target add aarch64-apple-darwin
# 跨架构 / universal 还需要：
cargo install --locked cargo-zigbuild zigbuild
```

### Linux

见 `scripts/lib/vm-bootstrap.sh`（幂等，`build:linux:vm` 会自动调它）：

```bash
sudo apt-get install -y --no-install-recommends \
  build-essential pkg-config libssl-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev
# apt 的 rustc 一般太老（<1.85），装 rustup nightly
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal
sudo apt-get install -y minisign
```

---

## 3. 网络受限环境（国内 / 内网）

这台机器实测：**github.com 到不了**（`winget`、直连 `curl` 均超时），但 `rsproxy.cn` /
`registry.npmmirror.com` / 内网 GitLab 可达。相应地：

| 用途 | 默认源 | 受限时的做法 |
|---|---|---|
| crates.io | `https://index.crates.io` | `~/.cargo/config.toml` 换成 rsproxy（**本机已配**） |
| rustup | `static.rust-lang.org` | ⚠️ **设 `RUSTUP_DIST_SERVER` 对 `rustup target add` 无效** —— 见下方「rustup 换源的坑」 |
| npm | registry.npmjs.org | `npm config set registry https://registry.npmmirror.com` |
| GitHub Release 资产 | github.com | **无可靠替代**。minisign 只发布在 GitHub，需要提前从能访问的机器带过来 |

`~/.cargo/config.toml` 的 rsproxy 配置长这样（删掉该文件即回到上游）：

```toml
[source.crates-io]
replace-with = 'rsproxy-sparse'

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"
```

### ⚠️ rustup 换源的坑：环境变量不管用，得改 manifest

**现象**：`rustup target add x86_64-pc-windows-msvc` 报

```
could not download file from
  'https://mirrors.tuna.tsinghua.edu.cn/rustup/dist/2026-09-03/rust-std-1.98.1-x86_64-pc-windows-msvc.tar.xz'
  → http request returned an unsuccessful status code: 404
```

而同一时刻 `https://static.rust-lang.org/dist/2026-09-03/...` 和
`https://rsproxy.cn/dist/2026-09-03/...` 都是 **200**。也就是说**镜像没同步，
不是网络不通**。

**为什么设 `RUSTUP_DIST_SERVER` 没用**（实测：把它设成 `https://bogus.invalid`，
rustup 照样去清华）：rustup 的
`~/.rustup/toolchains/<toolchain>/lib/rustlib/multirust-channel-manifest.toml`
里每个包都带**绝对 `xz_url`**，而 `target add` 下载组件时**优先用 manifest 里的
这个 URL**，不会拿 dist server 重新拼。环境变量只在刷新 manifest 时才起作用。

**修法**（改 rustup 自己的文件，先备份）：

```powershell
$m = "$env:USERPROFILE\.rustup\toolchains\stable-aarch64-pc-windows-msvc\lib\rustlib\multirust-channel-manifest.toml"
Copy-Item $m "$m.bak-tuna"
$t = [System.IO.File]::ReadAllText($m)
$t = $t.Replace('https://mirrors.tuna.tsinghua.edu.cn/rustup/dist',
                'https://static.rust-lang.org/dist')
[System.IO.File]::WriteAllText($m, $t, (New-Object System.Text.UTF8Encoding($false)))

# 顺便持久化，免得 rustup 下次刷新 manifest 时又写回不可达的源
[Environment]::SetEnvironmentVariable('RUSTUP_DIST_SERVER',  'https://static.rust-lang.org',     'User')
[Environment]::SetEnvironmentVariable('RUSTUP_UPDATE_ROOT', 'https://static.rust-lang.org/rustup', 'User')
```

`xz_hash` **不需要动**：镜像分发的是同一批字节，哈希与 URL 无关。

> ⚠ 这台机器上 `build-mac.mjs` 内置的 USTC / TUNA 兜底会遇到同一问题——
> 它改的也是 `RUSTUP_DIST_SERVER`。真要跑 mac 交叉编译时记得复查 manifest。

---

## 4. 签名 / 发布相关环境变量

放在**仓库根**的 `.env.production.local`（已被 gitignore）：

| 变量 | 作用 | 不设置的后果 |
|---|---|---|
| `UPDATER_KEY_B64` | base64(minisign 私钥)，Tauri 用它签 `latest-*.json` | 构建照过，但产物**无签名**，自动更新会失效 |
| `UPDATER_KEY_PASSWORD` | 加密私钥的口令 | 加密密钥在非交互 shell 里会失败 |
| `CLAWDAO_REQUIRE_UPDATER_KEY=1` | 强制要求 `UPDATER_KEY_B64`（dev 也强制） | 默认为 0：不设 key 时只 warn 不 fail |

设了 `UPDATER_KEY_B64` 时，**minisign 就从"可选"变成"必须"** —— `check-toolchain.mjs`
会自动检测并按必须项处理。

四路公钥必须一致（`verify-updater-key.mjs` 每次构建都验）：

1. `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`
2. `src-tauri/updater_key.pub`（仓库里的权威副本）
3. 本地 `src-tauri/updater_key` 私钥（gitignore，仅开发机）
4. 环境变量 `UPDATER_KEY_B64`

任一对不上，产物会在用户点更新时才报 *"The signature was created with a different key"* —— 构建期完全静默。

---

## 5. Python 到底是什么地位

**不影响构建。** 准确说法：

- `agent-server/manifest.json` 的 `runtimes` 声明了 `bin/python.exe`（3.12.7），
  但 `setup-embedded-services.cjs` **没有任何安装 python 的逻辑**（全文件 0 处匹配）。
- 实际构建产物里 `bin/python.exe` **不存在**。
- 用户项目若是 Python（`pyproject.toml` / `requirements.txt` / `*.py`），
  `projectRunner.ts` 会走 `getRuntimePath('python')` → 文件不在 → 回退到 PATH 上的
  `python`；PATH 上也没有就报 "runtime not available on PATH"。

所以：**只有要跑 Python 用户项目时才需要装 Python**，而且必须装真的。
Windows 上 `C:\Users\<你>\AppData\Local\Microsoft\WindowsApps\python.exe`
是**微软商店的 0 字节占位桩**，双击会跳商店，不是解释器 —— `check-toolchain.mjs`
会识别并标出来。

---

## 6. 出错了怎么反查

| 报错 | 缺什么 |
|---|---|
| `verify-updater-key: minisign binary not found` | minisign（见 §2） |
| `bun build failed (exit null)` | bun 落成了无 `.exe` 的文件 → 看 `check-toolchain.mjs` 的 minisign/bun 段与 `bin/` 目录 |
| `error[E0463]: can't find crate for std` | 该架构的 rustup target 没装 |
| `linker link.exe not found` / `程序无法找到 link.exe` | VS Build Tools 的 C++ 工作负载 |
| `failed to run light.exe`（WiX） | 早期记录指向"载荷太大导致 32 位链接器 OOM"，但 2026-10-14 实测在 136 文件下已不复现。现在看到这个错，**先看它上面那行 `Downloading .../wix314-binaries.zip`**：多半是工具链没下下来（GitHub 被墙），不是链接器炸了。设 §1.5 的 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR*` 即可。背景见 [`windows-installer-strategy.md`](windows-installer-strategy.md) §3.2 |
| `failed to bundle project 'timeout: global'` | 同上，Tauri 下 WiX / NSIS / linuxdeploy 超时。走 §1.5 的镜像变量 |
| `failed to run node`（签名） | `bundle.windows.signCommand` 的脚本路径解析不到。Tauri 打包阶段 cwd 是 **src-tauri**，配置里的路径必须相对它写。**排查第一反应：给 `tauri build` 加 `-v`**，失败分支的 stdout/stderr 挂在 debug 级，不加 `-v` 一行都看不到。详见 [`windows-installer-strategy.md`](windows-installer-strategy.md) §3.2「坑 2」 |
| `EISDIR`（yarn workspace 符号链接） | 项目在 psf / OneDrive / 共享目录 → `check-build-env.mjs` 专门查这个 |
| `failed to bundle project 'Peer disconnected'` | NSIS 下载被打断 → 见 §1.5，跑 `preseed-nsis-tools.mjs` |
| `failed opening file "…/node_modules/…"` + `installer.nsi … aborting` | **多半不是路径长度，是依赖树被毁** → 见 §1.6 |

前 7 条都能用 `node scripts/check-toolchain.mjs` 直接定位。

---

## 1.6 ⚠️ `node_modules` 必须始终是 junction

**这是 Windows 打包最容易踩、也最难查的坑。** 症状：

```
File: failed opening file "...\node_modules\@earendil-works\pi-coding-agent\node_modules\@mistralai\mistralai\esm\models\operations\…d.ts"
Error in script "...\nsis\x64\installer.nsi" on line 34523 -- aborting creation process
failed to bundle project `系统找不到指定的文件。 (os error 2)`
```

**看到这种报错，先别怀疑 MAX_PATH，先查依赖树：**

```powershell
(Get-Item apps\desktop\src-tauri\resources\embedded\agent-server\node_modules -Force).LinkType
```

必须输出 `Junction`。若为空（真实目录），依赖树已经坏了。

### 为什么会坏

`<service>/node_modules` 是指向 `deps/node_modules` 的 **junction**。历史版本的
`setup-embedded-services.cjs` 为装 esbuild，会在 **service 目录**里跑
`npm install --no-save esbuild` —— npm 的 reify 步骤把这个 junction 当成自己拥有的
普通目录，Windows 上删不干净（`npm warn reify Removing non-directory
…/node_modules`），留下一个**残缺的真实目录**。

后果是连锁的：

| | 健康 | 被 npm 破坏后 |
|---|---|---|
| `node_modules` | Junction → `deps/node_modules` | 残缺真实目录 |
| 文件数 | 11,492 | 2,414 |
| 依赖布局 | bun 提升到**顶层**（`@mistralai` 在顶层，无嵌套层） | npm 的**嵌套**布局（`pi-coding-agent/node_modules/@mistralai/…`） |
| MAX_PATH 超限 | **0** | 38 |

Tauri 打包 `resources/embedded/agent-server` **整个目录**，所以进安装包的就是这棵
残缺树。嵌套布局多出 42 个字符，把 mistralai 那批 100 字符长的自动生成文件名顶到
260 —— 于是**看起来像 MAX_PATH 问题，其实是依赖损坏**。

> 结论：**先修树，再谈路径。** bun 提升依赖后路径根本不超限，`subst` 之类的绕法
> 在健康树上纯属多余。

### 已修

（历史）esbuild 曾是**构建期**工具，只用来产出 dev 专用的 `bin/launcher.node.js`
（node 运行时 bundle），装在**不进安装包**的隔离目录 `<repo>/target/embed-tools/`。
`npm install` 的 cwd 因此不再指向 service 目录，junction 不会被碰到。

> ⭐ 2026-10-23（plan 076）：dev 已统一为 bun 运行时 ⇒ esbuild 与
> `<repo>/target/embed-tools/` **整体退役**，构建链里不再有 npm install 步骤。

### 每次打包前自检

`node scripts/check-toolchain.mjs` 的 `max-path` 项会实扫资源树。**报"无超过 259
字符的资源路径"= 树是健康的**；若报超限，先按本节查 junction，别急着 shorten 路径。

---

## 7. 已验证基线（2026-10-03，Windows x64）

| 工具 | 版本 |
|---|---|
| Node.js | v24.21.0 |
| Yarn | 1.22.22 |
| cargo | 1.99.0 |
| rustc | 1.99.0 |
| rustup target | `x86_64-pc-windows-msvc`（缺 `aarch64-pc-windows-msvc`） |
| Visual Studio | 生成工具 2022 |
| minisign | 0.12（`C:\Tools\minisign\minisign-win64\x86_64\minisign.exe`） |
| Bun（自动装） | 1.4.2 |
| Python | 未装（仅影响 Python 用户项目） |

---

## 相关文档

- [ADR-021 多平台 VM 开发方案](../adr/021-multi-platform-vm-dev.md) —— 为什么每个目标平台必须原生构建
- [多平台 VM 开发指南](multi-platform-vm-dev.md) —— Windows/macOS/Linux 构建机怎么搭
- [编码规范](../coding-standards.md)
