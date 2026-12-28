# Tauri 2 minisign 密钥管理 SOP

> 适用：所有 ClawDao 桌面版的发版 Owner。
>
> 配套脚本：
> - `apps/desktop/scripts/ci/generate-updater-key.mjs`（首次生成 / 轮换）
> - `apps/desktop/scripts/ci/encode-updater-key.mjs`（私钥 → base64 供 CI）
> - `apps/desktop/scripts/ci/verify-updater-key.mjs`（提交到 GitLab 前 roundtrip 校验）
> - `apps/desktop/scripts/ci/load-updater-key.mjs`（CI 内部使用：base64 → `TAURI_SIGNING_PRIVATE_KEY`）

## 0. 为什么要这一对密钥

ClawDao 桌面端使用 `tauri-plugin-updater` 实现自动更新。每次 `tauri build` 都会在 `src-tauri/` 下生成 `latest-{target}.json`（manifest），该 manifest 必须用 **minisign + Ed25519** 私钥签名。

- **客户端**在启动时拉取 manifest，用 `tauri.conf.json` 内嵌的 **公钥** 验签。
- **构建端**（CI / 本地）必须持有对应的 **私钥** 才能签名。

**公私钥不匹配 = 客户端永远提示"无可用更新"或"签名无效"。** 私钥泄露 = 攻击者可以推送恶意更新。

文件分布：

```
apps/desktop/src-tauri/
├── updater_key.pub   # 公钥；committed；内嵌在 tauri.conf.json
└── updater_key       # 私钥；gitignored；本地+1Password+CI 注入
```

`updater_key` 已被 `.gitignore` 排除（`apps/desktop/src-tauri/updater_key`），但 `updater_key.pub` 必须 commit。

## 1. 一次性安装 minisign

脚本 `generate-updater-key.mjs` 依赖 `minisign` CLI。**所有平台**都需要先装：

| 平台 | 命令 |
|------|------|
| macOS | `brew install minisign` |
| Linux (Debian/Ubuntu) | `sudo apt install minisign` |
| Linux (Fedora) | `sudo dnf install minisign` |
| Linux (Arch) | `sudo pacman -S minisign` |
| Windows | `scoop install minisign` |
| 源码 | <https://jedisct1.github.io/minisign/> |

验证：

```bash
minisign -v
# 期望：minisign 0.11 (Jeannot, OpenSSL 3.x.x)
```

## 2. 检查是否已有密钥

> **本仓库首次发版前可能还没有密钥**——`updater_key.pub` 已经在 git 中，**对应的私钥** 只有 Owner 持有。

```bash
# 公钥应该在 git 里
ls -la apps/desktop/src-tauri/updater_key.pub
cat apps/desktop/src-tauri/updater_key.pub
# 期望输出：2 行，"untrusted comment: ..." 开头 + base64

# 私钥只应该在你自己的 dev 机器上
ls -la apps/desktop/src-tauri/updater_key
# 期望：文件存在（如果你之前生成过）；不存在也可以（首次生成）
```

如果**公钥在 git 但私钥丢失**：必须轮换（见 § 5）。

如果**两个文件都在**：跳过 § 3，直接到 § 4。

## 3. 首次生成密钥对

```bash
# 在仓库根目录
yarn workspace @clawdao/desktop run updater:generate-key
```

或直接：

```bash
node apps/desktop/scripts/ci/generate-updater-key.mjs
```

脚本会：

1. 检查 `updater_key.pub` 不存在（已存在会拒绝，避免覆盖）
2. 探测 `minisign` 命令
3. 调用 `minisign -G -p updater_key.pub -s updater_key`
4. 在 POSIX 系统上 `chmod 600 updater_key`
5. 打印公钥内容 + 后续步骤

> 脚本**不强制 passphrase**。生产强烈建议设置；如要设置，删掉两个文件后用 `minisign -G -W ...` 交互式生成（脚本会捕获 `-W` 但当前版本不传）。

## 4. 把私钥编码为 base64 供 CI

Owner 在 dev 机器上：

```bash
node apps/desktop/scripts/ci/encode-updater-key.mjs
```

或写入文件（推荐，方便检查行数）：

```bash
node apps/desktop/scripts/ci/encode-updater-key.mjs --out /tmp/updater_key.b64
wc -c /tmp/updater_key.b64
awk 'END{print NR" lines"}' /tmp/updater_key.b64
# 期望：~470 字节，1 行（绝对不能多行）
```

跨平台差异（脚本统一了，无需手敲）：

