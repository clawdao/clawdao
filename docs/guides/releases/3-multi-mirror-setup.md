# 3. 多 Mirror 一键配置指南（v1.0.29+ 一次性操作）

> **本指南是 `2-build-and-release.md` 之外的**一次性手动配置**。只在以下情况执行**：
>
> - 第一次启用 v1.0.29+ 的多 mirror 发布（GitHub Pages fallback）
> - 凭据过期 / GH App 重建
> - `clawdao/clawdao-releases` 公共仓被误删
>
> **日常发版不需要做这些**，只走 [`4-release-process.md`](./4-release-process.md)。
>
> **预计耗时**：5-10 分钟（一次性操作）。

---

## 0. 前置条件 checklist

开始前确认：

- [ ] 你是 `clawdao` GitHub **org owner**（不是 member）
- [ ] 你有 macOS 终端（`pbcopy` 命令要用）
- [ ] ⚠️ **源仓可见性现状（2026-12-31 起）**：`clawdao/clawdao` 已**开源为 public**。本指南早期版本按 **private** 仓撰写——「独立 release 仓」的历史根因（私有仓 release 资产未鉴权 404）已不再成立，但 **GH Pages mirror 仍必须保留**（根因只剩 Content-Type 一个，见 §1）。本文涉及可见性的表述均已更新；差异全貌见 **§10**。
- [ ] 你的 SSH key 配在 GitHub（之前 push 用的同一把 key）

---

## 1. 建 `clawdao/clawdao-releases` 公共仓

### 为什么独立建一个公共仓？

> **2026-12-31 更新**：源仓 `clawdao/clawdao` 已开源为 **public**。历史根因（a）——私有仓 release 资产对未鉴权 GET 返回 404——**已随开源消失**；但独立 mirror 仓仍然**必须保留**，根因只剩（b）：
>
> （a）~~私有仓的 release 资产对未鉴权请求返回 404~~（开源后已解除）
> （b）GH Release 资产对所有非已知文件后缀统一给 `Content-Type: application/octet-stream`，**包括 `.json`**，Tauri 客户端强拒——这与可见性无关，public 仓照样存在 ⇒ **GH Pages mirror 不可省**。
>
> 另：mirror 仓同时承担多镜像冗余职责（见 §9 的 ADR-038），不做迁移。

源仓 `clawdao/clawdao` 现为 **public**。Tauri 2 客户端启动时拉 manifest 是**未鉴权 GET**——所以无论源仓可见性如何，fallback mirror 都必须是**未鉴权可达**的端点。

**方案**：用**独立的公共仓** `clawdao/clawdao-releases` 发布 release 资产（GH Pages 托管），源码**完全不**进这个仓。

### 操作

1. 打开 https://github.com/organizations/clawdao/repositories/new
   - 个人账号下是 https://github.com/new（如果你不是 org owner）
2. 填写：

   | 字段 | 值 |
   |---|---|
   | **Repository name** | `clawdao-releases` |
   | **Description** | `Public release-only repo for the ClawDao auto-update fallback mirror. Bundles + manifest JSON, served via GitHub Pages.` |
   | **Visibility** | ✅ **Public**（必须）|
   | ❌ Add a README file | 不勾（我们用自己的初始内容）|
   | ❌ Add .gitignore | 不勾 |
   | ❌ Add a license | 不勾 |

3. 点 **Create repository**

---

## 2. 推初始 commit（README + .nojekyll）

新仓是空的，main 分支没 commit。初始 commit 必须含：
- `README.md` — 解释这个仓的用途
- `.nojekyll` — 禁用 Jekyll（否则 `.json` 会被当模板渲染成 HTML，Tauri 拉到的 Content-Type 不对）

### 操作（macOS）

