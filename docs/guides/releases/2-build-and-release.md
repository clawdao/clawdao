# ClawDao 打包、构建、公证流程

> 这份文档按"结果 → 操作 → 机制"的顺序写。
>
> 1. **结果** — [§1 发布目录结构](#1-发布目录结构最终结果) 让你先看清楚 S3 上一次完整发版长什么样
> 2. **操作** — [§2 生产环境](#2-生产环境s3--公证) / [§3 开发环境](#3-开发环境本地-minio) / [§4 Win+Linux 从 PowerShell](#4-win--linux-跨平台从-powershell) / [§13 Linux 打包 Docker 容器方式](#13-linux-打包--docker-容器方式跨平台通用) 按你所在场景选一段照做
> 3. **机制** — [§5 `yarn build` 内部](#5-主要方式-yarn-build) 起是 reference 性质,遇到具体问题翻 §7-12 查表
>
> 阅读建议:第一次按顺序读,之后直接跳到对应章节。

---

## 关联文档（v1.0.30+）

| 文档 | 用途 |
|---|---|
| [`1-auto-updater-local-debugging.md`](./1-auto-updater-local-debugging.md) | 本地 MinIO 调试 + 客户端 endpoint 验证 |
| **[`releases/3-multi-mirror-setup.md`](3-multi-mirror-setup.md)** | **一次性配置**（建 `clawdao-releases` 仓 / 启 Pages / 建 GH App / 配 secret）— 只在第一次启用 v1.0.30+ multi-mirror 时做 |
| **[`releases/4-release-process.md`](4-release-process.md)** | **日常发布操作手册**（灰度 / 正式 / 回滚 / dry-run 命令清单）— 每次发版前查 |
| [`../adr/038-multi-mirror-gh-pages-mirror.md`](../../adr/038-multi-mirror-gh-pages-mirror.md) | 决策记录（为什么是 GH Pages 不是 GH Releases）|

> **第一次发版前**：先看 [`releases/3-multi-mirror-setup.md`](3-multi-mirror-setup.md) 把 GitHub Pages mirror 配好（一次性 5-10 分钟）。
> **每次发版时**：直接跟 [`releases/4-release-process.md`](4-release-process.md) 跑命令。

---

## 1. 发布目录结构（最终结果）

一次发版跑完所有步骤后，**两个 mirror** 都有相同布局（`s3://ddn-hub/clawdao/` 和 `https://clawdao.github.io/clawdao-releases/`）。**无 channel 段**。

**Mirror 1（S3 七牛云 `s3.limschain.com`，主路径 / 日常主力）**：

```
s3://ddn-hub/clawdao/
├── latest-darwin-aarch64.json             ← Tauri 拉这个（根 manifest）
├── latest-darwin-x86_64.json
├── latest-linux-x86_64.json
├── latest-windows-x86_64.json
├── latest-windows-aarch64.json
├── 1.0.23/                                 ← 旧版本（保留用于回滚）
│   ├── clawdao_1.0.23_*.dmg
│   └── latest-darwin-<arch>.json           ← 每版本 manifest(回滚源)
├── 1.0.24/                                 ← 当前版本
│   ├── clawdao_1.0.24_aarch64.dmg          ← 手动安装(Finder 拖到 Applications)
│   ├── clawdao_1.0.24_aarch64.app.tar.gz  ← 应用内自动更新用的 tarball
│   ├── clawdao_1.0.24_aarch64.app.tar.gz.sig ← minisign 签名(Tauri 验签用)
│   ├── clawdao_1.0.24_x64.dmg
│   ├── clawdao_1.0.24_x64.AppImage
│   ├── clawdao_1.0.24_x64-setup.exe
│   ├── clawdao_1.0.24_x64_en-US.msi
│   ├── clawdao_1.0.24_arm64.deb
│   ├── latest-darwin-<arch>.json           ← manifest 指向 .app.tar.gz(非 .dmg)
│   ├── latest-linux-aarch64.json
│   ├── latest-windows-x86_64.json
│   └── SHA256SUMS-{platform}.txt
├── SHA256SUMS-macos.txt                    ← 完整性校验
├── SHA256SUMS-linux.txt
└── SHA256SUMS-windows.txt
```

**Mirror 2（GitHub Pages from `clawdao/clawdao-releases`，fallback）**：

```
https://clawdao.github.io/clawdao-releases/
├── .nojekyll                                ← disable Jekyll so .json serves as application/json
├── latest-darwin-aarch64.json              ← manifest 指向 GH Pages bundle URL
├── latest-darwin-x86_64.json
├── latest-linux-x86_64.json
├── latest-windows-x86_64.json
├── latest-windows-aarch64.json
└── bundles/
    └── 1.0.30/                              ← 当前版本（滑窗保留 N=2）
        ├── ClawDao_1.0.30_aarch64.app.tar.gz
        ├── ClawDao_1.0.30_aarch64.app.tar.gz.sig
        ├── clawdao_1.0.30_aarch64.dmg
        ├── ClawDao_1.0.30_x64_en-US.msi
        ├── ClawDao_1.0.30_x64-setup.exe
        ├── clawdao_1.0.30_amd64.deb
        └── clawdao_1.0.30_amd64.AppImage
```

Tauri 2 端 `endpoints[]` 数组按顺序尝试 Mirror 1、Mirror 2，遇 HTTP error / timeout 自动 fallback。详见 [ADR-038](../../adr/038-multi-mirror-gh-pages-mirror.md)。

⭐ **两类 manifest，别混（plan 161 §6.1 · 「发布 ≠ 全量」）**：

| 清单 | 路径 | 什么时候写 | 谁读 |
|------|------|-----------|------|
| **每版本 manifest** | `<prefix>/<version>/latest-<target>.json` | **每次发版都写** | 回滚的源、提升的源、人读 |
| **根 manifest** | `<prefix>/latest-<target>.json` | **只有提升时写**（`yarn promote-release`） | **客户端运行时（Tauri `endpoints[]` 只指它）** |

⇒ **发版跑完，根 manifest 不会动** ⇒ 客户端**不会**收到更新提示。
⇒ 全量放量的那一步是**单独**的一步（发布负责人手动执行，见 §2 步骤 6）：
`yarn promote-release --version X.Y.Z` —— 复制已签名的每版本 manifest 到根路径，
**不需要** minisign 私钥（提升只是换位置，正文逐字不变）。

**两类产物的角色**:

| 文件 | 用途 | 谁拉 |
|------|------|------|
| `.dmg` / `.exe` / `.msi` / `.deb` / `.AppImage` | 首次安装 + 手动升级 | 用户(浏览器下载) |
| `.app.tar.gz` + `.app.tar.gz.sig` | 应用内自动更新(Tauri gunzip 替换) | 客户端运行时 |
| `latest-*.json` | Tauri updater 拉取的 manifest(描述新版本 + sig + url) | 客户端运行时 |
| `SHA256SUMS-*.txt` | 完整性校验 | `upload-release` 跳过(只生成) |

**channel 处理**:非默认 channel(`beta` / `dev`)走**独立 S3 prefix**(例如 `clawdao-beta`)—— 不再走 channel 段。`CLAWDAO_UPDATE_CHANNEL` 变量为向后兼容保留,但不再影响 S3 路径。

**应用启动时拉取**:应用启动时拉取 `https://s3.limschain.com/clawdao/latest-{target}.json`(按 platform 路由到对应 triple)→ 客户端用 `tauri.conf.json` 内嵌的公钥验签 → 验签通过后比对 `version` 与本地版本,发现新版本则提示用户**下载** → 下载完成后提示用户**重启**或稍后安装。

**为什么是 S3 直连而不是 CDN**?Tauri 2 客户端用 Rust 的 `reqwest`(不是浏览器 fetch),不检查 CORS;`s3.limschain.com` 自带 HTTPS 证书;S3 协议支持 per-object `Cache-Control`;S3 bucket policy 支持 public-read。整个发布路径**零基础设施**。

---

## 2. 生产环境(S3 + 公证)

> **目标读者**:做正式发版的维护者。完整跑一遍 → 看到 §1 的 S3 布局。

跨平台发版需要**每个原生 host runner**各跑一次 build(Mac 出 .dmg/.app.tar.gz,Windows 出 .exe/.msi,Linux 出 .deb/.AppImage)。Tauri 2 不能交叉编译,见 [ADR-021](../../adr/021-multi-platform-vm-dev.md)。

### 完整流程

**最简化(推荐):单机 Mac 发版只需两条命令**

```bash
# 1. 发布前体检(重构后 / 每次发版前跑一次):脚本语法、tauri.conf、版本同步、
#    构建工具、发布 env 全部静态检查一遍,秒级返回。抓「缺 / 多 / 错 / 漂」。
yarn release:verify

# 2. 一键发布:改版本 → sync → 打包(Mac 自动带公证) → 上传 S3 → 签名 manifest 并上传 → 推 GH Pages mirror。
#    内部按下面「详细过程」的规范顺序委托给现有 yarn 脚本。
#    ⭐ plan 161 §6.1:跑完**不会**提升根 manifest ⇒ 客户端不会立刻收到更新。
#      全量放量是单独的一步:yarn promote-release --version X.Y.Z(见下面步骤 7)。
yarn release --version 1.0.26

# Linux环境：在 Mac 的终端，运行
cd docker
make up
make shell
# 然后开始执行上述命令
```

`yarn release` 常用参数:

| 参数 | 作用 |
|------|------|
| `--version X.Y.Z` | 改版本号(写根 `package.json` + `yarn sync-version`);省略则用当前版本 |
| `--no-notarization` | Mac 跳过 Apple 公证(默认开) |
| `--build-only` | 只到打包,不上传 / 不 manifest |
| `--upload-only` | 只上传 + manifest(产物已在 `release/<version>/`) |
| `--skip-verify` | 跳过步骤 1 体检 |
| `--dry-run` | 只打印将执行的命令,不真跑 |

> Windows / Linux 因 Tauri 不能交叉编译,仍需各原生 host 各跑一次。`yarn release` 会按 `process.platform` 自动检测本机平台(mac / win / linux)。多 host 场景走下面的「详细过程」手动分步。

**详细过程(上面两条命令内部做的事,也是多 host / 手动分步发版走的路径)**

```bash
# 1. 配 .env.production.local: S3 凭据 + Apple 公证凭据 + minisign 私钥
#    详细字段见 §10 环境变量

# 2. 升级版本号(根 package.json 是 single source of truth)
vim package.json   # 改 version
yarn sync-version  # 散播到 apps/desktop/package.json、tauri.conf.json、Cargo.toml

# 3. 每个原生 host 上跑(macOS runner 加 --notarization)
yarn build --notarization    # macOS — 出 .dmg / .app.tar.gz / 签名 + 公证
yarn build                   # Windows — 出 .exe / .msi
yarn build                   # Linux — 出 .deb / .AppImage

# 4. 上传产物(--platform 缺省从 process.platform 自动检测)
#    跨平台产物的 release/<version>/ 在 NTFS 上是合并的,从 PowerShell 一台机器就能传完
yarn upload-release --version 1.0.24 --platform mac
# 等价(多 host runner 各自跑)
# yarn upload-release --platform mac   --version 1.0.24
# yarn upload-release --platform win   --version 1.0.24
# yarn upload-release --platform linux --version 1.0.24

#    默认会在上传前自动清理主镜像旧版本(只留 N=3 个最新),防 ddn-hub
#    存储盘满导致 "minimum free drive threshold" 中断。详见 §9.1。
# yarn upload-release --version 1.0.24 --keep-versions 5    # 改保留数
# yarn upload-release --version 1.0.24 --keep-versions 0    # 关掉(纯手动清理)
# yarn upload-release --version 1.0.24 --dry-run           # 先看会删什么

# 5. 生成并上传 manifest(多 host runner 用 --skip-existing 增量上传避免互相覆盖)
#    ⭐ plan 161 §6.1：这一步**只**上传「每版本 manifest」
#      （<prefix>/<version>/latest-<target>.json）⇒ **根 manifest 不动**
#      ⇒ 客户端（只读根 manifest）**不会**收到更新提示。
yarn generate-manifest --version 1.0.24 --sign --upload --platform mac
# 第二个 runner 跑同一命令时加 --skip-existing
yarn generate-manifest --version 1.0.25 --sign --upload --skip-existing  --platform mac
# 或简写
yarn release:manifest --version 1.0.24 --sign --upload --platform mac

# 6. 推送到 GH Pages fallback mirror(v1.0.30+)
#    Tauri 2 客户端通过 endpoints[] 顺序回退;S3 挂了的时候走这个。
#    需要 CLAWDAO_GH_RELEASES_TOKEN(PEM 全文) 在 .env.production.local 里。
#    缺 token 时 step 自动 skip(单向降级,不影响主流程)。
#    ⭐ 同样只推「每版本 manifest」(bundles/<version>/latest-<target>.json),
#      **不推**仓库根那份(客户端入口)⇒ 除非显式加 --promote。
yarn publish-clawdao-releases --version 1.0.24 --platform mac
yarn publish-clawdao-releases --version 1.0.24 --platform win
yarn publish-clawdao-releases --version 1.0.24 --platform linux
# 详细一次跑完 + 滑动窗口清理逻辑见 ./3-multi-mirror-setup.md §3

# 7. ⭐ 提升根 manifest(全量放量 —— **单独的一步**,发布负责人手动执行)
#    时机:官网 publish 完成 + 灰度放量确认 OK 之后。
#    动作:把 <prefix>/<version>/latest-<target>.json **复制**到
#          <prefix>/latest-<target>.json(两个 S3 镜像都做)。
#    不需要 minisign 私钥(只是复制,正文逐字不变)。
#    退出码:0 成功 / 1 参数错 / 2 没配镜像 / 3 该版本没清单 / 4 全部镜像失败
yarn promote-release --version 1.0.24
# 只提升部分平台(其余平台的根 manifest 保持旧版):
yarn promote-release --version 1.0.24 --targets darwin-aarch64,windows-x86_64
# 先看会做什么:
yarn promote-release --version 1.0.24 --dry-run
```

跑完第 5 步,本地 `tree release/1.0.24/` 和 S3 `1.0.24/` 目录 1:1 对应。

⚠️ **第 7 步之前,客户端拿到的永远是上一个「全量版本」** —— 这是**有意为之**:
自动更新的时机必须在**官网发版之后**，灰度比例由官网控制。

### 顺序约束

> **`yarn sync-version` 是发版时操作,不是 build 时钩子**。规范顺序:**改根 → sync → build → upload**。如果 build 之后再跑 `yarn sync-version`(幂等)也行,但已经太晚了——build 出的 installer 文件名已经用了旧版本号,需要重 build。

### Apple 公证凭据(写入 `.env.production.local`,**.gitignore**保护)

```
APPLE_ID=your@email.com
APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
APPLE_TEAM_ID=XXXXXXXXXX
MACOS_CERT_P12=<Developer ID Application .p12 的 base64>
MACOS_CERT_PASSWORD=<.p12 passphrase>
KEYCHAIN_PASSWORD=<临时 keychain 任意随机密码>
```

`build-desktop.mjs` 与 `build-mac.mjs` 启动时都 `import` `apps/desktop/scripts/ci/load-build-env.mjs`,按 Next.js 优先级读 `.env` → `.env.local` → `.env.${NODE_ENV}` → `.env.${NODE_ENV}.local`,spawn 公证子进程时透传 env。`process.env` 优先(loader snapshot+restore),CI secret 和 `export FOO=bar` 永不被 `.env` 覆盖。CI 注入同样的变量(GitLab CI/CD Variables,Protected + Masked)即可。

### Win + Linux 跨平台(你目前在 Windows 主机上)

实际场景下你**只在一台 Windows 机器上**就能出 Win + Linux 产物 —— 通过 WSL2 跑 Linux 部分。详见 [§4](#4-win--linux-跨平台从-powershell)。

### 紧急回滚

```bash
yarn deprecate-release --version 1.0.24 --to 1.0.23
```

把 channel 根 manifest 覆盖为上一个 good 版本,并标记 bad 版本对象为 deprecated。

---

## 3. 开发环境(本地 MinIO)

> **目标读者**:改 Tauri 配置 / 加新 service / 改 manifest 签名逻辑时,不想污染 prod S3。本地用 MinIO 测。

### 起 MinIO

```bash
docker run -d --name clawdao-minio \
  -p 9100:9000 -p 9101:9001 \
  -e MINIO_ROOT_USER=minioadmin -e MINIO_ROOT_PASSWORD=minioadmin \
  -v clawdao-minio-data:/data \
  minio/minio:latest server /data --console-address ":9101"
# 在 console http://127.0.0.1:9101 创建 bucket: ddn-hub
```

### 配 .env.local

```bash
cat >> .env.local <<'EOF'
CLAWDAO_S3_ENDPOINT=http://127.0.0.1:9100
CLAWDAO_S3_BUCKET=ddn-hub
CLAWDAO_S3_PREFIX=clawdao
CLAWDAO_AWS_ACCESS_KEY_ID=minioadmin
CLAWDAO_AWS_SECRET_ACCESS_KEY=minioadmin
CLAWDAO_UPDATE_BASE_URL=http://127.0.0.1:9100/ddn-hub/clawdao
CLAWDAO_UPDATE_CHANNEL=latest
EOF
```

### 验证

```bash
yarn release:verify-endpoint   # 打印 env 解析出的端点 URL
```

### 跑一遍

```bash
# 升级版本号
vim package.json
yarn sync-version

# 构建(在 Mac 主机上)
yarn build

# 上传到 MinIO(--dry-run 先看会传啥)
NODE_ENV=development yarn upload-release --version 0.1.0 --dry-run
NODE_ENV=development yarn upload-release --version 0.1.0

# 生成并上传 manifest(本地不强制 --sign,见下表)
NODE_ENV=development yarn generate-manifest --version 0.1.0 --upload
NODE_ENV=development yarn generate-manifest --version 0.1.0 --sign --upload
NODE_ENV=development yarn generate-manifest --version 0.1.0 --sign --upload --skip-existing
```

跑完 `tree release/` 应当和 MinIO `http://127.0.0.1:9101` 上的 `ddn-hub/clawdao/` 一模一样。

### Manifest 签名 —— 开发 vs 生产

| 场景 | 是否加 `--sign` | 原因 |
|---|---|---|
| **生产**(CI / 真实用户 / S3) | ✅ **必须加** | 客户端拒绝未签名 manifest,报错 `Invalid encoding in minisign data` |
| **本地 MinIO / 开发**(`NODE_ENV=development`) | ❌ 不用加 | 本地只是测试,但加 `--sign` 也无妨 |

**实操规则**:任何推到 `s3.limschain.com/clawdao/`（七牛云绑定域名形态，**桶名不在路径里**）或 GitHub Pages 镜像的 manifest(即用户能看到的)都必须签名。唯一例外是本地 MinIO `127.0.0.1:9100`。

---

## 4. Win + Linux 跨平台(从 PowerShell)

> **目标读者**:Windows 主机上的开发者。本节是**实际日常发版**走的路径。

Tauri 2 不能跨平台编译。Win 和 Linux 必须各跑一次,但好在 WSL2 透明访问 Windows 端 repo,两个产物自动合并到同一个 `release/<version>/`,再 `yarn upload-release` 一次传完。

### Win(PowerShell 直接跑)

```powershell
cd C:\Users\devuser\Projects\clawdao
yarn build:win    # ~21 分钟(Rust 编译 15min + NSIS 打包 + 收尾)
# 产物:release\<version>\ClawDao_<version>_x64-setup.exe
```

### Linux(PowerShell 调 WSL2)

```powershell
# 一次性
wsl -u root -e bash -c "cd /mnt/c/Users/devuser/Projects/clawdao && yarn build:linux"
# 产物:release\<version>\ClawDao_<version>_arm64.deb
```

> `wsl -u root` 直达 root,**不需要密码**(WSL2 安装时 root 默认无密码)。这避开了 devuser 用户 sudo 密码问题。
> WSL2 工具链只需装一次:`wsl -u root -e bash -c "bash /mnt/c/Users/devuser/Projects/clawdao/scripts/lib/vm-bootstrap.sh"`(装 rustup nightly + apt 包 + nvm node + yarn)。详见 [docs/guides/multi-platform-vm-dev.md](../multi-platform-vm-dev.md)。

### 一次跑完(串行)

```powershell
cd C:\Users\devuser\Projects\clawdao
yarn build:win ; `
  wsl -u root -e bash -c "cd /mnt/c/Users/devuser/Projects/clawdao && yarn build:linux" ; `
  yarn upload-release --version <version>
```

### 后台并行版(不阻塞当前 shell)

```powershell
Start-Process powershell -ArgumentList '-Command', 'wsl -u root -e bash -c "cd /mnt/c/Users/devuser/Projects/clawdao && yarn build:linux 2>&1 | tee C:\Users\devuser\Projects\clawdao\.build-linux.log"' -PassThru | Out-Null
# 当前 shell 继续跑 Win
yarn build:win
# 等 WSL2 build:linux 完
Get-Content C:\Users\devuser\Projects\clawdao\.build-linux.log -Wait
# 两个都完了,上传
yarn upload-release --version <version>
```

### 上传(PowerShell)

`yarn upload-release` 默认从 `process.platform` 检测本机(PowerShell = `win32` → 上传 Windows 产物)。要传 Linux 产物,**显式传 `--platform linux`**:

```powershell
# 从 PowerShell 一次性传两个平台
yarn upload-release --version <version>                  # Win
yarn upload-release --version <version> --platform linux  # Linux
# 或加 --skip-existing 跑第二次时跳过已传
yarn generate-manifest --version <version> --sign --upload --skip-existing
```

`yarn generate-manifest` 会扫描 `release/<version>/` 自动生成 per-target + OS-keyed 的 `latest-*.json`,minisign 签名后上传到 S3 + channel 根。**生产发版必加 `--sign`**(未签名 manifest 客户端拒绝更新)。

### 项目路径约束(重要)

WSL2 + 项目路径**必须是真 NTFS**——不能放在 `psf` 投影 FS、OneDrive 按需同步、共享文件夹、容器映射目录。`yarn install` 在 workspace symlink 阶段会 `EISDIR` 失败(reparse point 不可用,Developer Mode 也救不了)。`C:\Users\devuser\Projects\clawdao` 是合规的。

### 失败排查(WSL2)

- **WSL2 build 找不到 vite** → NTFS 不能存 POSIX symlink,yarn 的 bin shim 是 0 字节。`yarn build:linux` 入口已自动调 `apps/desktop/scripts/ci/fix-wsl2-ntfs-symlinks.sh` 修。
- **`failed to run custom build command for alsa-sys`** → `sudo apt install -y libasound2-dev`(vm-bootstrap.sh 已加)。
- **`GNU tar 1.35 不支持 zip`** → `setup-embedded-services.cjs` 已加 unzip fallback,apt 装 `unzip`。
- **Cargo.lock v4 解析失败** → WSL2 apt rustc 1.75 太老,装 rustup nightly。
- 完整 10 条 gotchas 见 [AGENTS.md](../../../AGENTS.md) 的 `#### v1.0.24 WSL2+NTFS gotchas` 段。

> **不需要 WSL2？** 想要一条「Mac / Windows / Linux 通吃、不绑 NTFS」的 Linux 打包路径，见 [§13 Docker 容器方式](#13-linux-打包--docker-容器方式跨平台通用)。

---

## 5. 主要方式: `yarn build`

任何平台,任何人,跑 `yarn build` 即可——自动检测 host 平台 + 架构,产物统一落点到 `release/<version>/`。

| Host 平台 | `yarn build` 行为 | 产物落点 |
|----------|------------------|---------|
| **macOS** | 自动 arm64 + x64 + universal 三个 arch | `release/<version>/` |
| **macOS(公证)** | `yarn build --notarization` 附加签名 + 公证 | `release/<version>/` |
| **Windows** | 自动 host arch(aarch64 host 默认打 x64) | `release/<version>/` |
| **Linux** | 自动 host arch | `release/<version>/` |

### 内部流水线

`yarn build` 内部按顺序跑:

```
preflight (check-build-env.mjs)
  ↓
yarn install
  ↓
yarn build:shared              ← 跨 package 共用代码
  ↓
apps/desktop:build             ← tsc + vite build → apps/desktop/dist
  ↓
beforeBuildCommand             ← 注入 S3 endpoint + 装 bun + 跑 embedded services setup
  ↓
tauri build --bundles <host>   ← Rust 编译 + 平台打包
  ↓
consolidate-bundles.mjs        ← 把 target/<triple>/release/bundle/* 拍平到 release/<version>/
```

`tauri.conf.json` 的 `bundle.createUpdaterArtifacts: true` 会让 Tauri 额外生成 `.app.tar.gz` + `.app.tar.gz.sig`(macOS 应用内自动更新用,与 `.dmg` 并存)。

### Mac vs Windows / Linux:产物路径不一样

| Host | `tauri build` 怎么调 | 原始产物路径 | consolidate 找不找得到 |
|------|---------------------|------------|---------------------|
| **macOS** | `tauri build --target <triple>` (3 个 arch,走 `build-mac.mjs`) | `target/aarch64-apple-darwin/release/bundle/`<br>`target/x86_64-apple-darwin/release/bundle/`<br>`target/universal-apple-darwin/release/bundle/` | ✓ 每 arch 都认 |
| **Windows** | `tauri build` (无 `--target`,由 `build-desktop.mjs` 直接调) | `target/release/bundle/` (无 triple 段) | ✓ 通过 `process.platform` 推断为 `x86_64-pc-windows-msvc` |
| **Linux** | `tauri build` (无 `--target`) | `target/release/bundle/` (无 triple 段) | ✓ 通过 `process.platform` 推断为 `x86_64-unknown-linux-gnu` |

> **关键约束**:Windows / Linux 上 `yarn build` **必须**走 `tauri build`(无 `--target`)。consolidate-bundles.mjs 用 `process.platform` 反推 host triple,把 `target/release/bundle/` 当成那个 triple 的产物。如果改成 `tauri build --target <triple>`,产物会落到 `target/<triple>/release/bundle/`,consolidate 仍然认。
>
> 历史上(2026-08 之前)consolidate **只认**带 triple 段的 `target/<triple>/release/bundle/`,Windows / Linux 走默认 arch 时直接报 "No built triples found" → `release/<version>/` 留空 → `upload-release.mjs` fallback 扫 `target/release/bundle/` → 残留的旧版 installer 被误传成当前版本(1.0.26 → 1.0.27 串版事故就是这个原因)。v1.0.27 修复:
>
> 1. `consolidate-bundles.mjs` 加默认 arch 检测 + 文件名版本校验
> 2. `upload-release.mjs` 去掉 `target/release/bundle/` 的隐式 fallback,加严格版本校验(扫到的 installer 文件名里版本号必须等于 `--version`,不匹配立即报错退出 1)

> ⚠ Tauri 不能跨平台编译。Mac 主机跑 `yarn build` 只能得 Mac 产物,要 `.msi` / `.deb` / `.AppImage` 必须在 Windows / Linux host 上各跑一次。实际日常场景见 [§4](#4-win--linux-跨平台从-powershell)。

---

## 6. 备选命令

`yarn build` 是**主要 / 推荐**的使用方式,跨平台一致、自动检测。下表是备选命令,适用于只想打某个特定平台 / 架构 / 不想走 host 检测的场景:

| 平台 | 命令 | 说明 |
|------|------|------|
| macOS | `yarn build:mac[:arm64\|:x64\|:universal]` | 单 arch build(默认 host arch) |
| Windows | `yarn build:win[:x64\|:arm64]` | 单 arch build(默认 x64) |
| Linux | `yarn build:linux[:x64\|:arm64]` | 单 arch build(默认 x64) |
| 任何 | `yarn build:ci` | = `yarn build`(直接调 `build-desktop.mjs`) |
| 任何 | `yarn build:desktop` | = 先 `yarn build:shared` 再 `apps/desktop build`(前端编译,**不是 Tauri 打包**) |
| 任意 wrapper | `yarn build:mac:arm64 --notarization` | 走 `build-mac.mjs --arch arm64 --notarization` |

---

## 7. macOS 代码签名与公证

公证(发版必须,本地开发不需要):

```bash
# 1. .env.production.local 配好 Apple 凭据
# 2. 跑(自动 arm64+x64+universal 都签 + 公证)
yarn build --notarization
```

或者单 arch 走 build-mac.mjs wrapper:

```bash
yarn build:mac:universal --notarization
# 任意 arch 都行
yarn build:mac:arm64 --notarization
```

**公证流程**:`build-mac.mjs` 启动时按 Next.js 优先级读 `.env.*`,spawn 公证子进程时透传 env。流程:

```
解码 MACOS_CERT_P12 → 临时 keychain → 清理 .bun-tmp/ 缓存
  → inside-out 签名(先 nested .node/.dylib + agent-server/bin 里的 Mach-O,再外层 .app)
    —— 每一处 codesign 都带 --options runtime + --entitlements entitlements.plist
  → 用「.app + /Applications 符号链接」staging 目录重建 .dmg
  → xcrun notarytool submit → stapler staple
  → spctl --assess + codesign --verify 验证 → 清理 keychain
```

### 公证产物 vs `yarn build` 产物 —— release 包「启动崩溃 + dmg 没有拖拽界面」(v1.0.25 踩坑)

`yarn release` 与 `yarn build` 在 Mac 上走**同一套 build**,唯一差异是 release 多传 `--notarization` → `notarize-macos.sh`。2026-07-30 排查的 1.0.25 release 包,两个症状都出在这一步。

**症状 1:安装后启动即崩溃 / 永久卡在启动**

- **原因**:notarize 脚本对 .app 和内嵌 bun/python 强制签 hardened runtime(`--options runtime`),但没传 `--entitlements`。
- **机制**:hardened runtime 默认拒绝 MAP_JIT / RWX 可执行内存分配;app 内嵌的 `agent-server/bin/bun` 是 JS runtime,第一行 JS 就需要可执行内存 → `Ran out of executable memory while allocating 128 bytes`(exit 133)→ 总线起不来,Rust bootstrap 在 `didFinishLaunching` 里永久等待。
- **为什么 `yarn build` 的包没事**:本地 build 是 adhoc 签名,没有 hardened runtime,JIT 不受限 —— 同一个二进制,不公证能跑、公证后挂。
- **修复(已落地)**:
  - `apps/desktop/src-tauri/entitlements.plist`:`allow-jit` + `allow-unsigned-executable-memory` + `disable-library-validation`
  - `tauri.conf.json` `bundle.macOS.entitlements` 指向它(tauri build 签名时应用)
  - `notarize-macos.sh` Step 3.5(nested)+ Step 4(外层)的 codesign 全部带 `--entitlements`
- **关键认知**:entitlements **按可执行文件生效**。bun 作为独立子进程运行,它自己的签名必须携带 JIT 权限,只给外层 .app 加没用。而且 `codesign --force` 重签时**不传 `--entitlements` 会把已有 entitlements 剥掉** —— 即使 tauri build 签对了,notarize 重签也会弄丢,所以两处都必须显式传。
- **快速验证**(不需要证书,adhoc 签名即可复现机制):

  ```bash
  codesign --force --options runtime --timestamp=none --sign - /path/to/bun
  /path/to/bun -e 'console.log(1+1)'   # 无 entitlements → exit 133
  codesign --force --options runtime --timestamp=none \
    --entitlements apps/desktop/src-tauri/entitlements.plist --sign - /path/to/bun
  /path/to/bun -e 'console.log(1+1)'   # → 正常输出 2
  ```

**症状 2:dmg 打开只有一个孤零零的 .app(没有「拖拽到应用软件」界面)**

- **原因**:Step 4 重签后 .dmg 内容过期,Step 4.5 用裸 `hdiutil create -srcfolder <app>` 重建,丢了 Tauri `bundle_dmg.sh` 原版布局里的 `Applications` 符号链接。
- **修复(已落地)**:重建前先建 staging 目录 —— `ditto` 拷 .app(保签名)+ `ln -s /Applications`,再 `hdiutil create -srcfolder <staging>`。挂载后即恢复标准拖拽安装界面(背景图 / 图标位置仍从简,可后续再补)。

**诊断命令**(确认某个已发布的包有没有中招):

```bash
codesign -d -vvv /Volumes/ClawDao/ClawDao.app 2>&1 | grep flags
# flags=0x10000(runtime) → 带 hardened runtime,继续查 entitlements
codesign -d --entitlements :- \
  /Volumes/ClawDao/ClawDao.app/Contents/Resources/embedded/agent-server/bin/bun
# 无输出 = 没有 entitlements = 必挂
```

失败时脚本打印 `submission-id`:

```bash
xcrun notarytool log <submission-id> --keychain-profile notary-profile
```

需要的 Apple 凭据见 [§2 Apple 公证凭据](#apple-公证凭据写入-envproductionlocalgitignore保护)。

---

## 8. 自动更新机制

桌面端使用 `tauri-plugin-updater`(Tauri 2 官方插件),签名 **minisign + Ed25519**。

### 工作原理

1. 应用启动时拉取 `https://s3.limschain.com/clawdao/latest-{target}.json`(按 platform 路由到对应 triple)
2. 客户端用 `tauri.conf.json` 内嵌的公钥验签
3. 验签通过后比对 `version` 与本地版本,发现新版本则提示用户**下载**
4. 下载完成后提示用户**重启**或稍后安装

详细 manifest URL 解析规则见 `apps/desktop/scripts/lib/inject-update-endpoint.mjs`。

⭐ **第 1 步拉的那份是「根 manifest」—— 它的内容决定了「谁会收到更新」**：

| 根 manifest 指向 | 客户端行为 |
|---|---|
| 上一次全量提升的版本 | 老客户端（无控制面）稳定在这个版本 |
| 刚发版但**未**提升的版本 | **没有客户端**会拿到（发版 ≠ 全量） |
| 被 `yarn deprecate-release` 回退过的版本 | 回滚生效，老客户端回到上一 good 版本 |

⇒ 想让一批用户拿到新版，有两条路：
① **控制面**（ddn-hub 灰度）：新客户端查 `GET /api/v1/product/updates/resolve`，
   按 CID / 比例裁决拿「每版本 manifest」的 URL；
② **数据面**（本仓 CLI）：`yarn promote-release --version X.Y.Z` 提升根 manifest
   ⇒ **所有**客户端（含老版本）都拿到。

详见 `docs/plans/v1/v1.0.37/161-auto-update-publish-gate-and-canary-rollout.md`。

### 关键架构决策(踩坑后沉淀)

这部分是实际发布时踩过的坑,每个都不显眼但都会让自动更新炸。**改任一项前先理解依赖链**。

#### 1. `tauri.conf.json` 是 source of truth(**不要 `.original` 备份**)

`scripts/lib/inject-update-endpoint.mjs` 直接读 `tauri.conf.json`,就地替换 `{{CLAWDAO_UPDATE_*}}` 占位符,**所有其他字段原样保留**。占位符本身要 commit 进 git(占位符会被解析,resolved URL 不进 git),这样 env 变了能 re-inject,但 dev 加的字段不被覆盖。

#### 2. `bundle.createUpdaterArtifacts: true` 是 in-app update 的硬开关

不设这个 → Tauri 不生成 `.app.tar.gz` / `.app.tar.gz.sig` → manifest url 即使指对了也是 404。

#### 3. macOS 必须同时打两份 artifact

Tauri 2 runtime updater **只能处理 gzip 流**:

- `.dmg` 是手动 / 首次安装用(Finder 拖到 Applications)
- `.app.tar.gz` 是应用内自动更新用(Tauri 内部 gunzip + 替换)

manifest 的 `url` 字段必须指 `.app.tar.gz`,**不能**指 `.dmg`(否则报 "invalid gzip header")。

#### 4. `bundle.resources` 列出每个 embedded service

`tauri.conf.json` 现在只需要:

```json
"resources": {
  "resources/embedded/agent-server": "embedded/agent-server"
}
```

每个 `embedded/<name>/` 自带 `manifest.json`,描述 runtime、entry 脚本、healthcheck。`scripts/ci/setup-embedded-services.cjs` 自动发现并处理所有 service——加新 service 只需要「新建目录 + 放 manifest + 放 src/」,不用改 `tauri.conf.json`。

漏一个 → Rust 端 `services::service_loader::discover_bundled_services` 返回空 → sidecar 启不起来 → 服务监控页 "异常"。

#### 5. `beforeBuildCommand` 跑统一的 setup 脚本

```json
"beforeBuildCommand": "yarn build && yarn workspace @clawdao/desktop run setup:embedded && yarn workspace @clawdao/desktop run release:inject-endpoint"
```

统一的 setup 脚本会迭代 `resources/embedded/*/manifest.json`,下载 Bun、拷贝源码、跑 `bun install --production`。顺序很重要:`setup-embedded-services.cjs` 必须在 `tauri build` 之前跑完。

#### 6. `consolidate-bundles.mjs` 必须把 `.app.tar.gz` 拍平到 `release/<version>/` 根

Tauri CLI 把 `ClawDao.app.tar.gz` 放在 `target/<triple>/release/bundle/macos/`;consolidate-bundles 默认把整个 `macos/` 复制到 `release/<version>/<arch>/`。但 `.app.tar.gz` **不是给人装的**,是 Tauri updater 拉取的——它对应 S3 路径 `<base>/<version>/ClawDao.app.tar.gz`(不带 arch 前缀)。所以 `.app.tar.gz` 必须**拍平**到 `release/<version>/ClawDao.app.tar.gz`,manifest 才能找到它,upload-release 才能扫到它。当前实现见 `scripts/ci/consolidate-bundles.mjs` 的 `copyUnpackedApp`。

#### 7. Tauri 2.10~2.11 + 空密码 key 有已知 bug

Tauri CLI 用 `rust-minisign` crate,对**空密码**的 minisign key 解析有 bug:强行走"decrypt"分支弹密码。fix:私钥必须用真密码加密。**必须**配 `UPDATER_KEY_PASSWORD` 环境变量。

#### 8. `TAURI_SIGNING_PRIVATE_KEY` 是 base64(但 minisign CLI 读 raw key text)

- `tauri build`:env 传 base64 → Tauri 自己 decode ✓
- `yarn generate-manifest --sign`:env **base64-decode 一次**再写给 `minisign -s` ✓

不 decode 直接传给 minisign → "Error while loading the secret key file"。

#### 9. `tauri.conf.json.original` 已退役

不再使用。当前 source of truth = `tauri.conf.json` 本身(见第 1 条)。

---

## 9. 发布脚本参考

发布脚本通过 `apps/desktop/scripts/lib/load-env.mjs` 加载配置,按 `NODE_ENV` 决定优先级:

| 模式 | 优先级(从高到低) |
|------|-------------------|
| **development**(本地 MinIO) | `.env.local` → `.env.development.local` → `.env.development` → `.env` |
| **production**(CI / 生产) | `.env.local` → `.env.production.local` → `.env.production` → `.env` |

| 命令 | 用途 |
|------|------|
| `yarn sync-version` | 把根 `package.json` 的 version 同步到 `apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`(**每次发版前必跑**) |
| `yarn upload-release` | 把 `release/<version>/` 下的产物上传到 S3。`--platform` 可选——不传则从 `process.platform` 自动检测。`--keep-versions N` 默认 3,上传前自动清理主镜像旧版本目录(只对主镜像生效,fallback 不动);`N=0` 关掉;`--dry-run` 只打印不删。详见 §9.1 |
| `yarn generate-manifest` | 生成 Tauri 2 的 `latest-{target}.json` manifest。manifest 的 `url` 字段指向 `.app.tar.gz`(**不是** `.dmg`)。**生产环境发版必须加 `--sign`**(未签名的 manifest 客户端会报 `Invalid encoding in minisign data` 并拒绝安装)。本地 MinIO 调试可以省略 `--sign`。加 `--skip-existing` 走增量模式:S3 上已存在的 manifest JSON 不会重新上传(适合多 host runner 各自 build 后分头上传)。⭐ plan 161 §6.1:**只上传「每版本 manifest」**;根 manifest **默认不上传**(加 `--promote` 才提升) |
| `yarn release:manifest` | = `yarn generate-manifest --skip-existing` 的简写 |
| `yarn promote-release` | ⭐ **提升根 manifest**(全量放量):把 `<prefix>/<version>/latest-<target>.json` **复制**到 `<prefix>/latest-<target>.json`(所有 S3 镜像)。**不需要** minisign 私钥(只是复制)。`--targets a,b` 只提升部分平台;`--dry-run` 只看会做什么。退出码 0/1/2/3/4 —— 详见 §2 步骤 7 |
| `yarn deprecate-release` | 紧急回滚:把 channel 根 manifest 覆盖为上一个 good 版本,并标记 bad 版本对象为 deprecated |

辅助命令:
- `yarn release:verify-endpoint` — 打印当前 env 解析出的端点 URL

辅助脚本(`apps/desktop/scripts/lib/`):
- `inject-update-endpoint.mjs` — 把 `{{CLAWDAO_UPDATE_*}}` 占位符注入 `tauri.conf.json`
- `ci/load-updater-key.mjs` — CI 内部:从 `UPDATER_KEY_B64` 解码出 `TAURI_SIGNING_PRIVATE_KEY`

### 9.1 `yarn upload-release --keep-versions N`: 自动保留窗口

**触发的问题**:MinIO 后端报 `Storage backend has reached its minimum free drive threshold` 时上传整次 abort —— ddn-hub bucket 没空间,`.dmg` / `.app.tar.gz` / `.sig` 全堆着,主力站硬性失败(上传脚本 v1.0.30+ 多镜像策略)。

**做法**:传产物到主镜像之前,扫 `<prefix>/<X.Y.Z>/` 形式的版本目录,semver 倒序,**保留 N 个最新**(含本次要传的版本,永不删),其余整个目录(含 `.sig`、per-version manifest、SHA256SUMS)递归删光。`N=0` 完全关掉。

> ⚠️ **2026-11-13 更新**：多镜像**失败策略**已改成「**所有**镜像都没成功才中止」
> （主力 = 免费自建站，每月有 1~2 天挂 ⇒ 「主力失败就中止」会让备份白设）。
> 主力空间不足 ⇒ 只落备份站并**告警**，不再整体 abort。

**参数**:

| 值 | 行为 |
|---|---|
| `--keep-versions 3`(默认) | 保留最新 3 个版本,删更老的 |
| `--keep-versions N` | 保留最新 N 个 |
| `--keep-versions 0` | 关掉(纯手动清理,靠 `mc` / MinIO console) |

**作用域**:

- **只清理主镜像** —— `s3Clients[0]`(默认 `ddn-hub`)。fallback 镜像(GitHub Pages 等)有自己的保留策略,不动。
- **只识别 `<prefix>/<X.Y.Z>/`** —— `archive/`、`latest/`、`beta/` 之类非版本目录忽略。
- **不删根 manifest** —— `<prefix>/latest-*.json` 和 `SHA256SUMS-*.txt` 在 `<prefix>/` 根,不在版本目录下,不动。
- **本次要传的版本号永不删** —— 即使它落不进 keep 窗口,也排除在删除集外。
- **semver 排序** —— `1.0.10 > 1.0.9`,`1.0.0 > 1.0.0-beta`(release 在对应 pre-release 之后)。

**dry-run**:`--dry-run` 会列出「将删哪些版本 / 多少对象」但不执行,CI 流水线可以先跑一次看输出。

```bash
yarn upload-release --platform mac --version 1.0.31 --dry-run --keep-versions 3
# [prune] ddn-hub: 6 version(s) present, keep=3, will delete 3:
#   - 1.0.27
#   - 1.0.28
#   - 1.0.29
# [prune] (dry-run, no deletion performed)
```

**Trade-off**:**被删的版本不能 `yarn deprecate-release --to <old>` 回滚** —— 因为 per-version manifest(`<prefix>/<old>/latest-<target>.json`)跟着目录一起没了,deprecate-release 找不到回滚源。靠 rollback 的版本调大 `--keep-versions`(比如 5 / 10),或者直接 `0` 全手动管。fallback 镜像(GH Pages)完全不动,本地 `release/<old>/` 也保留 —— 真要回滚,可以从 fallback mirror 拉产物本地重传。

**为什么不做"存储满自动 retry + 清理"**:识别 MinIO 错误码 + 自动重试 + 清理竞态保护,复杂度换不回收益。预防式覆盖同一需求,而且 `yarn release:verify` 也会跑 build pipeline preflight,问题暴露得更早。

---

## 10. 环境变量

| 变量 | 必需 | 模式 | 说明 |
|------|------|------|------|
| `CLAWDAO_UPDATE_MIRRORS` | 是 | 全部 | **客户端端点清单**（逗号分隔，顺序 = Tauri 2 的尝试顺序）。主 = `https://s3.limschain.com/clawdao`（七牛云绑定域名，**桶名不在路径里**）；第一备选 = `https://s3.ddn.net/ddn-hub/clawdao`（自建 MinIO，仍在用；path-style，**桶名在路径里**）；末位兜底 = `https://clawdao.github.io/clawdao-releases`（GitHub Pages，独立基础设施；清单在**仓库根**，没有 `clawdao/` 这一层） |
| `CLAWDAO_UPDATE_BASE_URL` | 否 | 全部 | 旧变量（单端点），会被自动追加内置兜底；**新代码用 `CLAWDAO_UPDATE_MIRRORS`** |
| `CLAWDAO_UPDATE_URL` | 是 | 发布 | 主镜像的**公共读基址**（产物下载 URL 前缀），默认 `https://s3.limschain.com`。⚠️ **不是** `CLAWDAO_UPDATE_BASE_URL` |
| `CLAWDAO_S3_MIRRORS_JSON` | 是 | 发布 | **S3 发布拓扑**（JSON 数组，每个 S3 镜像一份；GitHub Pages 不是 S3 镜像，不写在这里）。字段：`label` / `endpoint`（S3 API 上传地址）/ `bucket` / `prefix` / `publicBaseUrl`（公共读基址）/ `accessKeyIdEnv` / `secretAccessKeyEnv`（**用环境变量名引用密钥，密钥不进仓库**） |
| `CLAWDAO_AWS_ACCESS_KEY_ID` | 是* | 发布 | S3 访问 key(fallback `AWS_ACCESS_KEY_ID`)；**仅用于没声明 `accessKeyIdEnv` 的镜像** |
| `CLAWDAO_AWS_SECRET_ACCESS_KEY` | 是* | 发布 | S3 secret(fallback `AWS_SECRET_ACCESS_KEY`) |
| `CLAWDAO_QINIU_ACCESS_KEY_ID` | 是* | 发布 | 七牛云 AK（**唯一的 S3 发布镜像**）；**没配 ⇒ 该镜像被跳过并打印告警**，没有任何 S3 镜像拿到产物时发布**中止** |
| `CLAWDAO_QINIU_SECRET_ACCESS_KEY` | 是* | 发布 | 七牛云 SK（**唯一的 S3 发布镜像**） |
| `CLAWDAO_S3_REGION` | 否 | 发布 | S3 region,默认 `cn-north-1`（七牛云桶 `ddn-hub` 的真实区域；填错会报 `IncorrectRegion`） |
| `CLAWDAO_S3_BUCKET` | 否 | 发布 | S3 bucket,默认 `ddn-hub` |
| `CLAWDAO_S3_PREFIX` | 否 | 发布 | 对象前缀,默认 `clawdao` |
| `CLAWDAO_S3_ENDPOINT` | 否 | 发布 | 单镜像回退用的 S3 API 端点；⚠️ **上传地址 ≠ 下载地址**（七牛云上传走 `s3-cn-north-1.qiniucs.com`（桶的真实区域 = cn-north-1，2026-11-13 探针实测），下载走绑定域名 `s3.limschain.com`） |
| `TAURI_SIGNING_PRIVATE_KEY` | 是 | 全部 | minisign 私钥内容(CI 内部从 `UPDATER_KEY_B64` 解出) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | **是** | 全部 | 私钥 passphrase(Tauri 2.10~2.11 对空密码 key 有 bug) |
| `UPDATER_KEY_B64` | 是 | CI | base64 私钥(GitLab CI/CD Variable) |
| `UPDATER_KEY_PASSWORD` | **是** | CI | 私钥 passphrase(GitLab CI/CD Variable) |
| `APPLE_ID` | 是 | macOS CI | Apple Developer email |
| `APPLE_APP_SPECIFIC_PASSWORD` | 是 | macOS CI | App-specific password |
| `APPLE_TEAM_ID` | 是 | macOS CI | 10 字符 Team ID |
| `MACOS_CERT_P12` | 是 | macOS CI | `.p12` base64 |
| `MACOS_CERT_PASSWORD` | 是 | macOS CI | `.p12` passphrase |
| `KEYCHAIN_PASSWORD` | 是 | macOS CI | 临时 keychain 密码 |

`*` 仅发布脚本需要,构建不需要。

---

## 11. 密钥管理

Tauri 2 updater 用 minisign + Ed25519 验签。**公钥已 commit** 在 `apps/desktop/src-tauri/updater_key.pub`(同时内嵌在 `tauri.conf.json` 的 `plugins.updater.pubkey` 字段)。**私钥** `updater_key` 永不入 git,CI 通过 `UPDATER_KEY_B64` 注入。

完整 SOP 见 [docs/guides/updater-key-management.md](../updater-key-management.md)。

跨平台脚本:

```bash
yarn updater:generate-key   # 首次 / 轮换
yarn updater:encode-key     # 私钥 → base64
yarn updater:verify-key     # 提交 GitLab 前校验
```

### 1. minisign 私钥(manifest 签名)

Tauri 2 在 `tauri build` 阶段检测 `TAURI_SIGNING_PRIVATE_KEY` env,自动给 `latest-*.json` 签名。

**生成新密钥**:

```bash
minisign -G -p apps/desktop/src-tauri/updater_key.pub -s apps/desktop/src-tauri/updater_key
# 输入 passphrase(必须设)
# updater_key.pub 已 commit;updater_key 永不入 git
```

**注入 CI**(GitLab CI/CD Variables,Protected + Masked):

| 变量 | 值 |
|------|---|
| `UPDATER_KEY_B64` | `base64 -i apps/desktop/src-tauri/updater_key` 的输出 |
| `UPDATER_KEY_PASSWORD` | 上面设置的 passphrase |

### 2. Apple 代码签名 + 公证

CI 注入 GitLab CI/CD Variables(同时设 `CLAWDAO_MACOS_NOTARIZE=1`):

| 变量 | 说明 |
|------|------|
| `APPLE_ID` | Apple Developer 账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | appleid.apple.com 生成的 app-specific password |
| `APPLE_TEAM_ID` | 10 字符 Team ID |
| `MACOS_CERT_P12` | `Developer ID Application` .p12 的 base64 编码 |
| `MACOS_CERT_PASSWORD` | .p12 passphrase |
| `KEYCHAIN_PASSWORD` | 临时 keychain 解锁密码(CI 内部使用) |

`apps/desktop/scripts/ci/notarize-macos.sh` 在 `tauri build` 之后运行:
1. 解码 .p12 → 临时文件
2. 创建临时 keychain 并导入证书
3. 重新签名 `.app`(hardened runtime + timestamp)
4. `xcrun notarytool submit` → `stapler staple`
5. `spctl --assess` + `codesign --verify --strict` 验证
6. 清理临时 keychain

失败时脚本打印 `submission-id`:

```bash
xcrun notarytool log <submission-id> --keychain-profile notary-profile
```

### 3. 密钥轮换 SOP

建议每年 1 次(与 Apple Developer ID 续期同步):

1. `minisign -G -p new.pub -s new.key` 生成新密钥对
2. 用 `new.pub` 替换 `apps/desktop/src-tauri/updater_key.pub` 并 commit
3. 把 `new.key` 编码为 base64 → 更新 GitLab `UPDATER_KEY_B64` 变量
4. 旧 `new.key`(base64)保留在 1Password / LastPass 90 天(回滚用),之后删除
5. 通知客户端在下次启动时拉取新 manifest(旧 `pubkey` 不会自动失效——这是 Tauri 2 限制,必要时发版强制升级)

---

## 12. 常见失败与自动化修复(2026-07-25 集中修复)

> **背景**:本次发版集中撞了 6 类历史遗留问题,代码侧已经全部加上**自动检测 + 修复**或**显式跳过并 warn**。这一节是排查手册——遇到列出的报错时直接对号入座,知道它已经修过 / 怎么绕。
>
> 凡是 `yarn build*` / `yarn release` / `yarn release:verify` 入口都会自动路由到这些 fix,**用户不需要判断环境**(WSL2 vs native Linux / Windows + WSL2 vs 纯 Windows)。

### 12.1 `yarn release:verify` 报"node / yarn / rustc / cargo 全未找到"(Windows)

**症状**:

```
━━━ 4. 构建工具 ━━━
  ✗ node 未找到
  ✗ yarn 未找到
  ✗ rustc 未找到
  ✗ cargo 未找到
  ✗ minisign 未找到
```

明明都装在 PATH 上,verify 全报"未找到"。

**根因**:`scripts/verify-release-flow.mjs` 的 `has()` 用 `execSync('command -v <bin>')`。`command` 是 **bash 内置命令**,Windows cmd.exe 没有这个命令,所以 execSync 永远非零退出 → has() 永远返回 false。

**修法**:`scripts/verify-release-flow.mjs:has()` 平台分流——Windows 用 `where`(cmd.exe 内置,PATHEXT 覆盖 .cmd/.bat/.ps1),Unix 继续用 `command -v`。同时改用 `execFileSync` 把 bin 名当 argv 元素传,避免 shell 插值。

```js
// scripts/verify-release-flow.mjs
import { execFileSync } from "node:child_process";
function has(bin) {
  try {
    if (process.platform === "win32") {
      execFileSync("where", [bin], { stdio: "ignore" });
    } else {
      execFileSync("sh", ["-c", `command -v -- ${bin}`], { stdio: "ignore" });
    }
    return true;
  } catch { return false; }
}
```

### 12.2 `bash -n notarize-macos.sh: 找不到 / No such file`(Windows)

**症状**:`yarn release:verify` 在 §1 脚本语法段报:

```
node.exe :   ✗ 语法错误 apps/desktop/scripts/ci/notarize-macos.sh:
              /bin/bash: C:\Users\devuser\Projects\clawdao\apps\desktop\scripts\ci\notarize-macos.sh:
              No such file or directory
```

(或者改完之后报 `C:UsersdevuserProjectsclawdaoappsdesktopscriptscinotarize-macos.sh`——反斜杠被 WSL bash 吞掉,变成 Linux 路径分隔符被拼成一行怪文件名。)

**根因**:Windows 上 `bash` 解析的是 **WSL bash**(`C:\WINDOWS\system32\bash.exe`,GNU bash 5.2.21 aarch64-unknown-linux-gnu),不是 Git Bash。WSL bash 拿 Windows 路径当 Linux 路径看(反斜杠不是分隔符),所以 `bash -n "C:\Users\...\file.sh"` 永远找不到文件。

**修法**:`scripts/verify-release-flow.mjs` 在 Windows 上**直接跳过 bash 语法检查并 warn**(因为 `BASH_SCRIPTS` 唯一条目 `notarize-macos.sh` 是 Mac-only,Windows 永远不跑;且 WSL bash 解码 Windows 路径无解):

```js
if (process.platform === "win32") {
  warn(`${rel} — bash 语法检查在 Windows 上跳过(WSL bash 不解析 Windows 路径;该脚本为 Mac/Linux 专属)`);
  continue;
}
```

如果以后有人加 Windows-runnable 的 .sh 到 BASH_SCRIPTS,改成在 `C:\Program Files\Git\bin\bash.exe` 找 Git Bash。

### 12.3 `Could not resolve: "hono"`(任意平台,前一次 build 中断后)

**症状**:

```
error: Could not resolve: "hono". Maybe you need to "bun install"?
[setup-embedded-services:agent-server] Bun build failed (exit 1); falling back to tsc
[setup-embedded-services:agent-server] FAILED: Failed to compile launcher.ts via tsc fallback: exit null
```

**根因**:`apps/desktop/scripts/ci/setup-embedded-services.cjs:installServiceDeps` 的 cache check 是:

```js
if (!FORCE_SETUP && fs.existsSync(nmPath)) {  // ← 空目录也返回 true
  log(name, `deps/node_modules already present, skipping bun install.`);
  return;
}
```

前一次 `yarn build:ci` 中断后留下 `deps/node_modules/` 空目录(但存在),fs.existsSync 判 true → 跳过 bun install。同时 `<dir>/node_modules` 是一个 17 字节的 stub 文件(之前一次失败的 symlink 留下的 "deps/node_modules" 文本),不是真 junction,Bun/tsc 都没法 resolve 任何 import。

**修法**:新增 `isDepsPopulated(nmPath, deps)` helper,扫 `deps/package.json` 声明的 dep 列表,至少一个 dep 的子目录要存在才算"装好"。

```js
// apps/desktop/scripts/ci/setup-embedded-services.cjs
function isDepsPopulated(nmPath, deps) {
  if (!fs.existsSync(nmPath)) return false;
  try { if (!fs.statSync(nmPath).isDirectory()) return false; } catch { return false; }
  const declared = Object.keys(deps || {});
  if (declared.length === 0) return true;
  for (const dep of declared) {
    if (fs.existsSync(path.join(nmPath, dep))) return true;
  }
  return false;
}
```

`installServiceDeps` 和 `installVendor` 都改用这个 helper,空目录 / 部分安装 / stub 文件 全部会触发重装。

### 12.4 `A public key has been found, but no private key`(Windows / Linux,v1.0.24+)

**症状**:`tauri build` 阶段(已经编译完 Rust,MSI/NSIS 已经打出来之后)报:

```
A public key has been found, but no private key.
Make sure to set `TAURI_SIGNING_PRIVATE_KEY` environment variable.
[build] ERROR: tauri build failed with exit code 1
```

**根因**:`tauri.conf.json` 里 `updater.pubkey` 已经内嵌(客户端验签用),但 Tauri 还要 `TAURI_SIGNING_PRIVATE_KEY` env 来给 `latest-*.json` 签名。`apps/desktop/scripts/ci/load-updater-key.mjs` 负责把 `UPDATER_KEY_B64` 翻成 `TAURI_SIGNING_PRIVATE_KEY`,但**所有 `build-*.mjs` wrapper 必须显式 `import "./load-updater-key.mjs"`**——`load-build-env.mjs` 把 `UPDATER_KEY_B64` 加载进 process.env 了,但没人翻译,`tauri build` 子进程就拿不到。

| Wrapper | `load-build-env` import | `load-updater-key` import | 状态 |
|---|---|---|---|
| `build-mac.mjs:50/65` | ✓ | ✓ | OK |
| `build-desktop.mjs:46/59` | ✓ | ✓ | OK |
| `build-win.mjs` | ✓(本节修复) | ✓(本节修复) | **本节修复** |
| `build-linux.mjs` | ✓(本节修复) | ✓(本节修复) | **本节修复** |
| `build-linux-vm.mjs` | ✓(本节修复) | ✓(本节修复) | **本节修复** |

任何 `build-*.mjs` 漏 import 都会在 cargo 编译完成后(~30 秒)才炸,这个时间窗对增量构建尤其痛。

**第二道防线 — `package.json` 直接绕开 wrapper 的命令**:`apps/desktop/package.json` 里 `build:win` / `build:linux` 之前是 `yarn tauri build ...` 直接调,完全绕开 wrapper,既不翻译 env 也不 consolidate。已统一改成走 wrapper:

```diff
-    "build:linux": "yarn tauri build",
-    "build:win":   "yarn tauri build --bundles nsis",
+    "build:linux": "node scripts/ci/build-linux.mjs",
+    "build:win":   "node scripts/ci/build-win.mjs",
```

`build:mac` 早就走 wrapper 了,这是补齐另外两个平台。

**修法**(新加 wrapper / 复刻模板时):

每个 `apps/desktop/scripts/ci/build-*.mjs` 在 import 段按顺序加两行(在 spawn `yarn tauri build` 之前):

```js
import "./load-build-env.mjs";
// 把 UPDATER_KEY_B64 → TAURI_SIGNING_PRIVATE_KEY (同 UPDATER_KEY_PASSWORD
// → TAURI_SIGNING_PRIVATE_KEY_PASSWORD),否则 tauri build 看到 pubkey 但
// 找不到私钥就 abort。重复 import 是幂等的(同进程内 main() 检测到
// TAURI_SIGNING_PRIVATE_KEY 已设就 early-return)。
import "./load-updater-key.mjs";
```

### 12.5 `syntax error near unexpected token $'{\r'`(WSL2)

**症状**:`yarn release:verify` 在 WSL2 里跑(通过 `wsl -e bash` 或直接在 WSL bash 里)报:

```
✗ 语法错误 apps/desktop/scripts/ci/notarize-macos.sh:
  /mnt/c/Users/devuser/Projects/clawdao/apps/desktop/scripts/ci/notarize-macos.sh:
  line 71: syntax error near unexpected token `$'{\r''
```

**根因**:3 个 .sh 文件在 Windows 端**被检出为 CRLF**(`C:\Program Files\Git\etc\gitconfig` 系统级 `core.autocrlf=true`,checkout 时把 LF → CRLF),WSL2 走 9P 读这些文件时拿到的是带 `\r` 的字节,bash on Linux 解析到 `$'\r'` 报错。

涉及 3 个文件:
- `apps/desktop/scripts/ci/notarize-macos.sh`(401 行 CRLF)
- `apps/desktop/scripts/ci/setup-bun-from-cache.sh`(302 行 CRLF)
- `scripts/check-v1027-cleanup.sh`(228 行 CRLF)

**修法**(一次性 + 预防性):

```bash
# 一次性:把 3 个文件转 LF(UTF-8 no BOM 保留,因为文件有中文注释)
# (PowerShell 端:[System.IO.File]::WriteAllText($p, $content -replace "`r`n", "`n", (UTF-8 no BOM)))

# 预防性:仓库根加 .gitattributes
# *.sh        text eol=lf
# *.bash      text eol=lf
# apps/desktop/scripts/ci/*.sh   text eol=lf
# scripts/check-v1027-cleanup.sh text eol=lf

# 同步 index:
git add .gitattributes
git add --renormalize apps/desktop/scripts/ci/notarize-macos.sh \
  apps/desktop/scripts/ci/setup-bun-from-cache.sh \
  scripts/check-v1027-cleanup.sh
```

下次不管谁在哪改 .sh,checkout 出来都是 LF,不会再撞。

### 12.6 WSL2 + 项目在 /mnt/c 的全套 build 失败(WSL2)

**症状**(WSL2 bash 里跑 `yarn build:linux` / `yarn build` / `yarn release --platform linux`,项目在 `/mnt/c/Users/.../clawdao`):

```
[setup-embedded-services:agent-server] bun install --production openclaw -> ...
error: An unknown error occurred (Unexpected)
[setup-embedded-services:agent-server] WARN: vendors[openclaw] install failed

error: failed to parse lock file at: /mnt/c/Users/devuser/Projects/clawdao/apps/desktop/src-tauri/Cargo.lock

Caused by:
  lock file version 4 requires `-Znext-lockfile-bump`
failed to build app: failed to build app
```

加上 `yarn release:verify` 里 `✗ minisign 未找到`(WSL2 apt 装过但 verify 假阳是另一回事;还有 native install 缺 minisign 的情况)。

**根因**(4 个独立 gotcha,见 [AGENTS.md §v1.0.24+ WSL2+NTFS gotchas](../../../AGENTS.md)):

| # | gotcha | 现象 |
|---|--------|------|
| 1 | NTFS 不支持 POSIX symlink | `yarn install` 在 workspace 上 EIO / `node_modules/.bin/<tool>` 0 字节 |
| 1+4 | /mnt/c 上的 npm 走 registry 触发 WSL2→npmjs.com TLS reset | `bun install openclaw` 报 "Unexpected" |
| 6 | WSL2 apt rustc 1.75 不认 v4 lockfile(Windows 主机 rustc 1.97 写的) | `lock file version 4 requires -Znext-lockfile-bump` |
| (新) | `vm-bootstrap.sh` 没装 minisign / rsync | minisign 缺 / wrapper 没法 rsync stage |
| (新) | Windows 端 nvm4w 的 `yarn` 在 WSL2 PATH 上排第一,把脚本丢回 Windows node 跑或经 9P 解析路径,绕开 JS 层的 WSL2 guard | build 跑在 /mnt/c/ 原路径上,没 stage |

**修法**(两层防御,用户不感知):

**第一层(最外层 — `scripts/local-build-and-release.cjs` 步骤 1.5)**:
- `preStageForWSL2()` 在 `yarn build` 之前就检测 WSL2 + /mnt/c
- 命中就 `rsync -a --delete` 到 `~/projects/clawdao-linux-build`(ext4)
- **rsync 排除 `node_modules`**(workspace symlinks 跨 9P 会断),所以接着跑一次 `yarn install` 在 staging dir 把依赖装齐(yarn 缓存命中时几秒,冷缓存 30-60 秒)
- **再调 `vm-bootstrap.sh`** 装齐工具链:Cargo.lock 是 v4 + apt rustc < 1.85 → rustup nightly;minisign 缺 → apt install;rsync 缺 → apt install。vm-bootstrap 幂等,工具齐时秒过
- 步骤 2 `yarn build` 直接在 staging dir 跑(`cwd: BUILD_CWD`),cargo / bun / yarn workspace symlink 全部在 ext4 上工作
- 步骤 2.5 rsync 产物(`target/release/bundle/` + `release/`)回原 repo
- 步骤 3/4(upload + manifest)从原 repo 找产物,行为不变
- 这层在 `yarn build` 之前,**最外层路由**,任何下游 yarn/node 路径怪问题都绕不过去

**第二层(JS 入口 — `apps/desktop/scripts/ci/build-desktop.mjs` 入口 guard + `build-linux-vm.mjs` wrapper)**:
- 入口 guard 检测 WSL2 + shared FS → re-exec 到 wrapper
- wrapper 检测工具缺(minisign / rustup nightly / **Linux 端 node 不是 ELF 二进制**)
- 缺就调 `scripts/lib/vm-bootstrap.sh`(apt + rustup + nvm + minisign + rsync)
- 跑 `yarn install` + `yarn tauri build` + `consolidate-bundles.mjs`
- rsync 产物回原 repo

**支持层**:
- `scripts/lib/vm-bootstrap.sh` apt 列表补 `minisign` + `rsync`
- `package.json` 加 `"build:linux:vm": "node apps/desktop/scripts/ci/build-linux-vm.mjs"`(直调 wrapper,调试用)
- `CLAWDAO_BUILD_LINUX_NO_VM=1` 强制旁路 wrapper(WSL2 /mnt/c 上故意复现老 bug 用)
- `package.json` root `build:linux` 不动(还在用 `yarn workspace @clawdao/desktop run build:linux`,走原始链路;遇到 WSL2 共享 FS 时由上层 pre-stage 解决)

**为什么需要两层**:

`build-desktop.mjs` 的入口 guard 在 2026-07-25 第一次发版时已经写好了,但实际跑 `yarn release` 时发现它**没被触发**。原因:WSL2 bash 的 PATH 把 Windows 端 nvm4w 的 `yarn`(`/mnt/c/Users/devuser/AppData/Local/nvm/v24.18.0/.../yarn`)排在了 Linux 端 yarn 前面,这个 Windows yarn 是个 JavaScript 文件被 Linux nvm node 跑,路径解析跨越 9P,`import.meta.url` 拿到的不是 POSIX 路径,guard 的 `isOnSharedFS_()` 检查就 miss 了。结果 build 跑回了原始 /mnt/c 路径,撞 gotcha #1+4+6。

第二层(pre-stage)直接在 `local-build-and-release.cjs` 跑 `yarn build` 之前把项目搬到 native FS,根本不让 yarn build 在 /mnt/c 上跑。第一层(wrapper)作为兜底,在用户直接调 `yarn build:linux:vm` 时也能工作。

**用户在 WSL2 的体验**:

```bash
# 第一次(冷启动,装工具)
cd /mnt/c/Users/devuser/Projects/clawdao
yarn release
# → 步骤 1.5: 检测 WSL2 + /mnt/c → rsync 到 ~/projects/clawdao-linux-build + yarn install(staging dir 上装齐 workspace 依赖)
# → 步骤 2: yarn build 在 staging dir 跑(ext4 上 yarn workspace symlink OK + bun install OK)
# → wrapper 检测 Linux node 缺(如果有)/rustup nightly 缺 → 调 vm-bootstrap.sh(10 分钟首次装齐)
# → cargo 首次编译(15-20 分钟)
# → 步骤 2.5: 产物 rsync 回 /mnt/c/.../clawdao/target/release/bundle/
# → 步骤 3/4: upload + manifest 从原 repo 找产物,正常

# 之后(热启动,工具已装)
cd /mnt/c/Users/devuser/Projects/clawdao
yarn release
# → 步骤 1.5: rsync (3-5 秒)
# → 步骤 2: yarn build (1-2 分钟,工具齐 + cargo 缓存命中)
# → 步骤 2.5: rsync (秒级)
# → 步骤 3/4: 几秒
```

**断点续跑**(已 stage 过、build 已成功,只想 upload + manifest):

```bash
yarn release --version 1.0.25 --upload-only --skip-verify
# 步骤 1.5: rsync staging(可能毫秒级,没变化)
# 跳过步骤 2 (build)
# 跳过步骤 2.5 (no artifacts to copy yet; 但 1.0.25 artifacts 已经在原 repo)
# 步骤 3: upload
# 步骤 4: manifest
```

**旁路 / 调试**:

```bash
# 想在 WSL2 + /mnt/c 上故意跑老路径(复现 bug 用)
CLAWDAO_BUILD_LINUX_NO_VM=1 yarn build:linux

# 想直接调 wrapper
yarn build:linux:vm

# 确认 staging 在哪
ls -la ~/projects/clawdao-linux-build/   # 或 ~root/projects/...
```

想 verify 不报假阳,先手动 bootstrap 一次:`bash /mnt/c/Users/devuser/Projects/clawdao/scripts/lib/vm-bootstrap.sh`。

---

### 12.7 `bun install --production openclaw` 报 "An unknown error occurred (Unexpected)"(WSL2)

**症状**:`yarn build` → setup-embedded-services 阶段:

```
[setup-embedded-services:agent-server] bun install --production openclaw -> ...
error: An unknown error occurred (Unexpected)
[setup-embedded-services:agent-server] WARN: vendors[openclaw] install failed: ...
```

build 后续会继续但 vendor 缺包,运行时拉不起来。

**根因**:WSL2 的 NIC 对 `registry.npmjs.org` 经常 TLS reset(同 gotcha #4 的 GitHub 现象)。bun install 在解析/下载阶段握手失败,但 bun 的错误信息是通用的 "Unexpected" — 看不出具体原因。

**修法**(`apps/desktop/scripts/ci/setup-embedded-services.cjs:installVendor`):

1. **重试 3 次**,每次失败 sleep 3 秒(短退避,不是网络抖就是真坏)
2. **第 3 次失败时切换到 npmmirror**(`registry.npmmirror.com`),设环境变量 `npm_config_registry=https://registry.npmmirror.com`
3. **3 次全失败才抛错**(把第一次的错误信息带出来),让上游 WARN 能看清原因

```js
const maxAttempts = 3;
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
  const useMirror = attempt === maxAttempts;
  const env = useMirror
    ? { ...baseEnv, npm_config_registry: 'https://registry.npmmirror.com' }
    : baseEnv;
  try {
    execSync(`"${bunPath}" install --production ${spec}`, { ..., env });
    break;
  } catch (e) {
    lastErr = e;
    if (attempt < maxAttempts) execSync('sleep 3', { stdio: 'ignore' });
  }
}
```

npmmirror 是淘宝维护的 npm 镜像,跟 npmjs.org 数据同步(几秒延迟),registry 域名解析稳定。

---

### 12.8 `consolidate-bundles` 报 "No built triples found under target/" 但 `target\<triple>\release\` 里有产物(Windows,2026-07-30)

**症状**:`yarn build:win` 跑完 27 分钟,最后一段是:

```
[consolidate] Version: 1.0.25
[consolidate] Target:  C:\Users\devuser\Projects\clawdao\release\1.0.25
[consolidate] Triples: (none found)
[consolidate] Flags:
[consolidate] No built triples found under target/. Nothing to consolidate.
[consolidate] Hint: run `yarn build` first, or pass --triples <triple1,triple2,...>.
```

但实际上:

```powershell
PS> Test-Path target\x86_64-pc-windows-msvc\release\clawdao.exe
True
PS> Test-Path target\x86_64-pc-windows-msvc\release\bundle\nsis\x64
True   # 但目录里只有 .nsi 脚本,没有 .exe installer
PS> Get-ChildItem target\x86_64-pc-windows-msvc\release\bundle\nsis\x64
English.nsh  FileAssociation.nsh  installer.nsi  utils.nsh   # ← 缺 installer .exe
```

`clawdao.exe` 编出来了,但 NSIS installer **没生成**。`consolidate-bundles.mjs` 还报错「没找到产物」掩盖了真实问题。

**根因**:**两件事**叠在一起,互相掩盖:

1. **`scripts/ci/consolidate-bundles.mjs` 默认搜索 `target/release/bundle/`**(不带 triple 名前缀的路径),但 Tauri 在 cross-compile 时把产物放在 `target/<triple>/release/bundle/`。所以脚本扫不到 → 报 "No built triples"。
2. **真正的问题**:`tauri build` 的 NSIS bundling 阶段调 `makensis` 编译 NSIS 脚本,这一步**静默失败**。看 stderr 也没明显错误。`tauri` 进程 exit 0(因为前面的 Rust 编译 + bundle metadata 生成成功了),脚本以为全过。

**修法**:

- **`consolidate-bundles.mjs` 增强**:扫描 `target/<triple>/release/bundle/` 而不是 `target/release/bundle/`;扫描时区分「bundle 目录存在但 .exe installer 不存在」和「整个目录不存在」,给不同提示(前者:NSIS bundling 失败;后者:真的没 build 过)。
- **NSIS 依赖检测**:在 `build-win.mjs` 启动时检测 `makensis.exe` 是否在 PATH 或 `${env:ProgramFiles(x86)}\NSIS\` 下;**没有就 fail-fast** 报清楚:
  ```
  ✗ NSIS not found at C:\Program Files (x86)\NSIS\makensis.exe
  ✗ Run: winget install NSIS.NSIS --accept-package-agreements
  ✗ or download from https://nsis.sourceforge.io/Download
  ```
  **不要让 build 跑 27 分钟后才在最后静默失败**。

**用户的临时解法**(等修法合入前):

```powershell
# 1. 装 NSIS
winget install NSIS.NSIS --accept-package-agreements

# 2. 新开一个 PowerShell 窗口(让 PATH 生效),确认:
Get-Command makensis   # 应该输出 C:\Program Files (x86)\NSIS\makensis.exe

# 3. 重 build
cd C:\Users\devuser\Projects\clawdao
yarn build:win
```

装 NSIS 后增量 build,这次 1-2 分钟就过 bundling,`installer.exe` 出现在 `target\x86_64-pc-windows-msvc\release\bundle\nsis\x64\`。

---

### 12.9 `clawdao.exe` 跑起来 splash 永远停在「正在准备本地工作区」(Windows,2026-07-30)

**症状**:跑 `target\x86_64-pc-windows-msvc\release\clawdao.exe`(或装好的 .exe installer),splash 出现,**1.5s 后不淡出**,文案一直显示「正在准备本地工作区…」。但按 F12 开 DevTools 看 Console,JS 已经在跑(`[Stage] Wake word starting`、`[SkillService] Initialized with 190 skills`、`[Performance] Metrics: Object` 都打出来了)—— **app 主程序正常,SplashScreen 那个 useEffect 没把 .hidden class 加上去**。

**根因**:`SplashScreen.tsx:62-87` 那个 useEffect 用了 ASI 陷阱写法:

```ts
useEffect(() => {
  const splash = document.getElementById('clawdao-splash');
  if (!splash) return;

  if (visible) {
    splash.classList.remove('hidden');
    if (fadeTimerRef.current) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    return;
  }

  splash.classList.add('hidden');           // ← 第 1 个语句
  fadeTimerRef.current = setTimeout(...);   // ← 第 2 个语句
  return () => { ... };                       // ← 第 3 个语句(实际是 cleanup function)
}, [visible]);
```

Vite/esbuild minify 之后:

```js
return
  u.classList.add("hidden"),
  l.current = setTimeout(...),
  () => { ... };
```

**Automatic Semicolon Insertion (ASI) 把 return 后面那行变成 `return undefined`**,`classList.add('hidden')` **永远不被执行**。dev 走 HMR 不暴露(每次改文件整个 effect 重建),prod 才显形。

**修法**(`packages/web/src/components/SplashScreen.tsx`):

1. **主修**:把 `if (visible) { ... return; }` 改成 `if (visible) { ... } else { ... }`,全程 braces,return cleanup 拆出独立 useEffect。Minifier 没办法 break 这种结构。

2. **Defense-in-depth**:`App.tsx` 加一个 useEffect 监听 `isReady`,`true` 时直接 `document.getElementById('clawdao-splash').classList.add('hidden')`。即使 SplashScreen 那个 useEffect 又出问题,App 层兜底。

3. **错误可见性**:`main.tsx` 加全局 `error` / `unhandledrejection` 监听,出错时把 message 写到 splash step 文字位,用户不用开 F12 也能看到。

详见 `docs/plans/v1/v1.0.25/29-onboarding-llm-setup-step.md` 关联改动的「兜底逻辑」段。

**用户的临时验证**(在 dev fix 之前):

```js
// F12 → Console 跑这条,看 splash 会不会消失
document.getElementById('clawdao-splash').classList.add('hidden');
// 消失 = 确认是 SplashScreen 那个 useEffect 没加 .hidden
// 不消失 = CSS transition 坏了(更罕见)
```

---

### 12.10 Windows 上首次安装 `ClawDao.exe` 启动后 splash 不动(可能是 WebView2 缺失,2026-07-30)

**症状**:v1.0.25 全新装机,**splash 出现但永远不消失**。Console 完全没 JS log(因为 JS 引擎根本没起来),SplashScreen 那个 useEffect 根本没跑。

**根因**:Tauri 2 在 Windows 上跑的是 Microsoft Edge **WebView2 Runtime**。Win11 预装,Win10 / 精简版 Windows / 企业镜像没装。**没 WebView2 = JS 引擎跑不起来 = splash 是 HTML/CSS 静态部分能动,所有 JS 触发的逻辑(包括 1500ms 后 dismiss)都不动**。

**现场诊断脚本**(在卡死的机器上跑):

```powershell
# 检查注册表里的 WebView2 版本
$paths = @(
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
  'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
)
foreach ($p in $paths) {
  if (Test-Path $p) {
    $v = (Get-ItemProperty $p -ErrorAction SilentlyContinue).pv
    if ($v) { Write-Host "WebView2 OK: $v"; break }
  }
}
# 啥都没输出 = WebView2 没装
```

**修法**:**Tauri 配置层**加 WebView2 bootstrapper 嵌入(`tauri.conf.json`):

```json
{
  "bundle": {
    "windows": {
      "wix": { ... },
      "nsis": {
        "installMode": "perMachine"
      }
    }
  }
}
```

或者用 **`webviewInstallMode` 字段**(`tauri 2.x`):

```json
{
  "bundle": {
    "windows": {
      "webviewInstallMode": "downloadBootstrapper"
    }
  }
}
```

让 NSIS installer 自动检测 + 装 WebView2。**目前(2026-07-30)这个配置还没合入**,需要用户手动装。

**用户的临时解法**(在配置合入前):

```powershell
# 装 WebView2 Evergreen Standalone
# 浏览器开: https://developer.microsoft.com/microsoft-edge/webview2/
# 下 "Evergreen Standalone Installer (x64)" (~100 MB),双击装
# 重启电脑
# 再开 ClawDao
```

**怎么跟 12.9 区分**:
- F12 能开 DevTools → 12.9(SplashScreen 那个 useEffect 问题)
- F12 开不了 / 窗口里点右键没反应 / Console 是空白 → 12.10(WebView2 缺失)

---

### 12.11 `tauri build` Windows 上跑了 27 分钟但 NSIS 静默失败,clawdao.exe 出来了 installer 没出(2026-07-30,跟 12.8 同根)

**症状**:跟 12.8 重叠 — `consolidate-bundles` 报 "No built triples" → 用户以为没 build → 但 `target\x86_64-pc-windows-msvc\release\clawdao.exe` 存在。**真正的失落在更前面**:NSIS 阶段没跑成功。

**特征**:
- `bundle\nsis\x64\` 目录**存在**但里面只有 `.nsh` / `.nsi` 脚本,**没有 `*_x64-setup.exe`**
- Rust 编译阶段(15-20 分钟)完整跑完,`tauri` 进程 exit 0
- stderr/stdout 没明显错误

**根因**:`tauri build` 调用 `makensis` 把 `.nsi` 编译成 `.exe`,如果 `makensis.exe` 不在 PATH,**`tauri` 不 fail-fast**,直接跳过 bundling 阶段(在某些版本里)。Rust 已经编完了,所以 `tauri` 觉得"成功"。

**修法**:见 §12.8 — 在 `build-win.mjs` 启动时检测 NSIS,缺则 fail-fast,不让 build 跑 27 分钟。

**用户的现场验证**(不重 build 的情况下):

```powershell
Get-Command makensis
# 期望输出: C:\Program Files (x86)\NSIS\makensis.exe
# 啥都没输出 = NSIS 没装,需要先装
```

---

### 12.12 `cargo build` 卡在 `aws-lc-sys` / `ring` / `tract-linalg` 的 .S 编译(Windows ARM64,2026-09-23)

**症状**(三选一,根因都是 `cc-rs` 在 Windows ARM64 MSVC 上调不动 .S 汇编器):

- `aws-lc-sys` 阶段 `lib.exe` 报 `LNK1181: cannot open input file`,8 个 `*-armv8.o`(chacha-armv8 / aesv8-armx / armv8-mont / bn-armv8 / ghashv8-armx / vpaes-armv8 / p256-armv8-asm / ghash-neon-armv8)从来没被生成
- `ring 0.17.14` 阶段 cc-rs 用 `clang` 编 `curve25519.c` 时 fatal:`'assert.h' file not found`
- `tract-linalg` 阶段 19 个 `arm64simd_mmm_f32_*_a53/a55/gen.S` 都报 `D9024 unrecognized source file type ".S"`(cl.exe)或 `unexpected token in argument list`(clang)

**根因**(三连击):

1. **aws-lc-sys**:`aarch64-pc-windows-msvc` 上 cmake VS generator 不调 `armasm64.exe` 编 `.S`,只编 `.c`;`lib.exe` LNK1181 是这条路径的下游症状
2. **ring 0.17**:vendor 包里 `pregenerated/` 已经有 `*-win64.S`,cc-rs 用 `clang` 调 GAS 汇编本应能走;但 `clang --target=aarch64-pc-windows-msvc` 需要 VCVARSALL 设的 `INCLUDE`/`LIB` 才找得到 Windows SDK 头,新 PowerShell 默认不带
3. **tract-linalg 0.21.10**:`build.rs` 对 `aarch64-pc-windows-msvc` 只调 `cc::Build::compile()`,不手工 `armasm64.exe`(x86_64 那条分支有手工 `ml64.exe` 兜底)。模板输出是「GAS 指令 + `;` 注释」三不像,cl.exe / clang / armasm64 都消化不了

**修法(三层都改了,2026-09-23 合入)**:

| 层 | 改动 | 文件 |
|---|---|---|
| 1. **rustls → ring,绕开 aws-lc-sys** | reqwest 关 `default-features`,改 `rustls-no-provider`;新增直依赖 `rustls = { default-features = false, features = ["ring","std","logging","tls12"] }`。Cargo.lock 重解析后 `aws-lc-sys` / `aws-lc-rs` 完全从 dep 图消失 | `apps/desktop/src-tauri/Cargo.toml` |
| 2. **tract-linalg aarch64+msvc patch** | 在 `vendor/tract-linalg-0.21.10/build.rs` 的 `use_masm()` 分支里**跳过** `arm64simd` 和 `arm64fp16` 的 .S 编译,让 tract-linalg 退回标量 Rust 实现(只影响 ONNX 推理热循环,主流程不受影响) | `apps/desktop/src-tauri/vendor/tract-linalg-0.21.10/build.rs` + `[patch.crates-io] tract-linalg = { path = "vendor/tract-linalg-0.21.10" }` |
| 3. **PowerShell profile 自动灌 MSVC env** | 每次新 shell 自动 source `vcvarsall.bat arm64`,把 `INCLUDE`/`LIB`/`VCToolsInstallDir` 写进 env,把 VC bin(`HostARM64\ARM64`)合并到 `$env:Path`。这样 cargo 起的 clang/cl.exe 子进程都能找到 SDK 头 | `Documents\WindowsPowerShell\Microsoft.PowerShell_profile.ps1` + Parallels 镜像那一份 |

**为什么必须改 PowerShell profile 而不是 `yarn build` 入口脚本**:`tauri build` → `cargo` 走的链路里,只有父 shell 的 env 会被继承。`local-build-and-release.cjs` 用 `spawnSync(..., { env: process.env })`,如果用户的 shell 没 source vcvarsall,子进程就拿不到 INCLUDE/LIB,cc-rs 自动 fallback 到 cl.exe 然后 D9024 报错。把 vcvarsall 灌进 profile,所有 `yarn build`/`yarn release` 一次到位。

**为什么不用 [patch.crates-io] stub aws-lc-sys**:之前讨论过的「stub 一个假的 aws-lc-sys 让 rustls/reqwest 还能链接」方案,代价是要伪造几百个 C 符号,版本一更新就崩。ring 是真正的 crypto provider,只是 rustls 默认用 aws_lc 后端而已;直链 `features=["ring"]` 是 rustls 上游已经支持的方式,zero-risk。

**验证**:

```powershell
# 1. shell 自带 MSVC env(任何新 PowerShell 都行)
$env:INCLUDE.Substring(0,80)
# C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14...
Get-Command cl.exe
# C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207\bin\HostARM64\ARM64\cl.exe

# 2. cargo build 单独跑(独立验证,不依赖 tauri build)
cd 'C:\Projects\clawdao\apps\desktop\src-tauri'
cargo build --release --features tauri/custom-protocol
# Finished `release` profile [optimized] target(s) in 8m 45s
# 产物: C:\Projects\clawdao\target\release\clawdao.exe  (16 MB)

# 3. yarn release 全链路
yarn release --platform win --no-notarization
```

**vm-bootstrap.ps1 的 NSIS 永久补丁**(同次 commit):原来脚本用的是 `https://github.com/NSIS-Dev/nsis/releases/download/v3.10/nsis-3.10.zip`,但 NSIS-Dev/nsis 是只读镜像,GitHub 上根本没这个 release asset,固定 404。改成 `https://gh-proxy.com/https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip`(ClawDao 已经在用的 mirror,跟 `scripts/lib/README.md` 的 NSIS 缓存一致),armasm64 路径感知 fallback,顶层目录扁平化(`nsis-3.11/` → `C:\Program Files (x86)\NSIS\`)。

### 12.12.1 `aws-lc-sys` 复发:`msedge-tts 0.4` 把 `aws_lc_rs` 又打开了(2026-12-29)

**症状**:`yarn build:win:arm64` 在 `aws-lc-sys v0.48.0` 的 `.S` 编译处炸掉:

```
warning: aws-lc-sys@0.48.0: ToolExecError: command did not execute successfully (status code exit code: 1):
  "clang-cl" "-nologo" "-MD" ... "--target=aarch64-pc-windows-msvc" ... "-c" "--" ".../s2n-bignum-to-be-imported/arm/aes/aes-xts-enc.S"
error: failed to run custom build command for `aws-lc-sys v0.48.0`
```

**根因**:§12.12 第 1 层的修法只锁住了**本 crate 的直依赖**。cargo 的 feature 是**叠加**的 ——
任何**传递依赖**用默认 features 声明 rustls,`aws_lc_rs` 就会被重新打开,本地关不掉。
2026-10-14 发布的 `msedge-tts 0.4.1` 正是这种依赖:它声明 `rustls = "0.23.40"` 时
没关 default features ⇒ `aws-lc-rs` 回到 dep 图 ⇒ `aws-lc-sys` 重新被编。
（上游最新版就是 0.4.1,没有可直接升级的版本。）

> ⚠ 本机还有一个叠加因素:PATH 上唯一的 clang 是 **llvm-mingw**
> (`llvm-mingw-20250709-ucrt-aarch64`,MinGW/UCRT 版),它把 MSVC 风格参数当 GNU 参数拒收
> —— `clang-20: error: unknown argument: '-nologo'` / `'-Z7'` ⇒ aws-lc-sys 的 C 探测
> (`stdalign_check.c` / `neon_sha3_check.c`)和 `.S` 编译全灭。也就是说,
> 即使把 VS 的 `armasm64` 装上,只要 PATH 上 `clang-cl` 仍被 llvm-mingw 抢先,
> aws-lc-sys 照样编不动 ⇒ 这条路不值得修,继续绕开它。

**修法(沿用 §12.12 第 1 层的口径,把洞补上)**:vendor `msedge-tts 0.4.1` + 最小补丁 ——
`vendor/msedge-tts-0.4.1/Cargo.toml` 的 `[dependencies.rustls]` 关 `default-features`、
改 `features = ["ring","std","logging","tls12"]`;`vendor/msedge-tts-0.4.1/src/voice/blocking.rs`
的 provider 由 `aws_lc_rs` 换成 `ring`(两处);`[patch.crates-io] msedge-tts = { path = "vendor/msedge-tts-0.4.1" }`。

**为什么换 ring 是安全的**:上游注释担心的是「ureq 默认的 ring provider 与 reqwest 的
aws_lc_rs 抢进程默认」。ClawDao 的 reqwest 走 `rustls-no-provider`(自身不带 provider),
进程默认 provider 是 `src/lib.rs` 启动时
`rustls::crypto::ring::default_provider().install_default()` 装的 ring
⇒ 进程内只有 ring 一个 provider,与 ureq 显式传入的一致,不存在冲突。

**验证**:

```powershell
cargo tree --manifest-path apps/desktop/src-tauri/Cargo.toml -i aws-lc-rs --target aarch64-pc-windows-msvc
# error: package ID specification `aws-lc-rs` did not match any packages
cargo tree --manifest-path apps/desktop/src-tauri/Cargo.toml -i aws-lc-sys --target aarch64-pc-windows-msvc
# error: package ID specification `aws-lc-sys` did not match any packages
```

**教训**:`features = ["ring"]` 这类「provider 锁定」必须作用在**整个依赖图**上,
只锁直依赖等于没锁。以后新增任何带 TLS 的依赖,合入前先跑一次上面那两条
`cargo tree -i aws-lc-rs` 当门禁。

### 12.13 `notarytool` 报 `HTTP status code: 403 A required agreement is missing or has expired`(macOS 公证,2026-11-13)

**症状**:`yarn build:mac:arm64 --notarization`(以及 `yarn build --notarization` 的 mac 腿)失败,最外层只给你一句:

```
[build] ERROR: build:mac:arm64 failed with exit code 5
```

⚠️ **这一行是「映射码」不是「语义码」,往上翻一屏**才有真因:

```
[notarize-macos] ERROR: 4 Failed to store notarytool credentials
Error: HTTP status code: 403. A required agreement is missing or has expired. ...
[build-mac] notarize-macos.sh failed: notarize-macos.sh exited with code 4
```

**退出码的翻译表**(`build-mac.mjs:805-808` 把 `notarize-macos.sh` 的**任何**非零码都映射成 `process.exit(5)`;真语义在 `notarize-macos.sh` 文件头部):

| `notarize-macos.sh` 退出码 | 语义 | 典型原因 |
|---|---|---|
| 1 | 必需 env 变量缺失 | `APPLE_ID` / `MACOS_CERT_P12` / `KEYCHAIN_PASSWORD` 没配 |
| 2 | keychain 创建 / `.p12` 导入失败 | 证书是 `Mac Installer Submission`(不是 `Developer ID Application`) |
| 3 | codesign 失败 | 嵌套 Mach-O 漏签、entitlements 缺失 |
| **4** | **notarytool 存凭据 / 提交失败** | **本节:Apple 协议 403**;或提交被 Apple 判 `Invalid` |
| 5 | spctl / codesign 校验失败 | 票据没 staple 上 |

**根因(2026-11-13 实测,账号级,跟产物无关)**:Apple Developer Program 的**协议未生效或已过期** ⇒ notary 服务对该 team 的**所有** API 调用一律 403。

关键点:`notarytool store-credentials` 会先向 Apple **校验凭据**,所以它在 `submit` 之前就炸了 ⇒ 现象是「明明签名全对、证书有效,却连提交都没发出去」。

**30 秒确诊(只读探针,不产生任何 submission)**:

```bash
# 任意 UUID 都行:协议正常会返回 "not found";协议闸门拦截则返回同样的 403
xcrun notarytool log 00000000-0000-0000-0000-000000000000 \
  --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID"
```

判据:

- 返回 **403 + agreement 文字** ⇒ **协议问题**,与代码 / 产物 / 证书**全无关** ⇒ 别再查构建脚本;
- 返回 **not found** ⇒ 凭据正常 ⇒ 问题在产物(那才轮到看 fix-33 那套签名链)。

**修法(人工动作,在 Apple 侧,仓库改不了)**:

1. 用 **Account Holder** 账号登录 <https://developer.apple.com/account> → Membership 页签签掉待签协议(也顺手查一下 <https://appleid.apple.com>,协议是分开的);
2. **签完要等传播** —— Apple 论坛实测有人等了一天才生效,几分钟到一天不等(Apple 侧缓存);
3. 再跑上面的只读探针,403 消失后再重跑构建。

**协议解决后,不一定非要重编 Rust**:`.app` 已经在磁盘上签好了(`codesign -dv` 有 `TeamIdentifier` + hardened runtime + 时间戳),公证脚本自己会重签 → 公证 → staple → 派生 `.dmg` → 重建并重签 updater tarball。快路径(约 2 分钟,跳过 cargo):

```bash
cd <repo>
node --input-type=module -e "
import './apps/desktop/scripts/ci/load-build-env.mjs';      // 载 APPLE_*/MACOS_*/KEYCHAIN_*
import './apps/desktop/scripts/ci/load-updater-key.mjs';   // 载 TAURI_SIGNING_PRIVATE_KEY(重签 tarball 要)
import { spawnSync } from 'node:child_process';
const r = spawnSync('bash', ['apps/desktop/scripts/ci/notarize-macos.sh'], {
  stdio: 'inherit',
  env: { ...process.env, BUNDLE_DIR: process.cwd() + '/target/aarch64-apple-darwin/release/bundle' },
});
process.exit(r.status ?? 1);
"
node apps/desktop/scripts/ci/consolidate-bundles.mjs
```

⚠️ 快路径前提:`target/<triple>/release/bundle/` 里的 `.app` 还是**本次**构建产物(用 `codesign -dv` 的 `Timestamp` 对一下 `tauri build` 的时间)。要稳妥就走完整路径 `yarn build:mac:arm64 --notarization`(约 4–5 分钟,cargo 增量)。

> 附带发现(不影响本节):`security list-keychains -d user` 里常残留一条已被删除的临时钥匙串
> (`/var/folders/…/T/clawdao-*-keychain-db/resign.keychain-db`)。它会让 `codesign` / `security`
> 每次都多搜一个不存在的钥匙串。清理:`security list-keychains -d user -s <login> <system>`。

### 12.14 升级时选「先卸载」报 `Error launching installer`(Windows,2026-12-29)

**症状**:装新版时,在「已安装」页选「先卸载旧版」,弹一个标题为 **NSIS Error** 的框,正文 `Error launching installer`,安装中止。

**这行英文是 Tauri 的中文翻译**:`$(unableToUninstall)` 在 Tauri 的 `SimpChinese.nsh` 里字面就是
"Error launching installer"(本该是「无法卸载旧版」)。所以它不是「英文界面漏翻」,而是这条**路径本身**失败了。

**根因**:安装目录被记在一个**带 publisher 的注册表键**里。

| 环节 | 模板代码 | 含义 |
|---|---|---|
| 写入 | `WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR` | `${MANUPRODUCTKEY}` = `Software\<publisher>\<产品名>`,publisher 来自 `tauri.conf.json` 的 `bundle.publisher` |
| 读取 | `ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""` | 「先卸载」时取旧装目录,再拼成 `"<卸载器路径>" _?=$4` 交给旧卸载器 |

**publisher 一改,旧键就查不到了** ⇒ `$4` 为空 ⇒ 命令行变成 `"…\uninstall.exe" _?=`
⇒ 卸载器拿不到要删的目录 ⇒ 退出码非 0 ⇒ 弹 `$(unableToUninstall)`。

本机实证:旧装 1.0.40 的目录记在 `Software\利姆斯科技\ClawDao`(以及更早的 `ddn` / `DDN Team`)下,
而当前 `bundle.publisher` 是 `ClawDao Labs` ⇒ `Software\ClawDao Labs\ClawDao` 根本不存在 ⇒ `$4` 空。

**修法**(改自有 NSIS 模板,三块**纯插入**的标记补丁 —— 改上游行会破坏
`sync-nsis-template.mjs --check` 的逐字节比对):

1. `ClawDaoResolveInstallDir`:先读 `${MANUPRODUCTKEY}`;为空时回退读 **`${UNINSTKEY}` 的 `InstallLocation`**
   (判定「已安装」用的就是那个键,**与 publisher 无关**),并剥掉 NSIS 写入时带的字面引号;
2. 「先卸载」分支调用它;
3. `RestorePreviousInstallLocation`(沿用旧安装目录)也调用它 —— 否则装到自定义目录的用户,
   新版会被悄悄装到 `%LOCALAPPDATA%`,旧版还留在原处。

解析结果会**写回** `${MANUPRODUCTKEY}` 的默认值(自愈),这样上游紧跟其后那行 `ReadRegStr` 就能读到值。

> ⚠ **剥引号只能用 `${StrRep}`,不能用 `StrCpy`**。NSIS 的 `StrCpy` 第三个参数是**长度**
> (负数＝从尾部数)、第四个才是偏移,**没有「取子串」语义** —— 想靠它削掉首尾引号会削错位置。
> `${StrRep}`(StrFunc.nsh 的"把搜索串替换成空串")才干这个。
> 且 `${StrRep}` 必须在**全局作用域**声明一次(StrFunc 的"人工函数"机制要求宏在 Function 内首次使用,
> 放在 Function 里编译直接报 `You forgot ${Using:StrFunc} StrRep`)—— 模板里 `${StrCase}` / `${StrLoc}`
> 也是这么用的(第 24~26 行)。

**为什么不改 publisher**:publisher 是产品标识,改回去会让所有新装机的注册表键跟着变;
而卸载路径要读的是**安装目录**,那份信息本来就另有一份与 publisher 无关的副本。

**验证**:`apps/desktop/scripts/__tests__/nsis-installer-regressions.test.mjs` 的「问题 4」一组断言。

---

## 13. Linux 打包 — Docker 容器方式(跨平台通用)

> **目标读者**:Mac ARM64 / Windows / Linux 任意主机上的开发者,**不想折腾 WSL2 / 不想装 Rust / 不想每次手动 apt 装工具链**。这条路径跟 §4(WSL2 + PowerShell)是并列的两条路,选一条走就行。
>
> 跨平台发版需要 Linux 产物时,在 Mac 上用 Docker Desktop、在 Windows 上用 Docker Desktop / OrbStack、Linux 主机直接 docker,操作一样。

### 13.1 设计动机

§4 的 WSL2 路径有几个硬约束:

- **只对 Windows 主机友好** — Mac 上没 WSL2,要走 OrbStack + Linux VM,体验差
- **绑定 NTFS** — 项目必须在 Windows 端的真 NTFS,不能放 OneDrive / 共享文件夹
- **首次装工具链 ~10 分钟** — `vm-bootstrap.sh` 装 rustup nightly + apt 包 + nvm node,WSL2 还要 cargo 首次编译 15-20 分钟
- **冷启动慢** — 镜像层、`Cargo` 缓存、yarn cache 都不共享

Docker 容器方式把 Linux 工具链**完全封进镜像**:
- 工具链 (`apt` + `node` + `cargo` 镜像配置) 在 `docker build` 时一次性 bake
- Rust 工具链通过命名卷 `clawdao-home` 持久化(避免每次重新装 rustup ~150 MB)
- 容器长驻 (`sleep infinity`),`make shell` / `make release` 走 `docker compose exec`,秒进秒出

### 13.2 一次性设置

仓库根 `docker/` 目录下(跟 `Dockerfile.clawdao-builder` 同级)放了两个文件:

```
docker/
├── Dockerfile.clawdao-builder    ← 镜像构建配方 (ubuntu 24.04 + apt + node + cargo mirror)
├── docker-compose.yml            ← 单 service clawdao + 卷 clawdao-home
└── Makefile                      ← 4 个 target 的便捷入口
```

如果仓库里没有,直接 copy 进去即可。

### 13.3 日常使用

```bash
cd docker

# 首次启动:build 镜像 + 后台跑起来
make up
# 等 ~3-5 分钟(冷启动;apt + node 下载 + 镜像构建)

# 进容器,首次要装 rustup(~3 分钟)
make shell
root@abc:/workspace# install-rustup
install-rustup: probing 4 mirrors...
install-rustup: fastest mirror = https://mirrors.ustc.edu.cn/rust-static
install-rustup: RUSTUP_TOOLCHAIN=stable
... ~3 min ...
root@abc:/workspace# rustc --version
rustc 1.x.x (...)
root@abc:/workspace# exit          # 容器继续后台跑

# 之后再进(make shell 进同一个容器,工具链还在)
make shell
root@abc:/workspace# rustc --version   # 直接命中,不再装

# 在容器内跑 Linux 打包(也可以在 host 上 make release)
yarn release
# → release/<version>/ClawDao_<version>_arm64.deb
# → release/<version>/ClawDao_<version>_x86_64.AppImage
```

### 13.4 Makefile target

| Target | 内部调用 | 说明 |
|--------|---------|------|
| `make up` | `docker compose up -d --build` | build 镜像 + 后台跑容器 |
| `make shell` | `docker compose exec clawdao bash` | 进容器(交互) |
| `make down` | `docker compose down` | 删容器,卷 + 镜像保留 |
| `make reset` | `docker compose down -v` | 删容器 + 卷(`clawdao-home` 全清),需要 `make up` 重装 |

`make help` 列所有 target。

### 13.5 镜像的关键决策

镜像设计踩过坑,这里记下来,免得重复踩:

| 决策 | 原因 |
|------|------|
| **FROM ubuntu:24.04** (noble),不是 22.04 | 22.04 (`jammy`) apt **没有 minisign**(noble 才加进 universe);Debian bookworm `.deb` fallback 网络层不通(`ftp.debian.org` 从国内/部分公司网连不上) |
| **apt 镜像走 `mirrors.aliyun.com`** (ARG `APT_MIRROR` 可覆盖) | Apple Silicon 默认源 `ports.ubuntu.com` 国内基本不可达;aliyun 同时 mirror archive + ports + security 三段,CN 通杀 |
| **Rustup 不 bake 进镜像,改 runtime 装** | stable aarch64 工具链 ~150 MB、nightly ~400 MB,bake 进镜像后每次 base image 变更或 daily-roll 都得重拉;改成 `install-rustup` 写进命名卷,镜像层稳定 + 工具链持久 |
| **Cargo registry 用 rsproxy.cn** (sparse) | 项目级 `apps/desktop/src-tauri/.cargo/config.toml` 已配,再加一层用户级 `/root/.cargo/config.toml` 做 defensive mirror,任何 cargo 命令都走国内 |
| **Node 22 直接从 npmmirror 下二进制**,不用 nvm | nvm 链路 (`raw.githubusercontent.com` 拿脚本 + `nodejs.org` 拉二进制) 国内每次冷构建多烧 1-2 min;build 容器只要一个固定版本,nvm 是 dev 便利,build 场景不需要 |
| **apt sed 兼容两种 sources 格式** | 22.04 用 `/etc/apt/sources.list` (一行 `deb`),24.04+ 用 `/etc/apt/sources.list.d/ubuntu.sources` (deb822);sed 循环两个路径,哪个存在改哪个,未来切版本不会断 |
| **BuildKit heredoc** 写 `.bashrc` / `install-rustup` | 不用 heredoc 要多层 `\"` 转义(`bash -lc "cat <<'EOF' ..."`),易踩 `\"` 陷阱;BuildKit 原生 `<<'EOF'` 干净 |

### 13.6 `install-rustup` 行为

```bash
# 测速,挑最快的;如果 RUSTUP_DIST_SERVER 已经设,跳过测速按用户给的来
install-rustup: probing 4 mirrors...
install-rustup: fastest mirror = https://mirrors.ustc.edu.cn/rust-static
install-rustup: RUSTUP_TOOLCHAIN=stable
install-rustup: trying RUSTUP_DIST_SERVER=https://mirrors.ustc.edu.cn/rust-static
```

候选列表(可在脚本里改):

| 镜像 | URL | 备注 |
|------|-----|------|
| 清华 TUNA | `https://mirrors.tuna.tsinghua.edu.cn/rustup` | 最稳 |
| USTC | `https://mirrors.ustc.edu.cn/rust-static` | 速度快,同步及时 |
| 阿里云 | `https://mirrors.aliyun.com/rustup` | 企业级 BGP |
| rsproxy.cn | `https://rsproxy.cn` | 字节家,cargo 也用它 |

测速方法:每个 mirror 并行 `curl -w '%{time_total}' ${MIRROR}/dist/channel-rust-stable.toml`(~1 KB,秒返),按用时排序取最短。

**覆盖方式**:

```bash
# 锁某个镜像
RUSTUP_DIST_SERVER=https://mirrors.tuna.tsinghua.edu.cn/rustup install-rustup

# 装 nightly 工具链
RUSTUP_TOOLCHAIN=nightly install-rustup

# 装特定版本
RUSTUP_TOOLCHAIN=1.85.0 install-rustup
```

**幂等**:已经装了 `cargo` 就直接退出;装了 `rustup` 但没设默认 toolchain 时跑 `rustup default stable` 修复。

### 13.7 故障排查

**`rustc` / `cargo` 在容器内 `command not found`**

容器是 fresh,从没装过 rustup。跑一次 `install-rustup` 即可。

**`make up` 一直卡在 step 1(apt install)**

通常是 apt 镜像不通(防火墙 / DNS 污染)。两种走法:

```bash
# 走海外默认源(放弃国内加速)
docker compose build --build-arg APT_MIRROR=archive.ubuntu.com

# 或换其他国内镜像
docker compose build --build-arg APT_MIRROR=mirrors.tuna.tsinghua.edu.cn
```

**`make release` 报 `EACCES` / `Permission denied`**

bind-mount 的源码路径在 macOS / Windows 上的权限映射问题。确保项目目录对当前 user 可读写 (`chmod -R u+rw`)。

**换源后想换 base OS(24.04 ↔ 22.04)**

`make reset` 清掉 `clawdao-home` 卷,`make up` 会重建(不带缓存用 `docker compose build --no-cache`)。注意 22.04 apt 没有 minisign,见 §13.5 镜像决策表。

**完全卸载**

```bash
make reset                    # 删容器 + 卷
docker image rm clawdao-builder:latest   # 删镜像
docker volume ls | grep clawdao          # 确认卷已清
```

### 13.8 vs §4 WSL2 路径对比

| 维度 | Docker 容器 (§13) | WSL2 (§4) |
|------|------------------|-----------|
| Mac ARM64 支持 | ✅ 原生 Docker Desktop | ❌ 需 OrbStack + Linux VM |
| Windows 支持 | ✅ Docker Desktop / OrbStack | ✅ WSL2 |
| Linux 主机支持 | ✅ 直接 docker | ⚠ 需 WSL2 |
| 首次 setup | `make up` (~5 min) | `vm-bootstrap.sh` (~10 min) + 首次 cargo (~20 min) |
| 项目路径约束 | 任何路径(`-v ..:/workspace`) | 必须真 NTFS(不能 OneDrive / 共享) |
| 工具链共享 | `clawdao-home` 卷持久,跨 host 拷卷即可共享 | WSL2 实例内,迁移靠 export |
| 隔离性 | 完全跟 host 隔离 | 跟 host 共享 kernel + /mnt |
| Mac 体验 | 跟 host 完全解耦 | 需要 OrbStack |

**结论**:

- **日常推荐 Docker** — 一行 `make up` + `make shell`,跨平台一致
- **WSL2 仍然有用** — 调试 Cargo 行为 / 跑 cargo 子命令交互式排查时,WSL2 跟 host Linux 一致更直观

---

## 文档导航

- [快速入门](../../getting-started.md) — ClawDao 第一步
- [适配器开发指南](../adapter-development-guide.md) — 构建自定义代理适配器
- [代理清单规范](../agent-manifest-spec.md) — 代理清单格式规范
- [自我进化指南](../self-evolution.md) — 自主开发能力
- [会话与数字人指南](../session-and-avatar.md) — 会话与数字人管理
- [IM 机器人配置指南](../im-bot-config-guide.md) — 多平台 IM 机器人设置
- [更新密钥管理](../updater-key-management.md) — minisign 密钥生成、base64 编码、轮换 SOP
- [自动更新本地调试](../releases/1-auto-updater-local-debugging.md) — MinIO 端到端测试指南
- [发布指南](../../release.md) — 详细打包、公证、频道管理、回滚
- v1.0.0 发布说明 — 发布说明
- [架构决策记录](../../adr/001-aigc-panel-integration.md) — 架构决策记录
- 开发规划 — 整体开发路线图
- [编码规范](../../coding-standards.md) — 项目编码规范

---

## 项目状态

ClawDao 正在积极开发中。当前重点方向:

- **v1.1.x** — 自我进化能力、能力标签化模型条目
- **v2.x** — "Pi 重构"系列:内核收敛、数字员工编排、统一模型运行时

详见开发规划了解详细路线图。

---

## 开源协议

**GNU AGPL-3.0-only** —— 全文见 [`LICENSE`](../../../LICENSE)；闭源商用（AGPL 之外）见 [`LICENSE-COMMERCIAL.md`](../../../LICENSE-COMMERCIAL.md)；第三方组件声明见 [`THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md)。
