# 4. ClawDao 日常发版流程（v1.0.29+）

> **本指南是日常发版操作手册**。**一次性配置**（建 `clawdao-releases` 仓 / 配 GH App / 配 secret）见 [`3-multi-mirror-setup.md`](./3-multi-mirror-setup.md)。
>
> **预期**：发版者只跑 1-3 条命令 + push tag，剩下的全自动。

---

## 0. 30 秒摘要

| 场景 | 命令 |
|---|---|
| **灰度（rc）** | `yarn sync-version && git push origin dev && git push origin vX.Y.Z-rc1` |
| **正式发版** | `yarn sync-version && git push origin dev && git push origin vX.Y.Z` |
| ⭐ **全量放量（提升根 manifest）** | `yarn promote-release --version X.Y.Z` |
| **回滚到上一 good 版本** | `yarn deprecate-release --version X.Y.Z --to X.Y.Z-1` |
| **本地 dry-run** | `yarn build:mac:arm64`（Mac 主机）或 `yarn build:linux`（Linux VM）|

剩下的都是 CI / 验证。

⭐ **「发布 ≠ 全量」（plan 161 §6.1）**：CI 发版**只**产出「每版本 manifest」，
**不动**根 manifest ⇒ 客户端（Tauri 只读根 manifest）**不会**收到更新提示。
⇒ 全量放量是**单独的一步**（`yarn promote-release`，见 §4.6）：
**官网 publish 之后 + 灰度放量确认 OK 之后**才执行。
⇒ 想按比例放量 ⇒ 走**控制面**（ddn-hub 灰度控制台），不动根 manifest。

---

## 1. 前置 checklist

发版前**必查**：

- [ ] 当前在 **`dev` branch**（不是 main，不是其他 fix/feat）
- [ ] **`yarn.lock` committed**（无未提交改动）：`git status` 显示 working tree clean
- [ ] 当前在 **`dev` branch**（不是 main，不是其他 fix/feat）
- [ ] **`yarn.lock` committed**（无未提交改动）：`git status` 显示 working tree clean
- [ ] **`.github/workflows/release.yml` 在 dev 上**（v1.0.29+）
- [ ] **`clawdao/clawdao-releases` 仓存在 + Pages 启用** + **GH App 装好**（一次性，见 `3-multi-mirror-setup.md`）
- [ ] **GitHub Actions secrets 配好**：`CLAWDAO_GH_RELEASES_TOKEN` (PEM) + `CLAWDAO_RELEASES_APP_ID` (variable)
- [ ] **Apple 公证凭据**（`APPLE_*` / `MACOS_CERT_*`）— Mac 编译必需
- [ ] **S3 凭据**（`CLAWDAO_AWS_*`） — 上传必需
- [ ] **`UPDATER_KEY_B64` 是 base64 编码**（350+ 字符单行），**不是**原始 4 行 minisign 文本。CI 上 `verify-keys` job 会强制 4-way 一致性检查（任何不一致 → 整个 release 阻断）。配错的话编译 + 签名会 silently 失败（详见 [`../../guides/updater-key-management.md`](../updater-key-management.md) §4.5 + 下方 §7 故障排查）

---

## 2. Remote 配置（重要！）

> **坑**：本仓有**两个 remote**，名字容易混。

| Remote name | URL | 用途 |
|---|---|---|
| **`origin`** | `git@github.com:clawdao/clawdao.git` | **GitLab**（公司内网）— 日常 dev 工作流 |
| **`github`** | `git@github.com:clawdao/clawdao.git` | **GitHub** — CI 跑 release pipeline 的地方 |

### 验证当前 remote

```bash
git remote -v
```

期望：
```
github	git@github.com:clawdao/clawdao.git (fetch)
github	git@github.com:clawdao.clawdao.git (push)
origin	git@github.com:clawdao/clawdao.git (fetch)
origin	git@github.com:clawdao/clawdao.git (push)
```

### Push 顺序

**发版前**必须双 push（否则 GitHub CI 拿不到最新 dev 改动）：

```bash
# 1. 先 push 到 origin (GitLab) — 日常 dev 流程
git push origin dev

# 2. 再 push 到 github (GitHub) — CI 触发
git push github dev
```

