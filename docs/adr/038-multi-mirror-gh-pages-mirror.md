# ADR-038：ClawDao 多 mirror S3 + GitHub Pages fallback（v1.0.30+）

> **状态**：已接受（2026-09-08 决策 + 落地）
> **⚠️ 现状更新（2026-11-13，取代 11-03 那条）**：
>   ① 存储已迁到**七牛云**：桶 `ddn-hub` **绑定域名** `s3.limschain.com`
>      ⇒ **公共地址里没有桶名** ⇒ `https://s3.limschain.com/clawdao/...` ✅
>      ⇒ `https://s3.limschain.com/ddn-hub/...` **永远 404**（实测）
>      ⇒ ⚠️ 但**上传**仍走七牛原生 S3 端点（`s3-cn-north-1.qiniucs.com`，path-style）
>      ⇒ ⇒ **同一个镜像的「上传地址」与「下载地址」是两个域名**（`publicBaseUrl` vs `endpoint`）
>   ② 兜底 mirror 改成**自建 MinIO** `https://s3.ddn.net/ddn-hub/clawdao`（path-style，桶名在路径里）；
>      `clawdao.github.io/clawdao-releases` 实测 **404（Pages 从未落地）** ⇒ 已从端点清单里去掉。
>      ⚠️ **2026-11-30 更新**：该仓已**第一次真正装上产物**（1.0.37 的 9 个载荷 + 3 个清单），
>      但 **Pages 服务仍未启用**（`pages` API 与站点根仍 404）⇒ 仓库有货、站点没开门。
>   ③ `ddn.net` 整域停服是 **2026-09 的旧故障**；当前 `s3.ddn.net` **可用**（1.0.29~1.0.33 的数据都在那）。
>   下面正文保留**决策当时的原始 URL**（不改写历史记录）；**要照着配置请看
>   [多镜像配置指南](../guides/releases/3-multi-mirror-setup.md)**。
> **影响版本**：v1.0.30+（启用 `tauri-plugin-updater` 的 `endpoints[]` 双 URL + 新增 `publish-clawdao-releases.mjs` + `clawdao/clawdao-releases` 公共仓）
> **关联 commit**：`2fa6ce8d` (feat, multi-mirror S3 + GH Pages fallback) + `73c2e3db` (refactor, collapse to single `CLAWDAO_UPDATE_MIRRORS`) + `99c773fc` (chore, simple-git) + Wave 3 release.yml / docs / this ADR

## 背景

2026-09 官网 `s3.ddn.net` 故障 → Tauri 2 客户端的自动更新通道**全断** → 所有用户停滞在旧版本。**根因：单 mirror，无 fallback**。`apps/desktop/src-tauri/tauri.conf.json` 里 `endpoints[]` 是 1 元素数组：

```json
"endpoints": [
  "https://s3.ddn.net/ddn-hub/clawdao/latest-{{target}}-{{arch}}.json"
]
```

Tauri 2 客户端启动时拉这个 URL；URL 不通 → `Error::UpdaterEndpointNotReachable` → 走「已是最新版本」fallback 路径 → 用户看不到更新，也看不到错误（除非打开 Settings → Update 手动看）。

## 决策

启用 **Tauri 2 `endpoints[]` 数组的原生 fallback 机制**，配两个不同基础设施的 mirror：

| # | 类型 | URL | 角色 |
|---|---|---|---|
| 1 | S3 ddn.net | `https://s3.ddn.net/ddn-hub/clawdao/latest-<target>-<arch>.json` | 主（快，国内优） |
| 2 | GitHub Pages | `https://clawdao.github.io/clawdao-releases/latest-<target>-<arch>.json` | 兜底（独立基础设施，全球可达） |

Tauri 2 行为（`tauri-plugin-updater`）：**按数组顺序拉**，遇 HTTP error / timeout 自动切下一个。**两 mirror 来自不同 provider + 不同 region**，单 provider 故障不会影响另一个。

**为什么不只多 S3 mirror？** S3 ddn.net 是租的，多 S3 endpoint 仍是同一供应商，region 故障会一起挂。GitHub 是独立基础设施，绑 `pages.github.com` 的 Fastly CDN，跟 S3 ddn.net 无共享故障域。

**为什么是 GitHub Pages 而不是 GitHub Releases？** GH release 资产响应 `Content-Type: application/octet-stream`（不是 `application/json`），Tauri 2 客户端**强拒**非 `application/json` 的 manifest 响应（解析 JSON body 时假设 Content-Type 是 JSON）。GH Pages 静态托管给 `.json` 是 `application/json` ✅。**bundle 走 release assets 还是 Pages 都没差**（Tauri 2 对 bundle 不查 Content-Type），但**manifest 必须走 Pages**。