```bash
# 1. 建工作目录
mkdir -p /tmp/clawdao-releases-init
cd /tmp/clawdao-releases-init

# 2. 写 README.md（可从 ClawDao 仓 docs 复制，或用下面这个模板）
cat > README.md <<'EOF'
# clawdao-releases

Public release-only repository for the ClawDao auto-update channel.

## What's here

- `latest-<arch>.json` — Tauri 2 updater manifest (per architecture)
- `bundles/<version>/` — Tauri bundles + minisign signatures

Served via GitHub Pages at https://clawdao.github.io/clawdao-releases/.

## Why a separate repo?

Tauri 2 updater clients fetch manifests via unauthenticated GETs, and
GitHub Release assets serve `.json` as `application/octet-stream`
(regardless of repo visibility), which the Rust client rejects.
This repo is served via GitHub Pages, which returns the correct
`application/json` Content-Type — hence the standalone release-only
mirror. (It also doubles as an independent fallback mirror; the source
`clawdao` repo is public since 2026-12-31.)

## Auth model

Publish access is via a fine-grained GitHub App installation token
(contents:write on this repo only). Token is created on-the-fly per
CI run via `actions/create-github-app-token@v1`; no long-lived
credential ever sits in CI environment.
EOF

# 3. 写 .nojekyll（**关键**：阻止 Jekyll 渲染 .json 为 HTML）
touch .nojekyll

# 4. 提交 + 推 GitHub
git init -b main 2>/dev/null || git init && git symbolic-ref HEAD refs/heads/main
git config user.email "<your-github-email>"
git config user.name "<your-github-name>"
git add README.md .nojekyll
git commit -m "init: README + .nojekyll for GH Pages release mirror"
git remote add origin https://github.com/clawdao/clawdao-releases.git
git push -u origin main
```

### 验证

```bash
# 仓应该出现在 https://github.com/clawdao/clawdao-releases
# main 分支有 README.md + .nojekyll 两个文件
```

---

## 3. 启 GitHub Pages

### 为什么必须用 GH Pages 而不是 GH Releases？

GH Release 资产对所有非已知文件后缀统一给 `Content-Type: application/octet-stream`，**包括 `.json`**。Tauri 2 客户端用 Rust `reqwest` 拉 manifest 时**强拒**非 `application/json` 响应。

GH Pages 静态托管给 `.json` 是 `application/json` ✅。

### 操作（UI 路径）

1. 打开 https://github.com/clawdao/clawdao-releases/settings/pages
2. **Build and deployment → Source**：
   - 选 **Deploy from a branch**（不要选 GitHub Actions）
3. **Branch**：
   - 左下拉框选 **`main`**
   - 右下拉框选 **`/ (root)`**
4. 点 **Save**（蓝色按钮）
5. 等 1-3 分钟，页面顶部出现绿色横幅：
   > Your site is live at https://clawdao.github.io/clawdao-releases/

### 验证

```bash
curl -I https://clawdao.github.io/clawdao-releases/README.md
```

期望：
```
HTTP/2 200
content-type: text/markdown
```

如果返回 `404` 或 `content-type: text/html`：
- 等 1-2 分钟（首次部署要 build）
- 检查 `Settings → Pages` 是否真的显示 "Your site is live"

### 备用方案（UI 找不到入口时）

用 `gh` CLI：

```bash
brew install gh
gh auth login --scopes "repo,admin:org"

gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  /repos/clawdao/clawdao-releases/pages \
  -f "build_type=legacy" \
  -f "source[branch]=main" \
  -f "source[path]=/"
```

期望返回 201。

---

## 4. 建 GitHub App（least-privilege，**推荐**）

### 为什么用 GH App 而不是 PAT？

| 维度 | GH App | PAT (classic) |
|---|---|---|
| **泄露面** | 只授权 `clawdao-releases` 仓 contents:write | 用户 token 通常覆盖所有授权仓 |
| **过期** | 1 小时（CI 动态生成短期 token）| 90 天（要手动续期）|
| **可审计** | 每个 installation 独立审计 log | 看 user 整体操作 |
| **CI 集成** | `actions/create-github-app-token@v1` 标准 action | 手动管理 secret |

### 4.1 新建 App

1. 打开 https://github.com/organizations/clawdao/settings/apps/new
   - 如果你不是 `clawdao` org owner，用 https://github.com/settings/apps/new（个人账号下建）
2. 填写：

   | 字段 | 值 |
   |---|---|
   | **GitHub App name** | `clawdao-releases-bot`（在 clawdao org 内必须唯一）|
   | **Homepage URL** | `https://github.com/clawdao/clawdao` |
   | **Identifying users** → **Webhook** | ❌ **不勾 Active**（CI 主动调 API）|

3. **Repository permissions**（**只动这一项**）：

   | Permission | 设置 |
   |---|---|
   | **Contents** | `Read and write` |
   | 其他（Metadata / Single file / Issues / PRs / Actions 等）| **全部 No access** |

4. **Where can this GitHub App be installed?** → `Only on this account`（或 `clawdao` org）
5. 点 **Create GitHub App**

