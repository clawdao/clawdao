# v1.0.27 — VRM/Live2D 清理（§10 单一机制收尾）

文档语言：中文 · 模板：CyberVerse 10 节（清理日志变体） · 状态：active

## 基本信息

- 日期：2026-08-06（计划开工）
- 状态：active（v1.0.27 清理日志）
- 主题：v1.0.25 跑通 2 周后，清除 VRM/Live2D 残留代码，遵循 §10 单一机制原则
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §5
- 关联 ADR：ADR-023（VRM/Live2D 一次性删干净）
- 关联规范：[docs/coding-standards.md §10 单一机制](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.1 / §3.28 / §3.50](../conventions/entity-naming-dictionary.md)
- 工期：**3 天**（短，是清理任务不是构建任务）
- 前置条件：v1.0.25 B2 跑通 2 周 + StagePanel 稳定

## 背景与问题

v1.0.0 ~ v1.0.22 期间，ClawDao 的数字人走两条并行路径：

| 路径 | 来源 | 依赖 | 状态 |
|---|---|---|---|
| **VRM** | 3D 模型 + 骨骼动画 + 嘴型同步 | `@pixiv/three-vrm` + `@react-three/fiber` + `three` | v1.0.0 ~ v1.0.22 主路径 |
| **Live2D** | 2D 模型 + 分层动画 + 嘴型同步 | `pixi.js` + `pixi-live2d-display` | v1.0.0 ~ v1.0.22 主路径 |

v1.0.25 起新增 **B2 LiveAct 真实视频路径**：

- 单图驱动 + 远程 `liveact-server` (Docker)
- 走 gRPC + WebCodecs 实时视频流
- 真实感强（基于 PyTorch 模型推理）

**问题 1：§10 单一机制原则违反。** v1.0.25 落地后，ClawDao 同时有 3 条数字人渲染路径（VRM / Live2D / B2）。3 套并存违反 [coding-standards.md §10](../coding-standards.md)：「同一机制只能有 1 个真实实现位置」。

**问题 2：安装包臃肿。** 3D 库（three + @pixiv/three-vrm + @react-three/fiber）约 600KB，pixi.js 约 800KB，加上 4 个 preset 模型（约 200MB），纯属浪费。

**问题 3：维护成本。** 3 套并行意味着 3 倍的 bug 报告、3 倍的兼容性测试、3 倍的文档。

**问题 4：降级路径混淆。** v1.0.25 ~ v1.0.26 期间 v1.0.22 AvatarPanel 作为 B2 失败的降级路径。但 v1.0.27 之后 B2 必须独立工作，**不**降级到 VRM（否则 §10 永远收不拢）。

**问题 5：4 段 demo 链接误导。** README 的 4 段 YouTube demo（爱丽丝 / 丽娜 / 小龙女等）基于 preset VRM 模型，v1.0.27 后用户上传单图即可生成，preset 资产不再需要。

## 目标

- **G1**：git rm `packages/web/src/components/AvatarPanel/` 整个目录（VRM / Live2D 子组件）
- **G2**：git rm 4 个 preset 模型（2 Live2D .zip + 2 VRM .vrm）
- **G3**：git rm 相关底层文件：`live2dZipLoader.ts` / `VRMStage` / `Live2DStage`
- **G4**：清理 `package.json` 依赖：`@pixiv/three-vrm` / `pixi.js` / `pixi-live2d-display` / `jszip`
- **G5**：清理 `Cargo.toml` 依赖（如果有 VRM 库）
- **G6**：Overlay 浮窗改为订阅 v1.0.25 StagePanel 视频流，不再独立渲染 VRM
- **G7**：lipSync 抽象保留（给 B2 复用，viseme 权重作为额外驱动信号）
- **G8**：文档清理：4 段 YouTube demo 链接删除、avatar preset 资源说明删除
- **G9**：架构图更新：`docs/architecture/ground-truth.md` 删除 VRM/Live2D 子树
- **G10**：测试验证：`git grep -iE "VRM|Live2D"` = 0（除历史 plan 文档）

## 非目标

- **N1**：不实现 C2 多端点推流（v1.1+ 计划）
- **N2**：不引入新数字人渲染引擎（v1.0.27 只删不加）
- **N3**：不修复 VRM/Live2D 已知 bug（一并删除）
- **N4**：不保留 VRM/Live2D 兼容模式（彻底删除，§10 单一机制）
- **N5**：不修改 agent-sdk 协议 / 总线 server-runtime 接口（v1.0 沿用约束）