**为什么不把 source 仓 `clawdao` 改成 public 直接发 release？** 用户明确「暂时不开放源码」。私有仓的 GH release 资产对未鉴权 404，Tauri 客户端拉不到。**新建独立公共仓** `clawdao/clawdao-releases` 解耦源码与发布。

## 关键设计决策

### 1. 单一占位符 `{{CLAWDAO_UPDATE_MIRRORS}}`（不是多个 `MIRROR_1` / `MIRROR_2`）

**第一版**（commit `2fa6ce8d`）用了 `MIRROR_1` / `MIRROR_2` 两个独立 env var。**第二版**（commit `73c2e3db`）合并成 `CLAWDAO_UPDATE_MIRRORS=https://primary,https://fallback` 逗号分隔单 var。

**理由**：实际 dev 场景下 mirror **一起切**（dev → 本地 MinIO 替换两个，staging → staging 替换两个），per-mirror override 是给不存在的灵活性买单。每次新 dev 复制 2 行 .env 是真实摩擦。

**配置示例**：

| 场景 | .env | 实际 endpoints[] |
|---|---|---|
| 新 dev 零配置 | （无）| `[s3.ddn.net, clawdao.github.io]`（内置默认） |
| 切本地 MinIO | `CLAWDAO_UPDATE_MIRRORS=http://127.0.0.1:9100/ddn-hub/clawdao` | `[127.0.0.1:9100]`（**单元素自动跳 fallback**） |
| 旧 .env（pre-v1.0.30）| `CLAWDAO_UPDATE_BASE_URL=https://s3.ddn.net/...` | 1 元素（legacy 兜底） |
| 多组 staging | `CLAWDAO_UPDATE_MIRRORS=https://a,https://b,https://c` | 3 个 mirror 顺序 fallback |

### 2. CI 多 mirror 推送用**独立**机制（`CLAWDAO_S3_MIRRORS_JSON`）

**客户端 endpoint**（`CLAWDAO_UPDATE_MIRRORS`）跟 **CI 上传 destination**（`CLAWDAO_S3_MIRRORS_JSON`）是两套独立机制：

- `CLAWDAO_UPDATE_MIRRORS`：客户端拉 manifest 的 URL 列表，build 期注入到 `tauri.conf.json`
- `CLAWDAO_S3_MIRRORS_JSON`：CI 推 bundle/manifest 到 S3 的 destination 列表，运行时 env 读

**不合并**——schema 不同（一个只 URL 字符串，另一个要 accessKeyId/secretAccessKey/bucket/region 等结构化字段），合并会引入 JSON 嵌套或自定义序列化，得不偿失。

### 3. GH mirror 不 S3-upload，git-push

`publish-clawdao-releases.mjs` 走 `git clone` + 改写 manifest URL + `git push`，**不**走 S3：

- GH Pages 仓结构跟 S3 prefix 布局**不同**：
  - S3: `<prefix>/<version>/<file>`（如 `clawdao/1.0.30/file.dmg`）
  - GH: `bundles/<version>/<file>`（如 `bundles/1.0.30/file.dmg`）
- 同一份 bundle 在两边都有，但 manifest URL 要分别改写
- Tauri 2 不会根据 mirror 自动改 bundle URL——所以**每个 mirror 的 manifest 内 url 必须指向本 mirror 的 bundle**

### 4. 仓大小管理：滑动窗口 N=2

单 release ≈ 570 MB（arm64+x64 .app.tar.gz + .msi + .exe + .deb + .AppImage + sigs）。GH Pages 推荐 < 1GB，硬上限 ~5GB。**保留 2 个最新 release** → 稳态 ~1.2GB，每发版后自动清理更早的 `bundles/<oldVersion>/`。

`publish-clawdao-releases.mjs --cleanup-only` 单独跑 cleanup；`--keep-versions 2` 可调。

### 5. 跨仓凭据：GH App + dynamic token

用 fine-grained GH App（`clawdao-releases-bot`）：
- Permissions: `Contents: Read and write` on `clawdao/clawdao-releases` only
- CI 每次 job 用 `actions/create-github-app-token@v1` action 动态生成短期 token
- 私钥 (PEM) 存在 `clawdao` 仓的 `CLAWDAO_GH_RELEASES_TOKEN` secret
- **没有 long-lived token 漂在 CI 环境**