```bash
# macOS / Linux（脚本内部已经处理）
base64 -w 0 -i apps/desktop/src-tauri/updater_key

# Windows PowerShell（脚本是 Node.js，跨平台，所以这个仅作参考）
[Convert]::ToBase64String([System.IO.File]::ReadAllBytes("apps\desktop\src-tauri\updater_key"))
```

## 4.5. **四方校验 SOP（2026-08-23 之后强制）**

Tauri 2 的 `tauri-plugin-updater` 不会自动从 `UPDATER_KEY_B64` 派生 `tauri.conf.json` 里的 pubkey 字段——这四个值互相独立，**必须保持一致**否则线上 100% 失败 auto-update：

| # | 来源 | 性质 | 期望 key id |
|---|------|------|------------|
| 1 | `tauri.conf.json` 的 `plugins.updater.pubkey` | committed，编译时嵌入 binary | Key A |
| 2 | `apps/desktop/src-tauri/updater_key.pub` | committed，canonical on-disk source | Key A |
| 3 | `UPDATER_KEY_B64` env var（GitLab CI 加密变量） | CI 注入，签 manifest 用 | Key A |
| 4 | `apps/desktop/src-tauri/updater_key`（gitignored） | 本地 dev 私钥 | Key A |

任何一项偏离 → build 立即失败 + S3 上传被阻断：

- `beforeBuildCommand` 自动跑 `scripts/lib/verify-updater-key.mjs`（**Check 1+2+3+4 全开**）
- `scripts/upload-release.mjs` 进 main() 后**额外再跑一次**（`CLAWDAO_REQUIRE_UPDATER_KEY=1` 强制）
- `minisign -G` 裸跑会被 `scripts/ci/generate-updater-key.mjs` 的 auto-backup 拦住（覆盖前 `cp` 到 `~/.clawdao/keys/`）

预期错误信息样例：

```
[verify-updater-key] tauri.conf.json embedded pubkey id: 0F3A91C3D03946E1
[verify-updater-key] updater_key.pub key id:           0F3A91C3D03946E1
[verify-updater-key] FAIL: cannot derive key id from local updater_key: local updater_key is an encrypted minisign secret key but no password was provided...
```

→ 恢复路径（**任选其一**）：
1. `rm apps/desktop/src-tauri/updater_key` — 让 build 退回到 CI 的 `UPDATER_KEY_B64`
2. 从 1Password 恢复原始 Key A 私钥覆盖回去
3. 走 § 7 完整轮换 SOP（用 `extract-pubkey-from-privkey.mjs` 从 CI 拉 Key A 同步到本地）

## 5. 在 GitLab 设置 CI Variable

路径：`https://github.com/clawdao/clawdao/settings/ci_cd` → **Variables** → **Add variable**

| 字段 | 值 |
|------|---|
| **Type** | **Variable**（不要选 File） |
| **Key** | `UPDATER_KEY_B64` |
| **Value** | § 4 的 base64 输出（**单行**） |
| **Protect variable** | ✅ 勾上 |
| **Mask variable** | ✅ 勾上 |
| **Expand variable reference** | ❌ 不勾 |
| **Environment scope** | 留空 |

如果私钥设置了 passphrase，再加一个：

| Key | Value | Protect | Mask |
|-----|-------|---------|------|
| `UPDATER_KEY_PASSWORD` | 你的 passphrase | ✅ | ✅ |

## 6. 提交前必须做：roundtrip 校验

在把 base64 粘到 GitLab 之前，**Owner 必须本地验证一遍**：

```bash
# 把 base64 放到文件里（避免 shell 传参截断）
node apps/desktop/scripts/ci/encode-updater-key.mjs --out /tmp/updater_key.b64

# 校验
node apps/desktop/scripts/ci/verify-updater-key.mjs --b64-file /tmp/updater_key.b64 --check-pubkey
```

期望输出（节选）：

```
[verify-updater-key] Input length: 470 chars
[verify-updater-key] ✓ Base64 decodes to a valid minisign secret key.
  Decoded length: 351 bytes
  Format: 2 non-empty lines
  Key-num prefix: RW
  Encryption: UNENCRYPTED (no passphrase)
[verify-updater-key] ✓ tauri.conf.json pubkey matches updater_key.pub.
[verify-updater-key] ✓ All checks passed. Safe to paste into UPDATER_KEY_B64.
```

可能失败的情况：

| 报错 | 原因 | 修复 |
|------|------|------|
| `Base64 contains line breaks` | 终端把 base64 折行了 | 用 `--b64-file` 而不是 `--b64` |
| `base64 decode failed` | 截断 / 错字符 | 重跑 `encode-updater-key.mjs` |
| `Decoded content does not look like a minisign secret key` | 编码了错误的文件 | 检查 `--key-path` |
| `Mismatch: tauri.conf.json pubkey differs from updater_key.pub` | 私钥是旧的，对不上 commit 的新公钥 | 跑 § 5 重新对齐；如果是轮换就走 § 7 |

