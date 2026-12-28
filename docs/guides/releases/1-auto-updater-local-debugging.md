# Auto-Updater 本地调试指南

> 配合 [docs/release.md § 8](../../release.md#8-本地-minio-调试) 使用。


## 1. 架构概览

```
┌──────────────────────────────────────────────────────────────────┐
│                    ClawDao Auto-Update Pipeline                   │
└──────────────────────────────────────────────────────────────────┘

  ┌─────────────────────┐
  │ Client (Tauri 2)    │   启动时拉取 manifest
  │ tauri-plugin-updater│
  │  · pubkey           │   验签：minisign + Ed25519
  │  · endpoints[]      │
  └──────────┬──────────┘
             │  GET https://s3.limschain.com/clawdao/latest-{target}.json
             ▼
  ┌─────────────────────────────────────────────────────────────┐
  │  S3-compatible storage (s3.limschain.com)                          │
  │  源真值；Tauri 客户端直接对接，无 CDN、无自定义域名、无 path   │
  │  rewrite（owner 2026-06-15 确认采用 AIScreen 模式）          │
  │                                                             │
  │   {prefix}/latest-{target}.json              ← Tauri 拉取   │
  │   {prefix}/<version>/<file>                  ← 安装包       │
  │   {prefix}/<version>/latest-{target}.json    ← 每版本 manifest │
  │   {prefix}/SHA256SUMS-<plat>.txt             ← 完整性校验   │
  │                                                             │
  │  无 channel 段（对齐 AIScreen）；多频道改用独立 prefix        │
  └─────────────────────────────────────────────────────────────┘
             ▲
             │  S3 PutObject
             │
  ┌──────────┴──────────┐
  │  CI (GitLab)         │   三个 build job 并行
  │  · build:linux       │   ─ tauri build
  │  · build:windows     │   ─ notarize-macos.sh (macOS)
  │  · build:macos       │   ─ upload-release.mjs
  │                      │   ─ publish-gitlab-release.mjs (汇总)
  └──────────────────────┘
```

**为什么可以直接打 S3？** Tauri 2 用 Rust 的 `reqwest`（不是浏览器 fetch），不检查 CORS；`s3.limschain.com` 自带 HTTPS 证书；S3 协议支持 per-object `Cache-Control`；S3 bucket policy 支持 public-read。

## 1. 准备本地 S3 (MinIO)

```bash
# 启动 MinIO（监听 9100 API + 9101 console）
docker run -d \
  --name clawdao-minio \
  -p 9100:9000 -p 9101:9001 \
  -e MINIO_ROOT_USER=minioadmin \
  -e MINIO_ROOT_PASSWORD=minioadmin \
  -v clawdao-minio-data:/data \
  minio/minio:latest \
  server /data --console-address ":9001"

# 打开 console: http://127.0.0.1:9101  (minioadmin / minioadmin)
# 创建 bucket: ddn-hub
```

## 2. 配置本地凭据

```bash
cd /Users/devuser/Documents/projects/Hub/clawdao
cp .env.example .env.local

cat >> .env.local <<'EOF'

# Local MinIO
CLAWDAO_S3_ENDPOINT=http://127.0.0.1:9100
CLAWDAO_S3_BUCKET=ddn-hub
CLAWDAO_S3_PREFIX=clawdao
CLAWDAO_AWS_ACCESS_KEY_ID=minioadmin
CLAWDAO_AWS_SECRET_ACCESS_KEY=minioadmin

# Override Tauri updater endpoint to point at MinIO (v1.0.30+).
# Comma-separated list of mirror base URLs. Tauri 2 tries them in
# order, falls back on HTTP error / timeout. Default (unset) is
# [https://s3.limschain.com/clawdao, https://s3.ddn.net/ddn-hub/clawdao,
#  https://clawdao.github.io/clawdao-releases]
# （主 → 第一备选 → 末位兜底；s3.ddn.net 是 path-style，地址里带桶名）
# A 1-element list disables the fallback — useful for local dev.
CLAWDAO_UPDATE_MIRRORS=http://127.0.0.1:9100/ddn-hub/clawdao
EOF
```

> **Note (v1.0.29 → v1.0.30 migration)**: the old single-var
> `CLAWDAO_UPDATE_BASE_URL` is still recognized as a 1-mirror
> fallback for backwards compatibility. New configs should use
> `CLAWDAO_UPDATE_MIRRORS`.

## 2.5 ⭐ S3 后端与公共 URL 形态（2026-11-13）

调试自动更新前**必须先分清三件事**，否则会一直在错的地址上找原因：

| 镜像 | **上传**（S3 API，`endpoint`） | **下载**（公共读，`publicBaseUrl`） | 桶名在路径里吗 |
|---|---|---|---|
| **主：七牛云**（唯一的 S3 后端） | `https://s3-cn-north-1.qiniucs.com`（path-style `/ddn-hub/<key>`，桶的真实区域） | `https://s3.limschain.com` ⇒ `https://s3.limschain.com/clawdao/<key>` | **不出现**（桶 `ddn-hub` 绑定在域名上） |
| **备：GitHub Pages**（不走 S3） | —（`publish-clawdao-releases.mjs` git push 到 `clawdao/clawdao-releases`） | `https://clawdao.github.io/clawdao-releases` ⇒ 清单 `…/latest-<target>-<arch>.json`，产物 `…/bundles/<version>/<file>` | —（没有 `clawdao/` 这一层） |
| 本地调试：MinIO | `http://127.0.0.1:9100`（path-style `/ddn-hub/<key>`） | `http://127.0.0.1:9100/ddn-hub` ⇒ `http://127.0.0.1:9100/ddn-hub/clawdao/<key>` | **出现** |

三条由此推出的硬规则：

1. ⛔ `https://s3.limschain.com/ddn-hub/...` **永远 404**（七牛云绑定域名形态）。
2. ⭐ **七牛云的「上传地址」和「下载地址」是两个域名** ⇒ 配置里必须分开写
   （`CLAWDAO_S3_MIRRORS_JSON[].endpoint` vs `.publicBaseUrl`）。
3. ⭐ **GH Pages 不写进 `CLAWDAO_S3_MIRRORS_JSON`**：它不是 S3 端点，
   写进去会让 `s3-client` 试图把它当 S3 上传 ⇒ 必然失败。

一条命令看清全貌（**不改任何文件**）：

```bash
cd apps/desktop && yarn release:verify-endpoint
# ① 客户端拉清单的地址（= tauri.conf.json 的 endpoints[]）
# ② 发布（上传）拓扑 —— S3 API 端点 ↔ 公共读基址
```

## 3. 验证 endpoint

```bash
cd apps/desktop
yarn release:verify-endpoint
```

预期（v1.0.30+，单 mirror）：
```
[verify-update-endpoint] Resolved manifest URL (per target):
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-darwin-aarch64.json
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-darwin-x86_64.json
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-linux-x86_64.json
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-windows-x86_64.json
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-windows-aarch64.json
```

预期（双 mirror，`CLAWDAO_UPDATE_MIRRORS=http://127.0.0.1:9100/ddn-hub/clawdao,https://clawdao.github.io/clawdao-releases`）：
```
[verify-update-endpoint] Resolved manifest URLs (Tauri tries in order, falls back on error):
  http://127.0.0.1:9100/ddn-hub/clawdao/latest-<target>-<arch>.json
  https://clawdao.github.io/clawdao-releases/latest-<target>-<arch>.json
```

## 4. 构建本地 bundle

```bash
# Apple Silicon: build arm64
yarn build:mac:arm64

# Intel:        build x64
yarn build:mac:x64
```

构建过程中 `beforeBuildCommand` 会调用 `inject-update-endpoint.mjs`，把 endpoint 替换为 MinIO URL。

> 如果你在 Intel Mac 上跑 `yarn build:mac:arm64`，`build-mac.mjs` 会立即拒绝（不交叉编译）。改用 `yarn build:mac:x64` 或在 Apple Silicon 上构建。

## 5. 上传到 MinIO

```bash
# 干跑（看会传什么）
node scripts/upload-release.mjs --platform mac --version 0.1.0 --dry-run

# 实际上传
node scripts/upload-release.mjs --platform mac --version 0.1.0

# 重复跑：跳过已上传
node scripts/upload-release.mjs --platform mac --version 0.1.0 --skip-existing
```

## 6. 生成 manifest

```bash
# 从本地 bundle 生成
node scripts/generate-manifest.mjs --version 0.1.0

# 上传到 MinIO
node scripts/generate-manifest.mjs --version 0.1.0 --upload

# 列出生成的文件（manifests 直接放在 release/ 根，与 S3 布局 1:1）
ls -la release/latest-*.json release/<version>/latest-*.json
cat release/latest-darwin-aarch64.json
```

## 7. 在 app 内验证

```bash
yarn dev:desktop
```

应用启动后：
- 系统托盘 → "检查更新"
- 或者在主界面设置里找「关于 → 检查更新」
- 预期：检测到 0.1.0 新版本（当前 < 0.1.0）

> 调试日志位置：
> - macOS: `~/Library/Logs/com.clawdao.desktop/updater.log`
> - Linux: `~/.local/share/clawdao/logs/updater.log`
> - Windows: `%APPDATA%\com.clawdao.desktop\logs\updater.log`

## 8. 强制走老版本（deprecate 演练）

```bash
# 假设 0.2.0 出了 bug，演练 deprecate 流程
node scripts/deprecate-release.mjs \
  --version 0.2.0 \
  --to 0.1.0 \
  --dry-run        # 先看

node scripts/deprecate-release.mjs \
  --version 0.2.0 \
  --to 0.1.0
```

预期 MinIO console 中 `ddn-hub/clawdao/latest-*.json` 内容被覆盖为 0.1.0。

## 9. 故障排查

| 现象 | 排查 |
|------|------|
| `403 Forbidden` 上传 | 检查 `.env.local` 的 `CLAWDAO_AWS_*` |
| 客户端拉不到 manifest | `curl -v http://127.0.0.1:9100/ddn-hub/clawdao/latest-darwin-aarch64.json` |
| 客户端提示"签名无效" | `TAURI_SIGNING_PRIVATE_KEY` 未注入，或 `updater_key.pub` 与私钥不配对 |
| 客户端提示"无可用更新" | 客户端版本 ≥ manifest 版本；或 channel 不匹配 |
| MinIO console 打不开 | 检查 `docker ps`；端口 9101 冲突 |
| `inject-update-endpoint.mjs` 不替换 | tauri.conf.json 已被替换过（占位符消失）；`git checkout -- src-tauri/tauri.conf.json` 恢复占位符，再重跑 `yarn workspace @clawdao/desktop run release:inject-endpoint` |
| **v1.0.30+ 多 mirror 故障** | `curl -I https://s3.limschain.com/clawdao/latest-darwin-aarch64.json` —— Mirror 1 (S3) 故障时 Tauri 2 应自动 fallback 到 Mirror 2 (GH Pages)，客户端应能拉到 `https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json`。如果都没拉到：检查 `tauri.conf.json` 的 `endpoints[]` 数组是否含至少 1 个有效 URL（`yarn release:verify-endpoint` 看解析结果）|
| **GitHub Pages fallback 404** | `curl -I https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json` —— 应返回 `200 + content-type: application/json`。404 说明 `clawdao-releases` 仓的 main 分支没这个文件；检查 release.yml 的 publish step 是否成功跑过、`CLAWDAO_GH_RELEASES_TOKEN` 是不是 GH App private key (PEM) 而非 PAT |
| Tauri 报 endpoint 解析失败 | 检查 endpoint 是否以 `https://` 开头（Tauri 2 拒绝 `http://`，本地调试需要走 mkcert 或 stunnel） |

## 10. 清理

```bash
docker stop clawdao-minio
docker rm clawdao-minio
docker volume rm clawdao-minio-data

# 恢复 tauri.conf.json 占位符
cd apps/desktop
git checkout -- src-tauri/tauri.conf.json
yarn workspace @clawdao/desktop run release:inject-endpoint
```