### 4.2 记录 App ID + 下载 private key

建好后跳转到 App 设置页：

1. **App ID**（顶部）—— 记下来，**纯数字**（如 `1234567`）
2. **Private keys** 段 → 点 **Generate a private key**（蓝色按钮）
3. 浏览器下载 `.pem` 文件（如 `clawdao-releases-bot.2026-09-08.private-key.pem`）
4. **立即保存到密码管理器**（1Password / Bitwarden / Keychain）—— 关页面就再也下载不到，要重新生成
5. **不要**现在生成 installation token（CI 动态生成）

### 4.3 装到 `clawdao-releases` 仓

1. 左侧导航 **Install App** → 找到 **clawdao** org 那一行
2. 选 `clawdao/clawdao-releases` → **Install**
3. 下一个页直接 **Install**（默认 only this repo）
4. 完成。验证：https://github.com/organizations/clawdao/settings/installations 显示 "1 repository"

### 4.4（可选）PAT fallback

如果 GH App 配置出问题，临时用 PAT：

1. 打开 https://github.com/settings/tokens/new
2. **Name**: `clawdao-releases mirror push (CI)`
3. **Expiration**: 90 days
4. **Scopes**: ✅ `public_repo`
5. **Generate token** → **立即复制**（关页面就再也看不到）

**PAT 比 GH App 安全性差**——只在 GH App 装不上时临时用。

---

## 5. 配 `clawdao` 源仓的 secrets（现为 public 仓，配置方式不变）

### 5.1 配 CLAWDAO_GH_RELEASES_TOKEN（必需）

1. 打开 https://github.com/clawdao/clawdao/settings/secrets/actions/new
2. 填：

   | 字段 | 值 |
   |---|---|
   | **Name** | `CLAWDAO_GH_RELEASES_TOKEN`（**严格**这个名，CI 脚本 hardcode 了） |
   | **Secret** | 粘贴步骤 4.2 下载的 `.pem` 文件**全文**（包括头尾的 `-----BEGIN RSA PRIVATE KEY-----` / `-----END RSA PRIVATE KEY-----` 那几行） |

   在 macOS 终端：
   ```bash
   cat ~/Downloads/clawdao-releases-bot.*.private-key.pem | pbcopy
   ```
   然后粘贴到 Secret 框。

3. **不要勾**任何 "Available environments" 限制
4. 点 **Add secret**

### 5.2 配 CLAWDAO_RELEASES_APP_ID（必需，CI 用来 mint 短期 token）

1. 同一页面 https://github.com/clawdao/clawdao/settings/secrets/actions/new
2. 填：

   | 字段 | 值 |
   |---|---|
   | **Name** | `CLAWDAO_RELEASES_APP_ID` |
   | **Secret** | 步骤 4.2 记下的 App ID（纯数字） |

3. 点 **Add secret**

> **等等**：CLAWDAO_RELEASES_APP_ID 应该是 **variable**（公开可查）还是 **secret**？它是 GH App 的公开 App ID（在 App URL 中可见），不是敏感凭据。**应该用 Variable**。
>
> 改为：
> 1. 打开 https://github.com/clawdao/clawdao/settings/variables/actions/new
> 2. **Name**: `CLAWDAO_RELEASES_APP_ID`
> 3. **Value**: 纯数字 App ID
> 4. 勾选 "All environments" → **Add variable**
>
> 然后回 5.1 把 `CLAWDAO_GH_RELEASES_TOKEN` 重新配（如果刚才填的是 secret 但应该是 variable）

### 5.3 配 CLAWDAO_GH_RELEASES_REPO（可选）

1. 打开 https://github.com/clawdao/clawdao/settings/variables/actions/new
2. **Name**: `CLAWDAO_GH_RELEASES_REPO`
3. **Value**: `clawdao/clawdao-releases`（默认就是这个，可省略）
4. **Add variable**

> **注意**：这个 var 必须存在或者用脚本默认值。如果你在 dev 上没配 `CLAWDAO_GH_RELEASES_REPO` 变量，CI 会用脚本默认值 `clawdao/clawdao-releases`，但**显式配更稳**（仓改名时容易忘改脚本默认值）。

---

## 6. macOS Apple 公证凭据（必需，否则 `build-mac` job 必挂）