也可以从 env 验证（模拟 CI 行为）：

```bash
UPDATER_KEY_B64="$(cat /tmp/updater_key.b64)" \
  node apps/desktop/scripts/ci/verify-updater-key.mjs

# 等价于 CI 的 load-updater-key.mjs
UPDATER_KEY_B64="$(cat /tmp/updater_key.b64)" \
  node apps/desktop/scripts/ci/load-updater-key.mjs
# 期望：[load-updater-key] TAURI_SIGNING_PRIVATE_KEY exported (length=351)
```

## 7. 密钥轮换 SOP

**触发条件**：
- 年度例行（建议与 Apple Developer ID 续期同步，每年 1 次）
- 私钥泄露 / 离职 / 误 commit
- 私钥文件损坏 / 丢失
- **`minisign -G` 误跑导致 local key 漂移**（参见 § 4.5 + § 10）

**步骤**：

```bash
# 1. （如果有旧 keypair）脚本会自动备份到 ~/.clawdao/keys/updater_key{,.pub}.backup-<ISO>
#    但 1Password 离线副本仍然必须有

# 2. 删除两个文件（让 generate-updater-key.mjs 通过 idempotency guard）
rm apps/desktop/src-tauri/updater_key
rm apps/desktop/src-tauri/updater_key.pub

# 3. 重新生成（auto-backup 不可用因为两个文件都没了，但这是有意的）
yarn workspace @clawdao/desktop run updater:generate-key

# 4. 把新私钥同步到 GitLab UPDATER_KEY_B64——**这一步必须先于第 5 步**
#    Settings → CI/CD → Variables → UPDATER_KEY_B64 → Edit → Update variable value

# 5. 从 canonical CI key 派生 commit-friendly 文件（避免 local → repo 漂移）：
UPDATER_KEY_B64="<从 GitLab 复制>"
UPDATER_KEY_PASSWORD="<如果有 passphrase>"
node apps/desktop/scripts/lib/extract-pubkey-from-privkey.mjs
# 把 stdout 第一段贴到 apps/desktop/src-tauri/updater_key.pub
# 把 stdout 第二段 base64-of-base64 贴到 tauri.conf.json 的 plugins.updater.pubkey

# 6. commit 两个文件（**单 commit**）
git add apps/desktop/src-tauri/updater_key.pub apps/desktop/src-tauri/tauri.conf.json
git commit -m "chore(updater): rotate minisign keypair to <new-key-id>"

# 7. 跑四方校验（本地 build 模拟）
node scripts/lib/verify-updater-key.mjs

# 8. 触发一次 tag pipeline 验证
git tag 0.0.0-test && git push origin 0.0.0-test
# 看 build:linux 是否能 sign manifest

# 9. 旧的 1Password 私钥保留 90 天（软轮换兼容窗口），90 天后删除
```

> **绝对禁止**：在没有「先更新 CI 再 commit 文件」的顺序下，本地 `minisign -G` 裸跑。它会把 local key 旋到一个新 key，导致 § 4.5 的 Check 4 立刻失败；如果你用 `--force` 或绕过 guard 强行 commit，下一个 release 就会是下一个 Key B / Key C / Key D 灾难。

**关于客户端**：Tauri 2 用 `tauri.conf.json` 里的 `pubkey` 字段验签。当公钥换了之后，**老版本客户端**会拒绝用**新私钥**签的 manifest。因此：

- 软轮换：只对增量用户生效（老版本会停在旧 manifest 上）
- 硬轮换：发一个必须升级的强制版本（用 Tauri 2 的 min 兼容版本机制）

我们的策略是软轮换 + 90 天回滚窗口（前 90 天保留旧 `updater_key` 在 1Password 备用，90 天后删除）。

## 8. 故障排查