## 核心设计决策

### 决策 1：一次性删干净（§10 单一机制收尾）

**为什么不留兼容开关**：

| 选项 | 风险 | 收益 |
|---|---|---|
| A. 一次性删干净 | 用户必须配 liveact-server，否则 B2 不可用 | §10 单一机制收尾；安装包 -50MB；维护成本归零 |
| B. 留兼容开关 | 双路径并存，§10 永远收不拢 | 极少数无 GPU 用户可临时用 VRM |
| C. 留兼容 1 版本（v1.0.27 保留，v1.0.28 删除） | 一次性删之前多 1 个版本混乱 | 极少用户缓冲期 |

**选 A**，因为：
- v1.0.25 B2 跑通 2 周后已稳定（B2 失败的概率极低）
- 用户升级到 v1.0.27 必须配 liveact-server（迁移成本可控）
- §10 单一机制必须彻底收拢，否则后面还会有人加 VRM fallback

### 决策 2：清理清单（精确到 file:line）

```bash
# 整个目录删除
git rm -r packages/web/src/components/AvatarPanel/

# 单文件删除
git rm packages/web/src/services/avatar/live2dZipLoader.ts
git rm packages/web/src/components/VRMStage.tsx
git rm packages/web/src/components/Live2DStage.tsx
git rm packages/web/src/components/Overlay/VRMOverlay.tsx

# 资源删除
git rm -r apps/desktop/public/presets/

# 依赖清理（package.json）
# 删除：
# - "@pixiv/three-vrm": "^2.x"
# - "@react-three/fiber": "^8.x"
# - "three": "^0.160.x"
# - "pixi.js": "^7.x"
# - "pixi-live2d-display": "^0.4.x"
# - "jszip": "^3.x"
# - "@types/three"（devDependency）

# 依赖清理（Cargo.toml，如有）
# 通常没有（VRM 是 JS 库），但需要扫描
git grep "vrm\|three-vrm\|pixi\|live2d" apps/desktop/src-tauri/Cargo.toml

# 安装包清理
yarn install  # 触发 yarn.lock 更新
```

**理由**：精确到 file:line 的清单确保不漏、不多删。3 天工期不能容忍返工。

### 决策 3：Overlay 浮窗改为订阅 B2 视频流

**v1.0.22 Overlay**：

```typescript
// v1.0.22
import { VRMOverlay } from './VRMOverlay'
export const Overlay = () => <VRMOverlay />  // 独立 VRM 渲染
```

**v1.0.27 Overlay**：

```typescript
// v1.0.27
import { StagePanel } from '@/components/StagePanel'
export const Overlay = () => (
  <StagePanel mode="overlay" />  // 订阅同一 StagePanel 视频流
)
```

**理由**：
- Overlay 是浮窗 + StagePanel 是主舞台，本质都是「数字人渲染区域」
- 共享同一 StagePanel 组件（mode 切换浮窗/全屏）= 单一实现位置
- v1.0.22 Overlay 独立 VRM 渲染 = 第二个实现位置 = §10 违反

### 决策 4：lipSync 抽象保留

**保留** `packages/web/src/services/lipSync/`（viseme 计算逻辑不变）。

**改动**：

```typescript
// v1.0.22: viseme → VRM/Live2D mouth shape
const updateMouthShape = (viseme: VisemeWeights) => {
  vrmModel.expressionManager.setValue('aa', viseme.A)
  vrmModel.expressionManager.setValue('ee', viseme.E)
  // ...
}

// v1.0.27: viseme → liveact-server 驱动信号
const feedLiveAct = (client: LiveActClient, sessionId: string, viseme: VisemeWeights) => {
  client.generateStream(sessionId).write({
    sessionId,
    viseme,
    timestamp: Date.now(),
  })
}
```

**理由**：
- viseme 计算逻辑不变（A/E/I/O/U 权重）
- 唯一改动：viseme 权重的「消费方」从 VRM mouth shape 改为 liveact-server 驱动信号
- 接口不变 → 调用方零修改（除 VRM 之外的调用方自动迁移）

### 决策 5：v1.0.27 ~ v1.0.28 期间 B2 不可用降级 = 引导页