> **为什么必需**：`release.yml` 的 `build-mac` job 跑 `yarn build --notarization`（v1.0.20+ 默认带公证）。macOS 10.15+ 用户**打开未公证的 .app** 会弹「无法打开，因为它来自身份不明的开发者」警告 → **CI 必须在 release 产物上跑 Apple Notarization**。6 个 Apple 凭据 secret 任何一个缺失，`xcrun notarytool submit` 都会 fail，整个 mac job 必挂。
>
> **前提**：你是 Apple Developer Program 账号的 **Team Agent** 或 **Admin**（$99/年订阅，普通 Member 没权限建证书）。如果只有 Member 角色，先找 Team Agent 帮你跑 §6.1-§6.3，或申请提升。
>
> **预计耗时**：30-45 分钟（含 Apple Developer 后台操作 + 找 Team Agent 配合）。

### 6.1 生成 App-Specific Password

需要 Apple ID 启用了 **两步验证 (2FA)**。如果没开，先去 https://appleid.apple.com → Security 开启。

1. 打开 https://appleid.apple.com
2. 登录 Apple ID（即 `APPLE_ID`）
3. 左侧导航 **App-Specific Passwords**
4. 点 **Generate Password**（或 **+** 按钮）
5. Label 填 `ClawDao CI notarization`（或随便一个能识别的名字）
6. 复制生成的 **16 字符密码**（格式 `xxxx-xxxx-xxxx-xxxx`）
   - **只显示一次**——立即存到密码管理器
7. 备用码：丢失只能重新生成（旧的立即失效）

### 6.2 拿 Team ID

1. 打开 https://developer.apple.com/account
2. 左侧导航 **Membership**
3. 顶部 **Team ID** 字段——10 位字符（例：`BR6JRS3M5F`）
4. 复制备用

### 6.3 创建 Developer ID Application 证书

> **只需要 Developer ID Application**（签 .app）。**不需要** Developer ID Installer（签 .pkg，但 ClawDao 用 .dmg 安装，不打 .pkg）。

#### 6.3.1 在 Apple Developer 后台创建 CSR

CSR = Certificate Signing Request（公钥 + 私钥对）。

1. 在 macOS 本地打开 **钥匙串访问 (Keychain Access)**
2. 菜单 **钥匙串访问 → 证书助理 → 从证书颁发机构请求证书...**
3. 填写：
   - **用户电子邮件地址**：你的 Apple ID
   - **常用名称**：`ClawDao CI`
   - **请求**：选 **存储到磁盘**
4. 保存 `CertificateSigningRequest.certSigningRequest` 到本地（任何位置都行，桌面方便）

#### 6.3.2 在 Apple Developer 后台生成证书

1. 打开 https://developer.apple.com/account/resources/certificates/list
2. 点 **+**（创建新证书）
3. 选 **Developer ID Application** → Continue
4. **Choose File** → 选刚才保存的 `CertificateSigningRequest.certSigningRequest`
5. Continue → **Download** `developer_id_application.cer`（保存到桌面）
6. **不要点 Done**——先做下一步，否则 4xx 时 CSR 过期要重做

#### 6.3.3 导入 + 导出 .p12

1. 双击 `developer_id_application.cer` → 自动导入钥匙串
2. 打开 **钥匙串访问** → 左侧 **我的证书** 或 **证书**
3. 找到 **Developer ID Application: <你的名字或公司名>**
4. 右键 → **导出 "Developer ID Application: ..."**
5. 文件格式选 **个人信息交换 (.p12)**
6. 保存到 `~/Desktop/ClawDao-CI.p12`（或任何位置）
7. **设置 .p12 密码**——这个密码就是 `MACOS_CERT_PASSWORD`（CI 用）
   - 密码别太简单（8 字符以上），但也别太长（CI 解码 base64 时要再解一次，复杂度增加 fail 面）
   - 建议：16-32 字符随机串（用密码管理器生成）

#### 6.3.4 base64 编码 .p12（CI 要求）

`MACOS_CERT_P12` secret 是 **base64 编码的 .p12 文件**（不是原 .p12）。

```bash
# 在 macOS 终端
base64 -i ~/Desktop/ClawDao-CI.p12 | pbcopy
# 或
base64 < ~/Desktop/ClawDao-CI.p12 | tr -d '\n' | pbcopy
```

`pbcopy` 把 base64 字符串放进剪贴板，直接粘到 GH secret 框。

### 6.4 配 GitHub Actions secrets（6 个）