**为什么**：CI 在 GitHub Actions 跑，dev 的 multi-mirror 改动必须在 GitHub 上才能被 workflow 文件读到。

---

## 3. 灰度发版（rc）流程

> **目的**：先出 `vX.Y.Z-rc1`，**不**推给所有用户，只 verify release pipeline 跑通。OK 后再正式发 `vX.Y.Z`。

### 3.1 准备

```bash
# 1. 确认 working tree clean
git status  # 期望 "nothing to commit, working tree clean"

# 2. 确认在 dev branch
git branch --show-current  # 期望: dev

# 3. 确认 package.json 是 1.0.29（如果正式发 1.0.29）— 或目标 X.Y.Z
grep '"version"' package.json
```

### 3.2 Bump version 到 rc1

```bash
# 1. 编辑根 package.json，改 "version": "X.Y.Z" → "X.Y.Z-rc1"
vim package.json

# 2. 跑 sync-version（propagate 到 4 个文件）
yarn sync-version
# 期望输出:
#   [sync-version] Source: package.json = "X.Y.Z-rc1"
#   [sync-version]   apps/desktop/package.json: X.Y.Z → X.Y.Z-rc1
#   [sync-version]   apps/desktop/src-tauri/tauri.conf.json.original: X.Y.Z → X.Y.Z-rc1
#   [sync-version]   apps/desktop/src-tauri/tauri.conf.json: X.Y.Z → X.Y.Z-rc1
#   [sync-version]   apps/desktop/src-tauri/Cargo.toml (in [package]): X.Y.Z → X.Y.Z-rc1
#   [sync-version] ✓ Synced to X.Y.Z-rc1.
```

### 3.3 Commit + push 双 remote

```bash
# 1. commit（**只**这 4 个 version 文件 — 别 commit 别的）
git add package.json apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/Cargo.toml
git commit -m "chore(version): bump to X.Y.Z-rc1 for vX.Y.Z release dry-run"

# 2. push 双 remote
git push origin dev
git push github dev
```

### 3.4 Push tag 触发 CI

```bash
git tag vX.Y.Z-rc1
git push origin vX.Y.Z-rc1
git push github vX.Y.Z-rc1
```

> **注意**：tag 也要双 push。GitLab 仓可能用 tag 做内部记录，GitHub 仓的 tag 才触发 Actions。

### 3.5 监控 CI

3 个 job 各自独立并行：
- **`build-mac`** — 30-40 分钟（arm64+x64+universal 编译 + Apple 公证）
- **`build-win`** — 20-30 分钟
- **`build-linux`** — 15-20 分钟（**v1.0.29+ 新增**）

**关键 step**（每个 job 末尾）：

```yaml
- Upload mac bundles to S3
- Generate & sign manifest
- Generate GH App token (mirror push)
- Push to GH Pages mirror    ← v1.0.29+ 关键 step,验证 multi-mirror pipeline
```

打开 https://github.com/clawdao/clawdao/actions/workflows/release.yml 看 run 状态。

### 3.6 验证产物

CI 跑完后（所有 3 个 job 都成功），本地 verify：

```bash
# 1. S3 mirror 主路径（Mirror 1）
curl -I https://s3.limschain.com/clawdao/latest-darwin-aarch64.json
#   期望: 200 + Content-Type: application/json
#   ⚠️ plan 161 §6.1：这里的 version 是**上一个全量版本**（根 manifest 不会
#      随发版更新）—— 这正是「发布 ≠ 全量」。要看**本次**发版的清单，用第 1b 步。

# 1b. 本次发版的「每版本 manifest」（发版产物）
curl -s https://s3.limschain.com/clawdao/X.Y.Z-rc1/latest-darwin-aarch64.json \
  | python3 -m json.tool | grep '"version"'
#   期望: "version": "X.Y.Z-rc1"

# 2. GH Pages mirror fallback（Mirror 2）
curl -I https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json
#   期望: 200 + Content-Type: application/json
#   （同样是「上一个全量版本」；本次发版的在 bundles/X.Y.Z-rc1/latest-<target>.json）

# 3. 验证 manifest URL 已改写为 GH Pages
curl -s https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json \
  | python3 -m json.tool \
  | grep '"url"'
#   期望: "url": "https://clawdao.github.io/clawdao-releases/bundles/X.Y.Z-rc1/..."

# 4. 验证 bundle 在
curl -I https://clawdao.github.io/clawdao-releases/bundles/X.Y.Z-rc1/ClawDao_X.Y.Z-rc1_aarch64.app.tar.gz
#   期望: 200

# 5. 验证 cleanup 跑过（GitLab 旧 bundle 不应存在）
curl -I https://clawdao.github.io/clawdao-releases/bundles/X.Y.Z-2/
#   期望: 404 (被 cleanup 删了)
```