```typescript
// packages/web/src/components/StagePanel/index.tsx
export const StagePanel: React.FC = () => {
  const liveactHealth = useAppSelector(s => s.liveact.health)
  const gpuInfo = useAppSelector(s => s.liveact.gpuInfo)

  if (!gpuInfo?.available) {
    return <GpuWarning />
  }
  if (liveactHealth !== 'ok') {
    return <LiveActSetupGuide />  // v1.0.27 唯一降级路径
  }
  // ...
}
```

**理由**：
- v1.0.27 之后 B2 不可用 → 显示引导页
- 引导页引导用户：
  1. 检查 liveact-server 是否运行（`docker ps`）
  2. 检查网络连通性
  3. 跳转设置页配置 `LIVEACT_SERVER_URL`
- **不**降级到 VRM（§10 单一机制）

## 端到端时序图

### v1.0.27 清理日（Day 1）

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 开发者
    participant Git as git
    participant FS as 文件系统
    participant Yarn as yarn
    participant Grep as git grep

    Dev->>Git: git checkout -b chore/v1.0.27-vrm-cleanup
    Dev->>Git: git rm -r packages/web/src/components/AvatarPanel/
    Git->>FS: 删除 12 个文件（VRM/Live2D 子组件）
    Dev->>Git: git rm packages/web/src/services/avatar/live2dZipLoader.ts
    Dev->>Git: git rm packages/web/src/components/VRMStage.tsx
    Dev->>Git: git rm packages/web/src/components/Live2DStage.tsx
    Dev->>Git: git rm packages/web/src/components/Overlay/VRMOverlay.tsx
    Dev->>Git: git rm -r apps/desktop/public/presets/
    Dev->>FS: 删除 4 个 preset 模型
    Dev->>Dev: 编辑 package.json (删除 7 个依赖)
    Dev->>Yarn: yarn install
    Yarn->>FS: 更新 yarn.lock (删除 ~50MB 依赖)
    Dev->>Grep: git grep -iE "VRM|Live2D|live2d|three-vrm|pixi"
    Grep-->>Dev: 列出剩余引用 (期望: 0，allowlist 历史 plan 文档)
```

### v1.0.27 验证日（Day 2）

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 开发者
    participant CI as CI/CD
    participant Grep as git grep
    participant Build as yarn build / cargo build
    participant Test as yarn test / cargo test

    Dev->>CI: push branch
    CI->>Grep: check VRM/Live2D strings = 0
    CI->>Build: yarn typecheck (期望 0 错)
    CI->>Build: yarn build (期望成功)
    CI->>Build: cargo check (期望 0 错)
    CI->>Test: yarn test (期望 1419+ 测试全过)
    CI->>Test: cargo test (期望 0 失败)
    CI-->>Dev: ✅ 全部通过
```

### v1.0.27 发布日（Day 3）

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 开发者
    participant Repo as GitHub
    participant Users as 现有用户

    Dev->>Repo: PR: chore(v1.0.27): VRM/Live2D cleanup
    Note over Dev,Repo: PR description 包含：
    Note over Dev,Repo: - 删除文件清单
    Note over Dev,Repo: - 升级说明（用户必须配 liveact-server）
    Note over Dev,Repo: - 回滚步骤

    Repo->>Repo: code review (CI + maintainer)
    Repo->>Repo: merge to main
    Repo->>Repo: tag v1.0.27
    Repo->>Repo: release notes
    Repo-->>Users: 自动更新通知 (Apple 签名 + 灰度 channel)
    Users->>Users: 升级到 v1.0.27
    Users->>Users: 配置 liveact-server (按 docs/extension/liveact-server-deployment.md)
    Users->>Users: 上传单图 → 数字人实时对话