打开 https://github.com/clawdao/clawdao/settings/secrets/actions/new，**逐个 add**：

| # | Secret name | Secret value | 来源 |
|---|---|---|---|
| 1 | `APPLE_ID` | 你的 Apple ID email（例：`owner@example.com`）| §6.1 登录用的账号 |
| 2 | `APPLE_APP_SPECIFIC_PASSWORD` | 16 字符 app-specific password | §6.1 生成 |
| 3 | `APPLE_TEAM_ID` | 10 位 Team ID | §6.2 拿到的 |
| 4 | `MACOS_CERT_P12` | base64 编码的 .p12 文件全文（**整段**）| §6.3.4 复制 |
| 5 | `MACOS_CERT_PASSWORD` | .p12 文件的密码 | §6.3.3 设置 |
| 6 | `KEYCHAIN_PASSWORD` | 任意临时密码（CI 自动建/删临时 keychain）| 建议 16 字符随机串 |

**每一个都点 Add secret**（一次只能加一个）。6 个 secret 都加完后，`Secret 名 + 数量` 应该是 6 个含 `APPLE_` 或 `MACOS_` 的。

### 6.5 验证

```bash
# 在 macOS 本地终端
# 1. .p12 能正常解码 + 解析
base64 -D < <(gh secret list --json name -q APPLE_ID) 2>&1 | head -5
# 这条命令会失败（因为我们 base64 encode 的是 .p12 不是 secret）,
# 但能验证 base64 decode pipeline 在 CI runner 上能跑

# 2. .p12 密码正确
security verify-cert -c ~/Desktop/ClawDao-CI.p12 -p "<MACOS_CERT_PASSWORD>"
# 期望: "Certificate is valid" (或类似 OK 输出)

# 3. Team ID 10 位 alphanumeric
echo "$APPLE_TEAM_ID" | grep -E '^[A-Z0-9]{10}$'
# 期望: 有匹配输出
```

**最稳的端到端验证**：灰度一次 `vX.Y.Z-rc1` tag，看 `build-mac` job 的 `notarize-macos.sh` step 是否过。**如果 `xcrun notarytool submit` 报"credentials invalid"或"team not found"**——回 §6.1-§6.4 看 secret 是否错配。

### 6.6 故障排查

#### 6.6.1 `notarytool` 报 "team not found" 或 "credentials invalid"

→ 大概率 `APPLE_TEAM_ID` 错。验证：
- Team ID 是不是 **10 位**（不是 8 位 Apple ID 也不是 Developer ID 后台的其他 ID）
- Team ID 是不是 **大写字母 + 数字**（没有小写，没有连字符）
- Team ID 前缀对不对（clawdao 公司通常 `BR6J...` 开头，但有差异）

#### 6.6.2 `xcrun notarytool submit` 报 "The specified item could not be found in your keychain"

→ `MACOS_CERT_P12` base64 解码失败或 `MACOS_CERT_PASSWORD` 错：
- 重新 `base64 -i ~/Desktop/ClawDao-CI.p12` 确认输出
- 重新输入 .p12 密码
- 检查 secret 里**没多空格 / 少空格 / 换行**（base64 不应该有换行）

#### 6.6.3 `stapler staple` 报 "no x509 certificate" 或类似

→ .p12 不含**完整证书链**（只含 leaf certificate，缺 intermediate + root）。**重新导出 .p12**：
- 钥匙串访问 → 找到证书 → 右键 Export
- 选 **.p12**（不是 .cer）
- 导出时**包含完整证书链**（钥匙串会问，选 "Allow"）

#### 6.6.4 mac job 通过但 dmg 打开警告「来自身份不明的开发者」

→ 公证没**staple**（没把票据嵌入 .app/.dmg）。检查 `notarize-macos.sh` 是否跑 `xcrun stapler staple <path>.app`。**ClawDao 仓库的 `notarize-macos.sh` 已包含 staple step**——如果仍出问题，看 `stapler validate` 报错。

#### 6.6.5 证书过期（1 年）

Developer ID Application 证书 **1 年过期**。过期后：
- CI 会 fail
- 重新走 §6.3（创建新证书 + 导出 .p12 + 更新 `MACOS_CERT_P12` 和 `MACOS_CERT_PASSWORD`）
- Apple Developer 后台可以**继续**用同一个 CSR 文件（不用重新生成）

### 6.7 凭据轮换提醒