**为什么不用 PAT？** PAT 一旦泄露能改所有授权仓；GH App scope 锁死单仓 contents:write，泄露面最小化。

## 实施细节

### 客户端 endpoint 注入

`tauri.conf.json` 端 1 占位符（不是 N 个）：

```json
"endpoints": [
  "{{CLAWDAO_UPDATE_MIRRORS}}/latest-{{target}}-{{arch}}.json"
]
```

`scripts/lib/inject-update-endpoint.mjs` build 时按 `,` 拆分 env var，**字符串级**改写 `endpoints[]` 段（不 JSON.parse + JSON.stringify，**保 tauri.conf.json 其他字段字节级不动**）。

### CI 上传流程

每个 platform job（mac/win/linux）跑完 `yarn upload-release` + `yarn generate-manifest` 后，再跑 2 步：

```yaml
- uses: actions/create-github-app-token@v1
  id: app-token
  with:
    app-id: ${{ vars.CLAWDAO_RELEASES_APP_ID }}
    private-key: ${{ secrets.CLAWDAO_GH_RELEASES_TOKEN }}
    owner: clawdao
    repositories: clawdao-releases
    permission: contents:write

- env:
    GH_TOKEN: ${{ steps.app-token.outputs.token }}
  run: yarn publish-clawdao-releases --version ${{ steps.version.outputs.VERSION }} --platform ${{ matrix.platform }}
```

`publish-clawdao-releases.mjs` 自动做 3 件事：cp bundles → 改写 manifest URL → git push + cleanup。

### GH Pages URL 形式

Tauri 2 拉 manifest：
```
GET https://clawdao.github.io/clawdao-releases/latest-darwin-aarch64.json
HTTP/2 200
Content-Type: application/json   ← 必须，否则拒
```

`latest-darwin-aarch64.json` 内的 `platforms.darwin-aarch64.url`：
```
https://clawdao.github.io/clawdao-releases/bundles/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz
```

**Tauri 2 不查 bundle Content-Type**（用 `flate2::GzDecoder` 解压），所以 bundle 走 release asset 或 Pages 都能跑——**只有 manifest 强依赖 `application/json`**。

## 备选方案（已考虑并否决）

### A. GH Pages + GH Release 混合（manifest 走 Pages，bundle 走 release assets）

- 缺点：复杂度翻倍（多一套 release tag 管理、跨仓 `softprops/action-gh-release` 调跨仓 PAT/GH App），无实质收益（同一套 Fastly CDN，只是 URL 形态不同）
- **否决**：用户偏好极简

### B. jsdelivr CDN 镜像 GH Pages

- 形式：`https://cdn.jsdelivr.net/gh/clawdao/clawdao-releases@main/latest-darwin-aarch64.json`
- 优点：自动给 `.json` 正确的 `Content-Type`
- 缺点：国内访问不稳，晚高峰慢
- **否决**：作为兜底 mirror 性能不可控

### C. 自建 Cloudflare Worker 反代 GH Release

- 形式：Worker 把 GH release asset 的 `Content-Type: application/octet-stream` 改写成 `application/json`（对 `.json` 文件）
- 优点：manifest 走 release，bundle 走 release，全部一个源头
- 缺点：增加维护成本（Worker 代码 + 部署 + 监控）
- **否决**：与 A 同——为了统一 1 个源头引入 1 个新基础设施，不划算

### D. 公开 `clawdao` 源码仓

- 缺点：用户明确「暂时不开放源码」
- **否决**：用户偏好

### E. 完全用 GH Release 不用 Pages

- 缺点：manifest 拿到 `application/octet-stream` → Tauri 2 拒
- **否决**：Content-Type 硬约束无解

### F. Tauri 端点列表用 N 个 `MIRROR_N` 占位符（v1.0.30 第一版）

- 缺点：per-mirror override 没人用；新 dev 要复制 N 行 .env
- **否决**：过度工程，已在 commit `73c2e3db` 简化

## 影响 / Consequences

### 正面

- ✅ **单点故障消除**：S3 ddn.net 故障不再冻结所有用户
- ✅ **零新基础设施成本**：GH Pages 公共仓 + GitHub App 都免费
- ✅ **CI 改造可控**：5 个 wave × 半天总工期（实际 2.5 天），9 commits landed
- ✅ **可扩展**：N 镜像就 env 加 `,https://third` 一行

### 中性