### 3.7 灰度验证 OK 后做什么

**3 个 job 全绿 + 验证步骤全过**：
- 灰度完结，可以走正式发版（见 §4）
- 客户端**不会**自动更新到 rc1 —— plan 161 §6.1 之后，根 manifest **完全不动**
  （CI 只写 `clawdao/<version>/latest-*.json` 这份「每版本 manifest」）
- ⇒ rc1 想让谁拿到，走**控制面**（ddn-hub 灰度控制台按 CID / 比例裁决）；
  想**全量**给（含老客户端），走 `yarn promote-release --version X.Y.Z-rc1`

**任何 job 失败**：
- 看 CI log 找原因
- 修代码 → push dev → 删 rc1 tag → 重 push（`git tag -d vX.Y.Z-rc1 && git push origin :refs/tags/vX.Y.Z-rc1 && git push github :refs/tags/vX.Y.Z-rc1`）
- 重新走 §3.3-§3.6

---

## 4. 正式发版流程

> **前提**：灰度 `vX.Y.Z-rc1` 验证通过。

### 4.1 Bump version 到正式版

```bash
# 1. 改根 package.json
vim package.json  # "version": "X.Y.Z-rc1" → "X.Y.Z"

# 2. sync
yarn sync-version
```

### 4.2 Commit + push 双 remote

```bash
git add package.json apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/Cargo.toml
git commit -m "chore(version): bump to X.Y.Z for vX.Y.Z release"
git push origin dev
git push github dev
```

### 4.3 Push 正式 tag

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
git push github vX.Y.Z
```

### 4.4 监控 + 验证

跟 §3.5 / §3.6 一样（把 `X.Y.Z-rc1` 替换成 `X.Y.Z`）。

### 4.5 release notes / 公告

（不在本指南 scope，详见团队习惯——可能发飞书、GitHub release、博客等）

### 4.6 ⭐ 官网 publish + 全量放量（**自动更新的真正开关**）

> plan 161 §6.1 —— 「**发布 ≠ 全量**」。CI 发版只产出「每版本 manifest」，
> 客户端只读**根 manifest** ⇒ 根 manifest 不动 ⇒ **客户端不会收到更新提示**。
> 下面两步是**独立于发版**的，按顺序做：

```bash
# ① 官网 publish（ddn-hub 控制台）
#    版本状态 → published。**这一步之前**，控制面对所有客户端返回 action=none
#    （连「有新版」都看不到）—— 自动更新的时机因此被钉在官网发版之后。

# ② 放量：两条路，二选一
#    ②a 控制面灰度（推荐）：在灰度控制台调 percent / 填 CID 白名单
#        ⇒ 命中的设备拿到该版本，未命中的**看不到**「有灰度」（避免预期管理 + 客服噪音）
#        ⇒ 根 manifest 不动 ⇒ 老客户端不受影响
#
#    ②b 数据面全量（老客户端/无控制面场景）：
yarn promote-release --version X.Y.Z
#        ⇒ 把 clawdao/<version>/latest-<target>.json 复制到 clawdao/latest-<target>.json
#        ⇒ **所有**客户端（含老版本）开始更新
#        ⇒ 不需要 minisign 私钥（只是复制，正文逐字不变）
```

**验证提升生效**：

```bash
curl -s https://s3.limschain.com/clawdao/latest-darwin-aarch64.json | grep '"version"'
#   期望: "version": "X.Y.Z"
```

⚠️ **重发必须换版本号**：`product_versions` 对 (productId, version) 有唯一索引，
客户端是 semver 比较 ⇒ **同号重发不会被更新**。修复后请发 `X.Y.Z+1`（或 `-rc2`）。

---

## 5. 本地 dry-run（不发版）

### 5.1 mac 编译

```bash
# Apple Silicon
yarn build:mac:arm64