```

## 涉及模块

### git rm 清单

**整个目录**：

- `packages/web/src/components/AvatarPanel/`（12 个文件：VRM 子组件 + Live2D 子组件 + index.tsx）

**单文件**：

- `packages/web/src/services/avatar/live2dZipLoader.ts`
- `packages/web/src/components/VRMStage.tsx`
- `packages/web/src/components/Live2DStage.tsx`
- `packages/web/src/components/Overlay/VRMOverlay.tsx`

**资源**：

- `apps/desktop/public/presets/`（4 个 preset 模型）

### 修改文件

- `apps/desktop/package.json` —— 删除 7 个依赖
- `apps/desktop/yarn.lock` —— 自动更新
- `apps/desktop/src-tauri/Cargo.toml` —— 扫描（如有 VRM 库依赖）
- `packages/web/src/components/Overlay/index.tsx` —— 改为订阅 StagePanel
- `packages/web/src/services/lipSync/index.ts` —— viseme 输出消费方改为 liveact-server
- `README.md`（仓库根）—— 删除 4 段 YouTube demo 链接
- `docs/architecture/ground-truth.md` —— 删除 VRM/Live2D 子树
- `docs/architecture/data-flow.md` —— 删除 AvatarPanel VRM 渲染段
- `docs/getting-started.md` —— 删除"上传 VRM 模型"步骤
- `docs/extension/avatar-presets.md`（如有）—— 整篇删除
- `docs/extension/liveact-server-deployment.md` —— 加「v1.0.27 后此为唯一路径」说明
- `CHANGELOG.md` —— 记录 v1.0.27 cleanup
- `release.md` —— 记录 v1.0.27 release

### 测试文件

无新增测试（纯清理）。

### 验证脚本

- `scripts/check-entity-naming.sh` —— 加 VRM/Live2D grep 检查
- `scripts/check-v1027-cleanup.sh`（新文件）—— v1.0.27 清理验证脚本

## 实现细节

### 1. git rm 清单（精确到 file:line）

```bash
#!/bin/bash
# scripts/check-v1027-cleanup.sh
# v1.0.27 清理验证：所有 VRM/Live2D 引用应在 allowlist 之外为 0

set -e

cd "$(dirname "$0")/.."

echo "=== v1.0.27 VRM/Live2D 清理验证 ==="

# 1. 文件级检查
echo ""
echo "1. 检查应该删除的文件是否还存在..."
FILES_TO_DELETE=(
  "packages/web/src/components/AvatarPanel/"
  "packages/web/src/services/avatar/live2dZipLoader.ts"
  "packages/web/src/components/VRMStage.tsx"
  "packages/web/src/components/Live2DStage.tsx"
  "packages/web/src/components/Overlay/VRMOverlay.tsx"
  "apps/desktop/public/presets/"
)

for path in "${FILES_TO_DELETE[@]}"; do
  if [ -e "$path" ]; then
    echo "  ❌ FAIL: $path 仍存在"
    exit 1
  else
    echo "  ✅ PASS: $path 已删除"
  fi
done

# 2. 代码引用检查
echo ""
echo "2. 检查代码中是否还有 VRM/Live2D 引用..."

# 允许出现的引用（历史 plan 文档）
ALLOWLIST=(
  "docs/archive/"
  "docs/v1.0.0-summary.md"
  "docs/plans/v1/06-multimodal-pipeline.md"
  "docs/features/2026-07-02-provider-4-capabilities.md"
  "docs/features/2026-07-09-employee-self-evolution-a4.md"
  "docs/features/2026-07-16-photo-driven-stage-b2.md"
  "docs/features/2026-07-30-recording-c3.md"
  "docs/plans/v1/12-digital-employee-live-platform.md"
)

# 检查 apps/ 和 packages/ 中是否有引用
REMAINING=$(git grep -iE "VRM|Live2D|live2d|three-vrm|pixi-live2d"   -- 'packages/web/src/' 'apps/desktop/src-tauri/src/' 'packages/'   ':!docs/*' 2>/dev/null | wc -l)

if [ "$REMAINING" -gt 0 ]; then
  echo "  ❌ FAIL: $REMAINING 处 VRM/Live2D 引用未清理"
  git grep -iE "VRM|Live2D|live2d|three-vrm|pixi-live2d"     -- 'packages/web/src/' 'apps/desktop/src-tauri/src/' 'packages/'     ':!docs/*'
  exit 1
else
  echo "  ✅ PASS: 0 处 VRM/Live2D 引用（除 allowlist 文档）"
fi

# 3. 依赖检查
echo ""
echo "3. 检查 package.json 依赖..."

DEPS_TO_REMOVE=(
  "@pixiv/three-vrm"
  "@react-three/fiber"
  "three"
  "pixi.js"
  "pixi-live2d-display"
  "jszip"
  "@types/three"
)