| 现象 | 排查 |
|------|------|
| `UPDATER_KEY_B64 is not set` 在 CI log | GitLab Variable 没设 / 名字拼错 / 没在 protected branch 上触发 |
| `Decoded content does not look like a minisign secret key` | base64 包含换行 / 错字符 / 编码了错误文件 |
| `signing failed` 在 `tauri build` 阶段 | `UPDATER_KEY_PASSWORD` 拼错，或私钥是加密的但没传密码 |
| 客户端报"无可用更新" | 检查客户端当前 version ≥ manifest version；或 channel 不匹配 |
| 客户端报"签名无效" / "The signature was created with a different key than the one provided" | **pubkey 和 privkey 不匹配**——查 § 10 故障树（最常见 = 客户端 build 嵌入的 pubkey 跟当前 S3 manifest 签名的私钥对不上） |
| `[verify-updater-key] FAIL: local updater_key does NOT match the committed updater_key.pub` | 本地 dev 机器的 `apps/desktop/src-tauri/updater_key` 被 `minisign -G` 裸跑覆盖；恢复路径见 § 4.5 (a/b/c) |
| `[verify-updater-key] FAIL: cannot derive key id from local updater_key ... no password` | local key 是加密的但 `UPDATER_KEY_PASSWORD` 没设；要么删 local 文件（build 用 CI env），要么导出密码 |
| `minisign: command not found` 在 GitLab CI log | 不会发生（CI runner 自带 minisign），如果在本地 dev 遇到就先装 |
| `apps/desktop/src-tauri/updater_key` 出现在 `git status` | 不应被 git 跟踪；如果出现了，先 `git rm --cached` 再 commit `.gitignore` 修复 |
| `Permission denied` 在 CI 写私钥 | 脚本内部用 `chmod 600`；POSIX 系统适用；Windows runner 走 NTFS ACL |

## 9. 安全检查清单

发版 Owner 每年至少做一次：

- [ ] 私钥文件权限 600（`ls -la` 看 `-rw-------`）
- [ ] 1Password / LastPass 里有私钥的离线副本
- [ ] CI 的 `UPDATER_KEY_B64` 是 Protected + Masked
- [ ] 私钥 passphrase（如果设了）单独存在 `UPDATER_KEY_PASSWORD`
- [ ] `updater_key.pub` 跟 `tauri.conf.json` 的 `plugins.updater.pubkey` 字段一致（脚本 `--check-pubkey`）
- [ ] 旧的 base64 不会泄露在 Slack / Email / 工单系统
- [ ] 老私钥（轮换后）保留 90 天后从 1Password 删除

## 10. 用户恢复路径：1.0.26 Key B 灾难（2026-08-23）

### 背景

2026-08-16 的 `fefb73b4` commit 把 `tauri.conf.json` 的 pubkey 从 Key A（CI canonical）改成了 Key B（来自本地 dev 机器被 `minisign -G` 旋过的私钥），并发了 1.0.26。1.0.26 的 `.app` 因此内嵌了 **Key B (`65F7981E968CF232`)** 公钥。

CI 的 `UPDATER_KEY_B64` **始终是 Key A**（CI runner 是隔离环境，跟本地 dev 机器无关）。S3 上 1.0.27 的 manifest sig 也是 Key A。

→ **任何在 1.0.26 的用户** auto-update 时，`.app` 用 Key B 验签，但 manifest 是 Key A 签的，minisign-verify 返回 UnexpectedKeyId → tauri-plugin-updater 报错：

> download/install failed: The signature was created with a different key than the one provided

**Key B 的私钥不可恢复**：
- 它从来只在本地 dev 机器上（CI 没拿到过 Key B）
- 本地 dev 机器后来又被 `minisign -G` 旋成了 Key C（`1E968CF232426353`），Key B 私钥被覆盖
- 唯一可能的备份在 1Password；如果没有就永久丢失

### 用户恢复步骤（手动装 1.0.27）

**唯一可行的恢复路径**——auto-update 救不了，**必须手动下载 1.0.27 dmg 重装**：

1. 打开 https://github.com/clawdao/clawdao/releases/tag/v1.0.27
2. 下载 `ClawDao_1.0.27_aarch64.dmg`（Apple Silicon）或 `ClawDao_1.0.27_x64.dmg`（Intel）
3. 拖到 `/Applications/` 覆盖旧版
4. 启动新装的 1.0.27：内嵌的是 Key A，从此 1.0.27→1.0.28 auto-update 正常

> **不要**尝试回退到 1.0.25 然后 auto-update——1.0.25→1.0.26 路径很可能也是坏的（同 Key B 灾难），跨大版本回退体验也不好。

### Owner 端教训

- `fefb73b4` 当时没有 § 4.5 的 Check 4，所以本地 dev 的 `minisign -G` 漂移没有被发现
- § 4.5 的四方校验在 2026-08-23 之后**强制**生效；任何本地 key 漂移都会立刻 block build
- § 7 的 SOP 把"先更新 CI 再 commit 文件"作为强制顺序，避免 commit 漂移
- § 7 的 auto-backup（`~/.clawdao/keys/updater_key.backup-<ts>`）即使发生意外也有回退路径