# Intel
yarn build:mac:x64

# universal（arm64 + x64 combined）
yarn build:mac:universal

# 带 Apple 公证
yarn build --notarization
```

产物：`release/<version>/`（含 .dmg / .app.tar.gz / SHA256SUMS）

### 5.2 Windows 编译

```bash
# Windows 主机
yarn build:win

# 跨平台：从 Mac / Linux 远程 WSL2 编译
yarn build:linux:vm
```

### 5.3 Linux 编译

```bash
# Linux 主机（VM / WSL2 / native）
yarn build:linux
```

**前置**：需要 `webkit2gtk-4.1` / `libayatana-appindicator3` / `librsvg2` 等 system deps。本地 init 一次：

```bash
# Linux 一次性 bootstrap（跑过一次就行）
bash scripts/lib/vm-bootstrap.sh
```

### 5.4 仅打包 / 不发版

```bash
# 只生成 manifest + 签名（不 upload）
yarn generate-manifest --version X.Y.Z --sign

# 只 verify endpoint 解析正确
yarn release:verify-endpoint
```

### 5.5 publish-clawdao-releases 本地测试

```bash
# Dry-run（不实际 git push，输出 "Would ..." 步骤）
CLAWDAO_GH_RELEASES_TOKEN=<any-string> \
  node apps/desktop/scripts/publish-clawdao-releases.mjs \
  --version X.Y.Z \
  --platform mac \
  --local-repo /path/to/fake-clone \
  --dry-run
```

需要先建 `/path/to/fake-clone`：
```bash
mkdir -p /tmp/fake-clawdao-releases
cd /tmp/fake-clawdao-releases
git init -q
git symbolic-ref HEAD refs/heads/main
echo "fake" > README.md && touch .nojekyll
git add . && git commit -q -m "init"
```

---

## 6. 回滚 / Deprecate

⭐ **回滚是三层，缺一不可**（plan 161 §6.3）：

| 层 | 动作 | 效果 | 生效 |
|---|---|---|---|
| ① 控制面 | 版本置 `deprecated`（或暂停灰度） | 裁决函数不再返回该版本 ⇒ **停止继续推送** | 秒级（客户端下次检查） |
| ② 数据面 | `yarn deprecate-release --version X.Y.Z --to X.Y.Z-1` | 根 manifest 复制回上一 good 版本 ⇒ **老客户端**也回到旧版 | 立即 |
| ③ 已装的客户端 | —— | **不会自动降级**（Tauri 2 无自动回滚）⇒ 需引导用户从官网下载页手动装回旧版 | 人工 |

> ⚠️ **「回滚」≠「停止推送」**：只做 ① 的话，老客户端仍会从根 manifest 拿到坏版本。

### 6.1 软回滚（deprecate 坏版本）

```bash
# 把 root manifest 改回上一 good 版本
yarn deprecate-release --version X.Y.Z --to X.Y.Z-1
```

**效果**：
- 所有 mirror 的 root `latest-<arch>.json` 指向 `X.Y.Z-1`
- 已升级到 X.Y.Z 的客户端**不会**自动降级（Tauri 2 不支持），但新装 / 重装的会停在 X.Y.Z-1
- X.Y.Z 的对象被加 deprecated metadata（不影响 S3 计费 / GH Pages 存储）

### 6.2 硬回滚（删坏版本）

```bash
# Dry-run 先看
yarn deprecate-release --version X.Y.Z --to X.Y.Z-1 --no-mark --dry-run
# 真跑（会 mark 元数据）
yarn deprecate-release --version X.Y.Z --to X.Y.Z-1
```

GH Pages mirror 的 `bundles/X.Y.Z/` 目录**不会**自动删（cleanup 滑动窗口只在 2 个 release 之后才删）。如要立即删：

```bash
# 手动 git rm（要 push --force）
cd /tmp/clawdao-releases-clone
git rm -r bundles/X.Y.Z
git commit -m "manual cleanup: drop X.Y.Z bundles"
git push origin main
```

### 6.3 紧急：完全 revert 一次发版

如果 `X.Y.Z` 严重到不能等 24h 客户端更新：

```bash
# 1. 编辑 4 个 version 文件回到 X.Y.Z-1
# 2. revert release commit + bump commit
git revert <release-commit-sha>
git revert <bump-commit-sha>
git push origin dev github dev