- **文档 + 1 ADR + 2 段指南更新**
- **测试 +11 个单测**（`s3-client.mirrors`、`inject-update-endpoint.mirrors`、`generate-manifest.mirror`、`publish-clawdao-releases`）
- **新增公共仓** `clawdao/clawdao-releases`（GH App 配置 5 分钟）
- **3 个新 GitHub Actions secrets**（`CLAWDAO_GH_RELEASES_TOKEN` GH App PEM + 可选 `CLAWDAO_RELEASES_APP_ID` var）
- **新增 Linux build job**（v1.0.30 第一次进 release.yml，ubuntu-22.04 runner）

### 风险

- **GH App token 1 小时过期**：用 `actions/create-github-app-token@v1` 动态生成，不 commit long-lived token
- **GH Pages 5 分钟缓存延迟**：客户端先拉 Mirror 1，failover 到 Mirror 2；Mirror 1 通的情况下永远走 Mirror 1，Mirror 2 缓存延迟不影响
- **GH Pages 单次构建 10 分钟**：首次部署 + 大文件多；监控 build 时间，必要时切 GH Actions Pages 构建（绕过 Jekyll 限制，缓存 5 分钟可能更长）
- **mirror 内容漂移**：`publish-clawdao-releases.mjs` 在 publish 模式 + cleanup 模式之间原子；cleanup commit 走**普通 push**（⚠️ 本 ADR 旧版与代码旧注释都写「force-push」，**代码从来不是** —— 删除提交本身就是一次正常 fast-forward，force-push 在这里没有理由，反而会在并发下覆盖别的平台的产物）。
  ⚠️ **2026-11-30 修订**：CI 里 `build-mac` / `build-win` / `build-linux` 三个 job 的 `needs` **互不包含 ⇒ 并行**，三者各自 clone 同一个镜像仓、各自 commit、再各自 push 到**同一个 `main`** ⇒ 必然有一方拿到 `! [rejected] ... (fetch first)`（沙箱实测是 2/3）。
  旧实现「push 失败重试 3 次」**治不了**这种拒绝 —— 远端不会退回去，重试结果一样 ⇒ 永久失败 ⇒ 托底镜像最多只剩先推成功的那一个平台的产物。
  现改为：识别出 non-fast-forward ⇒ `fetch + rebase` 把本地 commit 变基到远端最新之上 ⇒ 再推（浅克隆 `--depth 1` 下同样可用，已在真 git 沙箱实测通过）；rebase 真冲突时**不 force-push**，直接失败并要求人工介入。
- **回滚**：`release.yml` 单 commit revert + `tauri.conf.json` 单 commit revert（用户下次更新会拉回单 endpoint）

## 部署 / Rollout

- **v1.0.30-rc1** 灰度（用户 push tag 后 CI 自动跑）
- 监控 fallback 命中率：**v1.0.32** 加埋点（plan 061 §3 行为埋点；原写 v1.0.31+，2026-09-16 改归）
- **fallback 一直**有效**到 v1.1+**（不会因为新功能废弃）

## 关联变更

- `apps/desktop/src-tauri/tauri.conf.json` — endpoints 改 1 占位符
- `apps/desktop/scripts/lib/inject-update-endpoint.mjs` — 多 mirror 机制 + DEFAULT_MIRRORS 内置
- `apps/desktop/scripts/lib/s3-client.mjs` — `createS3Clients()` 复数（CI 多 S3 destination）
- `apps/desktop/scripts/upload-release.mjs` — `Promise.allSettled` 多 mirror 上传
- `apps/desktop/scripts/generate-manifest.mjs` — `--mirror` / `--mirror-base-url` + `uploadJsonToMirrors`
- `apps/desktop/scripts/deprecate-release.mjs` — 多 mirror rollback
- `apps/desktop/scripts/publish-clawdao-releases.mjs` — **新增** 跨仓 git push
- `apps/desktop/scripts/__tests__/{s3-client.mirrors,inject-update-endpoint.mirrors,generate-manifest.mirror,publish-clawdao-releases}.test.mjs` — **新增** 47 个单测
- `.github/workflows/release.yml` — mac/win job 加 publish step + **新增** Linux build job
- `docs/guides/releases/1-auto-updater-local-debugging.md` — 加多 mirror 配置段
- `docs/guides/releases/2-build-and-release.md` — 加 mirror 2 布局图
- `package.json` (root + apps/desktop) — `publish-clawdao-releases` script
- `apps/desktop/package.json` — `simple-git` devDep
- `yarn.lock` — simple-git + transitives