for dep in "${DEPS_TO_REMOVE[@]}"; do
  if grep -q ""$dep"" apps/desktop/package.json; then
    echo "  ❌ FAIL: $dep 仍在 package.json"
    exit 1
  else
    echo "  ✅ PASS: $dep 已移除"
  fi
done

# 4. 文档检查
echo ""
echo "4. 检查文档是否清理..."

# 4.1 4 段 YouTube demo 链接
DEMO_LINKS=$(git grep -c "youtu.be\|youtube.com" README.md 2>/dev/null || echo 0)
if [ "$DEMO_LINKS" -gt 0 ]; then
  echo "  ❌ FAIL: README.md 仍有 $DEMO_LINKS 个 YouTube 链接"
  exit 1
else
  echo "  ✅ PASS: README.md 0 个 YouTube 链接"
fi

# 4.2 ground-truth.md 不应有 VRM 子树
if git grep -q "VRM\|Live2D" docs/architecture/ground-truth.md 2>/dev/null; then
  echo "  ❌ FAIL: docs/architecture/ground-truth.md 仍有 VRM/Live2D 引用"
  exit 1
else
  echo "  ✅ PASS: docs/architecture/ground-truth.md 0 个 VRM/Live2D 引用"
fi

echo ""
echo "=== ✅ 全部 PASS — v1.0.27 清理验证通过 ==="
```

### 2. package.json 编辑

```diff
{
  "dependencies": {
-   "@pixiv/three-vrm": "^2.0.6",
-   "@react-three/fiber": "^8.15.0",
-   "three": "^0.160.0",
-   "pixi.js": "^7.3.0",
-   "pixi-live2d-display": "^0.4.0",
-   "jszip": "^3.10.1",
    "@tauri-apps/api": "^2.0.0",
    // ... 其他保留
  },
  "devDependencies": {
-   "@types/three": "^0.160.0",
    // ... 其他保留
  }
}
```

### 3. Overlay 改造

```typescript
// packages/web/src/components/Overlay/index.tsx
// v1.0.22
- import { VRMOverlay } from './VRMOverlay'
- export const Overlay = () => <VRMOverlay />

// v1.0.27
+ import { StagePanel } from '@/components/StagePanel'
+ export const Overlay = () => (
+   <StagePanel mode="overlay" />
+ )
```

### 4. lipSync 输出消费方改造

```typescript
// packages/web/src/services/lipSync/index.ts
// v1.0.22
export const consumeViseme = (viseme: VisemeWeights) => {
  // v1.0.22: 更新 VRM mouth shape
  const vrmModel = useVRMModel()  // ❌ v1.0.27 删除
  vrmModel.expressionManager.setValue('aa', viseme.A)
  vrmModel.expressionManager.setValue('ee', viseme.E)
  // ...
}

// v1.0.27
export const consumeViseme = (viseme: VisemeWeights) => {
  // v1.0.27: 推送到 liveact-server
  const liveactClient = useLiveActClient()  // ✅ v1.0.25 引入
  liveactClient.feedViseme(viseme)
}
```

### 5. README.md 删除 demo 链接

```diff
# README.md

- ## Demo
- <p align="center"><em>The following characters are demo examples only. They are not bundled with CyberVerse and are not provided for commercial use.</em></p>
- <p align="center">
-   <a href="docs/assets/character1.png"><img src="docs/assets/character1.png" alt="CyberVerse character selection gallery" width="100%"/></a>
- </p>
- ... 4 段 YouTube demo 视频 ...

+ ## Demo
+
+ 数字员工实时直播演示见 [docs/extension/liveact-server-deployment.md](../extension/liveact-server-deployment.md)。
+
+ 用户上传 1 张照片 + 启动 `liveact-server` Docker 容器 → 5 秒内首帧 → 30s 流式数字人视频。
+
+ **所需硬件**：NVIDIA 8GB+ GPU 或 Apple Silicon M1+ Mac。详见 § 部署文档。
```

### 6. CHANGELOG 记录

```markdown
## v1.0.27 (2026-08-08)

### 破坏性变更 (Breaking Changes)

- **删除 VRM / Live2D 主路径**：v1.0.0 ~ v1.0.22 的数字人走 VRM / Live2D，v1.0.27 起替换为 B2 真实视频输出（LiveAct 远程服务）。用户**必须**配置 `LIVEACT_SERVER_URL`（参见 [docs/extension/liveact-server-deployment.md](../extension/liveact-server-deployment.md)）。
- **删除 4 个 preset 模型**：爱丽丝 / 丽娜 / 小龙女 / demo 4 段 YouTube 视频从 README 删除。
- **删除 7 个依赖**：`@pixiv/three-vrm` / `@react-three/fiber` / `three` / `pixi.js` / `pixi-live2d-display` / `jszip` / `@types/three`。安装包减少约 50MB。