# 3. deprecate X.Y.Z
yarn deprecate-release --version X.Y.Z --to X.Y.Z-1

# 4. push deprecate tag
git tag vX.Y.Z-deprecated  # 可选,标记
git push origin vX.Y.Z-deprecated github vX.Y.Z-deprecated
```

---

## 7. 故障排查（CI 视角）

### 7.1 mac job fail：公证

```
xcrun notarytool submit failed
```

→ 检查 `APPLE_*` / `MACOS_CERT_*` secrets 配了吗？`.p12` base64 是否过期？

### 7.2 mac/win/linux job fail：updater key

```
A public key has been found, but no private key.
```

**两个独立 root cause，按报错细节区分**：

| 报错细节 | 原因 | 修复 |
|---|---|---|
| `Make sure to set TAURI_SIGNING_PRIVATE_KEY environment variable.` | `TAURI_SIGNING_PRIVATE_KEY` env 完全缺失 | release.yml 顶部 env block 加 `TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.UPDATER_KEY_B64 }}`（Tauri 2 用自己的 env-var 名，值跟 `UPDATER_KEY_B64` 一样） |
| `failed to decode secret key: failed to decode base64 key: Invalid padding` | `UPDATER_KEY_B64` 是 base64 但**长度不是 4 的倍数**（粘的时候被截断 / 多了换行 / 漏了末尾的 `=` 或 `==`） | 见下方 §7.2.1 |
| `failed to decode secret key: incorrect updater private key password: Missing comment in secret key` | `UPDATER_KEY_B64` secret 内容**不是 base64**，是原始 4 行 minisign 私钥文本 | 见下方 §7.2.1 |
| `[verify-updater-key] FAIL: ... does not decode to a minisign secret key (decoded text does not start with 'untrusted comment:') — ... raw 4-line minisign key text ...` | `UPDATER_KEY_B64` 是原始 4 行 minisign 文本，被 verify-keys 的**新严格格式检查**在 1 秒内挡住（之前 Node `Buffer.from(s,"base64")` 太宽容，Tauri 2 的严格 base64 decoder 会在 mac build 30 分钟后才报错） | 见下方 §7.2.1 |

`yarn workspace @clawdao/desktop run updater:verify-key` 本地验。

#### 7.2.1 `UPDATER_KEY_B64` 配错（"Missing comment" / "Invalid padding" / verify-keys 严格检查 fail）

`UPDATER_KEY_B64` GH secret 必须**是 base64 编码的 minisign 私钥**（350+ 字符**单行** base64 字符串，**长度是 4 的倍数**，以 `=` 或 `==` 结尾），**不是**原始 4 行 minisign 文本。三种常见错配：

| 错配 | 症状 | 修复 |
|---|---|---|
| 粘了原始 4 行 minisign 文本（含换行） | Tauri 2 报 "Missing comment in secret key"，**或** verify-keys 现在直接拦 | 见下方"重新生成 base64" |
| 粘了原始 4 行但去掉了换行 | 同上 | 同上 |
| base64 字符串被截断 / 漏 padding | Tauri 2 报 "Invalid padding" | 重新生成完整 base64 |

**CI 严格格式检查 1 秒内拦**（v1.0.30+ 强化）：`release.yml` 的 `verify-keys` job 在 build 前跑 `verify-updater-key.mjs`，里面**先 base64 解码 → 再检查解码后第一行必须以 `untrusted comment:` 开头**。不是 → exit 1 → 阻断整个 release，**不浪费 30 分钟 mac build**。错误信息会明确告诉你：

- 看起来像原始 4 行 → 提示你用 `encode-updater-key.mjs` 重新编码
- 不是 → 提示你是从哪个 `updater_key` 文件重新派生

**本地诊断 + 重新生成 base64**：

```bash
# 1. 找原始私钥（dev 机器）
ls apps/desktop/src-tauri/updater_key   # 应该存在
# 2. 用项目自带脚本（自动 validate + 输出 single-line base64）
node apps/desktop/scripts/ci/encode-updater-key.mjs
# 期望输出: 单行 350+ 字符 base64 + Stats 行 raw=413B, base64=552 chars, single-line=true
# 3. 复制输出
# 4. 打开 https://github.com/clawdao/clawdao/settings/secrets/actions
#    找 UPDATER_KEY_B64 → Update → 粘贴 → Save
# 5. 同时更新 UPDATER_KEY_PASSWORD
```

详细 SOP：[`../../updater-key-management.md`](../updater-key-management.md) §4.5 四方校验 + postmortem `../../audits/2026-08-24-updater-key-postmortem-audit-report.md`（2026-08-16 Key B 灾难背景）。

### 7.3 publish step fail：GH App token

```
Error: Could not generate a GitHub App token.
```

→ `CLAWDAO_RELEASES_APP_ID` 配了吗？`CLAWDAO_GH_RELEASES_TOKEN` 是 PEM **全文**（含 BEGIN/END 行）？

### 7.4 publish step fail：git push

```
Pushing to origin/main
fatal: 'origin' does not appear to be a git repository
```

→ 不会发生（脚本里用 HTTPS URL）。如果出现，看 `publish-clawdao-releases.mjs` 是否被改过。

### 7.5 S3 上传 fail

```
AccessDenied: Access Denied
```

→ `CLAWDAO_AWS_ACCESS_KEY_ID` / `CLAWDAO_AWS_SECRET_ACCESS_KEY` 对吗？IAM policy 允许 `s3:PutObject` 吗？

### 7.6 3 个 job 中只有 1 个 fail

→ **通常是 platform-specific issue**（mac 公证 / win 链接器 / linux system deps），不是 release pipeline 整体问题。**修这一个再 push tag 即可**。

---

## 8. 完整命令速查

```bash
# ─── 灰度发版 (rc) ───
vim package.json                                # 1. bump X.Y.Z → X.Y.Z-rc1
yarn sync-version                               # 2. propagate 4 files
git add package.json apps/desktop/package.json \
        apps/desktop/src-tauri/tauri.conf.json \
        apps/desktop/src-tauri/Cargo.toml