| 凭据 | 有效期 | 轮换 |
|---|---|---|
| `MACOS_CERT_P12`（含 .p12 证书）| **1 年** | 每年过 Apple Developer 续期时**同时**轮换 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 不会自动过期，但**会被静默作废** | 改 Apple ID 密码 / 重置 2FA / 手工 regenerate **任一发生即作废** ⇒ 必须同步轮换（泄露时同样立即 regenerate）|
| `APPLE_TEAM_ID` | 永久 | Team 转移时（极罕见）|
| `KEYCHAIN_PASSWORD` | 临时（CI 每次 job 新建/删 keychain）| 无需轮换 |

**建议在日历里加一个每年 8 月提醒**（Apple Developer 续期前 1 个月），同时轮换 .p12。

⚠️ **`APPLE_APP_SPECIFIC_PASSWORD` 被静默作废的症状**（2026-11-30 实测）：

```
[notarize-macos] ERROR: 4 Failed to store notarytool credentials
Error: HTTP status code: 401. Invalid credentials. Username or password is incorrect.
```

这个 401 **不是**脚本 bug、也不是 `.env` 解析问题（值无引号/无尾随空格/格式为 `xxxx-xxxx-xxxx-xxxx` 均已排除），
**也不是**签名侧问题（`.p12` 导入、`codesign --verify --strict --deep` 在此之前全部已通过）。
它只说明 Apple 拒绝了这对 Apple ID + app-specific password ⇒ **该 app-specific password 已被作废**。

最常见触发：**Apple ID 密码被改过**（会连带作废该账号下**所有** app-specific password）、2FA 被重置/关闭/移除设备、密码被手工 regenerate。
⇒ 修法：<https://appleid.apple.com> → Sign-in and Security → App-Specific Passwords → 重新生成 ⇒ **同步更新本地 `.env.local` + `.env.production.local` 和 CI Secret（两份独立副本）**。

---

## 7. 验证全套配置

跑 3 个验证（在你本地终端）：

```bash
# 1. Pages 通
curl -I https://clawdao.github.io/clawdao-releases/README.md
#   期望: 200 + content-type: text/markdown

# 2. .nojekyll 阻止 Jekyll 渲染
#    (放一个 .json 到仓看返回的 content-type;不需要现在做,1.0.29-rc1 灰度时会自动验证)
curl -I https://clawdao.github.io/clawdao-releases/README.md 2>&1 | grep -i content-type
#   期望: content-type: text/markdown  (如果返回 text/html 说明 Jekyll 在跑,.nojekyll 没生效)

# 3. GH App 装好
#    打开 https://github.com/organizations/clawdao/settings/installations
#    看到 "clawdao-releases-bot" 安装到 "1 repository" = OK
```

**最稳的端到端验证**：灰度一次 `vX.Y.Z-rc1` tag push，跑完 3 个 CI job 后看 `https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json` 是否存在 + Content-Type 对。

---

## 8. 故障排查 / 重做

### 7.1 仓误删了

1. 重新建 `clawdao/clawdao-releases`（按 Step 1）
2. 重新推初始 commit（按 Step 2）
3. 重新启 Pages（按 Step 3）
4. **GH App / secret 不用动**（GH App 是 org-level，重建仓不影响安装）
5. 重新跑灰度

### 7.2 GH App private key 泄露 / 丢了

1. 打开 https://github.com/organizations/clawdao/settings/apps/clawdao-releases-bot
2. 底部 **Danger zone** → **Delete GitHub App**（或**Generate new private key** 旋转）
3. 如果删除：按 Step 4 重新建
4. 更新 `clawdao` 仓的 `CLAWDAO_GH_RELEASES_TOKEN` secret
5. 旧 token 立即失效（**revoke 立即生效**）

### 7.3 CLAWDAO_GH_RELEASES_TOKEN secret 过期

GH App 的 PEM **不会过期**（除非你主动 rotate）。但如果：
- 90 天后任何原因 secret 被自动清
- 或被 GitHub 主动 invalidate

修：重新生成 PEM（按 Step 4.2），更新 secret（按 Step 5.1）。

### 7.4 Pages 一直 404

按顺序排查：
1. `curl -I https://github.com/clawdao/clawdao-releases` — 仓存在？
2. `curl -I https://github.com/clawdao/clawdao-releases/README.md` — 文件在 main？
3. https://github.com/clawdao/clawdao-releases/settings/pages — "Your site is live" 横幅？
4. 浏览器开 https://clawdao.github.io/clawdao-releases/ — 看到什么？