### 新增

- B2 真实视频输出（v1.0.25 已 ship）成为唯一主路径。
- `scripts/check-v1027-cleanup.sh`：v1.0.27 清理验证脚本。

### 迁移指南

1. 升级 ClawDao 到 v1.0.27
2. 启动 `liveact-server` Docker 容器（按部署文档）
3. 打开 Settings → Stage，输入 `http://localhost:50051`
4. 上传 1 张照片 → 数字人实时对话
5. **旧版 VRM 模型无法迁移到 v1.0.27**（按设计一次性删干净）
```

### 7. release.md 记录

```markdown
## v1.0.27 (2026-08-08) — 数字员工实时直播平台收官

**主题**：v1.0.x 大版本收官 v2 — 数字员工实时直播平台完整闭环。

**包含 patch**：

- v1.0.23: Provider 4 能力（omni / embedding / tts / asr 落到 providerCatalog）
- v1.0.24: 员工 A4 自演化（attemptState 引擎 + 老板页升级）
- v1.0.25: 舞台 B2 真实视频（LiveAct 远程服务）
- v1.0.26: 直播 C3 录播（workspace + 视频合成）
- v1.0.27: VRM/Live2D 清理（§10 单一机制收尾）

**破坏性变更**：

- 删除 VRM / Live2D 主路径 → 用户必须配 liveact-server
- 7 个依赖删除（安装包 -50MB）
- 4 段 demo 链接删除

**测试覆盖**：1419（v1.0.22 基线）+ 新增 ≥ 100（v1.0.23~v1.0.27）= ≥ 1519

**累计 patch tag**：

- v1.0.23（2026-07-08）
- v1.0.24（2026-07-15）
- v1.0.25（2026-07-29）
- v1.0.26（2026-08-05）
- v1.0.27（2026-08-08，主 tag）

**下一阶段**：v1.0.28+ 计划（C2 多端点推流 / 性能调优 / 历史资源清理）。
```

## 协议 / 数据结构 / 配置变更

### SQLite schema 变更

无变更（v1.0.27 只删代码 / 资源，不改 schema）。

### Settings 变更

无新增 settings（v1.0.25 已加 Stage tab）。

### Tauri commands 变更

- 删除（如果有）：`avatar_set_vrm` / `avatar_set_live2d` / `avatar_load_preset`
- 保留（v1.0.25 已加）：`liveact_*`

### `.env` 兼容

```bash
# 旧版用户可能有的 .env 变量（v1.0.27 后无效，但保留以防兼容问题）
# VRM_MODEL_PATH=...  # v1.0.27 起忽略
# LIVE2D_MODEL_PATH=...  # v1.0.27 起忽略

# 新版必填
LIVEACT_SERVER_URL=http://localhost:50051  # v1.0.27 起必须
```

## 风险、限制与未决问题

### 风险

- **R1**：用户没注意到 VRM 删除，升级后看到「没数字人」→ **缓解**：CHANGELOG 醒目 + 升级对话框 + 引导页提示
- **R2**：liveact-server 启动失败 → **缓解**：StagePanel 显示引导页（v1.0.27 唯一降级路径）
- **R3**：4 段 YouTube demo 链接删除影响 SEO / 早期推广 → **缓解**：CHANGELOG 明示 + 在新版本部署文档中加 demo GIF
- **R4**：批量 git rm 误删其他文件 → **缓解**：精确清单 + 验证脚本
- **R5**：yarn install 失败（依赖解析错误）→ **缓解**：删除依赖前先 `yarn remove`
- **R6**：跨平台 Overlay 兼容 → **缓解**：macOS / Linux / Windows 三平台 build + test 验证

### 限制

- **L1**：v1.0.27 后用户必须配 liveact-server（无 GPU 用户无法使用 B2 = 数字人不可用）
- **L2**：旧 VRM 模型不可迁移（按设计一次性删干净）
- **L3**：v1.0.27 是 breaking change，强制升级（用户必须主动升级）
- **L4**：rollback 见 §回滚思路（需要保留 VRM 兼容分支）

### 未决问题

- **Q1**：是否需要在 v1.0.27 之前发布 v1.0.27-pre-release 让用户测试？**倾向** 不需要（3 天工期，CI 已覆盖）
- **Q2**：是否需要在 v1.0.28 重新添加 VRM fallback？**倾向** 不需要（§10 单一机制必须彻底）
- **Q3**：文档中 4 段 demo 链接的替换内容？**倾向** 在 deployment doc 加 1 段新 demo GIF（B2 真实视频）

## 验证方式

```bash
# 1. 静态验证（脚本）
bash scripts/check-v1027-cleanup.sh