git commit -m "chore(version): bump to X.Y.Z-rc1"
git push origin dev github dev                  # 3. double push
git tag vX.Y.Z-rc1
git push origin vX.Y.Z-rc1 github vX.Y.Z-rc1   # 4. double push tag

# 5. watch CI: https://github.com/clawdao/clawdao/actions
# 6. verify: see §3.6

# ─── 正式发版 ───
vim package.json                                # X.Y.Z-rc1 → X.Y.Z
yarn sync-version
git add <4 files>
git commit -m "chore(version): bump to X.Y.Z"
git push origin dev github dev
git tag vX.Y.Z
git push origin vX.Y.Z github vX.Y.Z

# ─── 全量放量（提升根 manifest）───
# 时机: 官网 publish 之后 + 灰度放量确认 OK 之后
yarn promote-release --version X.Y.Z
# 只提升部分平台:
yarn promote-release --version X.Y.Z --targets darwin-aarch64,windows-x86_64
# 先看会做什么:
yarn promote-release --version X.Y.Z --dry-run

# ─── 回滚 / deprecate ───
yarn deprecate-release --version X.Y.Z --to X.Y.Z-1

# ─── 本地 dry-run ───
yarn build:mac:arm64                            # mac Apple Silicon
yarn build:linux                                # Linux
yarn release:verify-endpoint                   # verify endpoint config
CLAWDAO_GH_RELEASES_TOKEN=test \
  node apps/desktop/scripts/publish-clawdao-releases.mjs \
  --version X.Y.Z --platform mac --local-repo /tmp/fake --dry-run
```

---

## 9. 关联文档

- [`3-multi-mirror-setup.md`](./3-multi-mirror-setup.md) — **一次性配置**（建仓 / Page / GH App / secret）
- [`2-build-and-release.md`](./2-build-and-release.md) — 整体发布流程 + S3 + GH Pages 布局图
- [`1-auto-updater-local-debugging.md`](./1-auto-updater-local-debugging.md) — 本地 MinIO 调试 + 客户端 endpoint 验证
- [`../../adr/038-multi-mirror-gh-pages-mirror.md`](../../adr/038-multi-mirror-gh-pages-mirror.md) — 决策记录