### 7.5 release.yml 触发但 publish step fail

看 CI log 的 `Push to GH Pages mirror` step，常见原因：
- `CLAWDAO_GH_RELEASES_TOKEN` 错了（不是 PEM 而是其他）
- `CLAWDAO_RELEASES_APP_ID` 拼错
- App 没装到 `clawdao-releases` 仓（404 安装）
- App 权限被改（Contents: read-only 之类）

修：重新跑 Step 4 + Step 5。

---

## 9. 关联文档

- [`2-build-and-release.md`](./2-build-and-release.md) — 整体发布流程（s3 + GH Pages mirror 布局图）
- [`4-release-process.md`](./4-release-process.md) — **日常**发版怎么跑（push tag → CI 全自动）
- [`../adr/038-multi-mirror-gh-pages-mirror.md`](../../adr/038-multi-mirror-gh-pages-mirror.md) — 决策记录（为什么是 GH Pages 不是 GH Releases）

---

## 10. 源仓转公开（public）后的差异说明（2026-12-31）

源仓 `clawdao/clawdao` 已开源为 public。**§1-§8 的全部操作（mirror 仓 / GH App / Pages / secrets 配置）在 public 仓下一步不改、照做即可**；真正的差异只有以下几条：

### 10.1 不变的：Secrets 机制

GitHub Secrets 在 public 仓的注入与打码行为和 private 完全一致——只在 Actions 运行时注入、日志自动替换为 `***`、API 永远读不到。§5/§6 的 11 个 secret + 1 个 variable 配置方式**一字不变**。

### 10.2 要警惕的：Variables 变成公开信息

`vars.*`（Repository Variables）在 public 仓**任何人可读**（直接看 API 就行）。规则：

- ❌ **任何敏感值都不许进 Variables**（本仓目前没有——7 个 var 全是镜像域名 / 公开 App ID，本来就是公开信息，自洽）
- ✅ `CLAWDAO_RELEASES_APP_ID` 用 Variable 是**正确**的（GH App 的 App ID 公开可查，不是凭据）
- 真凭据（PEM、AK/SK、密码、证书）只走 Secrets

### 10.3 要知晓的：日志与产物公开

| 项 | public 下的暴露面 | 评估 |
|---|---|---|
| **Actions 运行日志** | 人人可看。secrets 自动打码，但**非 secrets 来源**打进日志的内容全公开 | 发布日志只有版本号 / 镜像地址，属预期公开；**不要**在脚本里 echo 凭据类内容 |
| **upload-artifact 产物** | `release-mac-<ver>` 等中间产物任何人可免登录下载 | 与公开发布的安装包同源同内容，**无新增暴露** |
| **workflow 文件本身** | `release.yml` 等全部公开可见 | env 里的只是默认值 / secret 名引用，无凭据；本来就设计为公开 |

### 10.4 已核实安全的：fork PR 面

公开仓意味着任何人可提 PR。已核实本仓三/四个 workflow **全部安全**：

- 触发器只有 `push` / `pull_request` / `workflow_dispatch`——**无 `pull_request_target`**（后者会用 base 仓 secrets 跑不可信代码，是公开仓头号坑）
- 全部声明 `permissions: contents: read`（最小权限）

**建议保持**的设置（Settings → Actions → General）：
- **Fork pull request workflows** → `Require approval for all outside collaborators`（首次贡献者的 PR 需手动批准才跑 CI，防陌生人刷 runner / 刷日志）
- fork PR 默认拿不到 secrets、GITHUB_TOKEN 只读——这是 GitHub 默认行为，别改成放行

### 10.5 顺带的好处与提醒

- **Actions 免费额度无限**：public 仓不占 org 的 2000 分钟/月配额，macOS 240 分钟超时上限不再心疼
- **tag 推送权限不变**：只有 collaborator 能 push tag，发布 tag 仍按版本号铁律由维护者手动打（`git tag v1.0.41 && git push github v1.0.41`）
- **`clawdao-releases` mirror 仓不需要任何改动**：它本来就该是 public（§1 的根因 b 与可见性无关），继续承担 Content-Type + 多镜像冗余职责

---

**总耗时**：5-10 分钟一次性。**只需要做一次**，后续发版不需要再走这些步骤。