# 2. 类型检查
yarn typecheck  # 0 错
cargo check     # 0 错

# 3. 单元测试
yarn test       # 全过（含 v1.0.23~v1.0.26 新增）
cargo test      # 全过

# 4. 构建验证
yarn build      # 成功
cargo build --release  # 成功

# 5. 跨平台验证（CI）
# macOS / Linux / Windows 三平台 build + test

# 6. 端到端 demo
# 1. 启动 liveact-server Docker
# 2. 打开 ClawDao v1.0.27
# 3. 设置 LIVEACT_SERVER_URL
# 4. 上传 1 张照片
# 5. 5 秒内首帧
# 6. 数字人实时对话
# 7. 老板页 review A4 attempt
# 8. 录制 30 秒对话
# 9. 老板页 Recordings tab 显示
```

### 验收清单

- [ ] `bash scripts/check-v1027-cleanup.sh` 全部 PASS
- [ ] `yarn typecheck` 0 错
- [ ] `cargo check` 0 错
- [ ] `yarn test` 全部通过（保留 1419+ v1.0.22 测试 + v1.0.23~v1.0.26 新增）
- [ ] `cargo test` 全部通过
- [ ] `yarn build` 成功
- [ ] `cargo build --release` 成功
- [ ] 跨平台三平台 build + test 通过
- [ ] 安装包体积减少 ≥ 50MB
- [ ] 端到端 demo：上传照片 → 数字人实时对话 → 录制 → 老板页 review
- [ ] CHANGELOG.md 记录 v1.0.27 破坏性变更
- [ ] release.md 记录 v1.0.27 release
- [ ] ADR-023 落地
- [ ] `docs/architecture/ground-truth.md` 更新（删 VRM/Live2D 子树）

## 回滚思路

v1.0.27 是 breaking change，回滚成本较高。**建议 v1.0.27 之前不发**。

**回滚步骤**（如果 v1.0.27 发布后发现严重 bug）：

1. **立即回滚 release**：发布 v1.0.27-hotfix-1，revert 清理 commit
2. **保留清理 commit**：作为 `chore/v1.0.27-vrm-cleanup` 分支保留
3. **重新评估**：3 天内重新实施 + 测试
4. **hotfix 优先于回滚**：避免强制用户回退到 v1.0.26（同样有 VRM 残留）

**预防措施**：

- v1.0.27 之前必须：v1.0.25 B2 跑通 2 周 + 至少 50 个用户 dogfood 测试
- CI 必须 100% 通过（含 macOS / Linux / Windows 三平台）
- 至少 2 名 maintainer code review

## 后续待办

- v1.0.28+ 性能调优（C3 录播 ffmpeg 编码性能 / C2 多端点评估）
- v1.1+ C2 多端点（LiveKit / RTMP）
- v1.1+ 录播 OSS / S3 分享
- v1.1+ 字幕编辑（用户手动校正 ASR）
- v1.1+ 视频剪辑
- v1.2+ PersonaAgent 多 agent 编排

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §5 v1.0.27
- 关联 ADR：ADR-023（VRM/Live2D 一次性删干净，v1.0.27 落地时创建）
- 关联规范：[docs/coding-standards.md §10 单一机制](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.1 / §3.28 / §3.50](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.25 B2 LiveAct 远程服务（v1.0.27 跑通前置）
- v1.0.22 基线：`docs/v1.0.0-summary.md`
- v1.0.15 视频数字人 v2（被替代）：docs/plans/v1/06-multimodal-pipeline.md §v1.0.15
- v1.0.25 B2 详细：[docs/features/2026-07-16-photo-driven-stage-b2.md](2026-07-16-photo-driven-stage-b2.md)
