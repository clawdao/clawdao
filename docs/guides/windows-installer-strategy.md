---
title: "Windows 安装器选型评估（NSIS / MSI）"
type: decision-record
status: active
date: 2026-10-14
last_updated: 2026-10-14
decision: 维持 NSIS 为默认产物；MSI 阻塞已解除且实测可打出（2026-10-14），是否切换待装机验证
sibling: docs/guides/windows-code-signing.md
sibling: docs/guides/av-false-positive-appeal.md
---

# Windows 安装器选型评估（NSIS / MSI）

> **一句话结论：MSI 的技术阻塞已经解除——2026-10-14 实测在 136 文件载荷下
> `light.exe` 一次通过，打出了合法的 53.6 MiB MSI。但"能打出来"不等于"该切过去"：
> 迁 MSI 的全部理由是"可能降低杀软误报"，这条证据至今仍只有社区反馈、没有 ClawDao
> 上的实测；同时签名 + 申诉两条路径收益更确定。
> 所以：默认产物仍是 NSIS，MSI 保持可复现（一条 env），把切换的决定权留给装机验证结果。**

> **与本文件早先版本的差别**：此前写的是"阻塞已解除但未实测"。
> 现在是"**实测已通过**"——`light.exe` OOM 这件事到此为止，不再是待验证项。
> 剩下没做的是装机行为（安装 / 升级 / 卸载 / 静默）与真实杀软环境下的误报对比。

---

## 0. 一次 Windows 发版产出什么（2026-10-15 起）

`yarn build` / `yarn release` 在 Windows 上默认产出**三个** NSIS 包
（与 macOS 默认三个 arch 对齐）：

| 产物 | 文件名 | 用途 | 自动更新 |
|---|---|---|---|
| universal | `ClawDao_<v>_universal-setup.exe` | 一个包带两份二进制，安装器按 CPU 选 | ❌ 仅首装 |
| arm64 | `ClawDao_<v>_arm64-setup.exe` | ARM64 原生（Surface 等） | ✅ |
| x64 | `ClawDao_<v>_x64-setup.exe` | Intel 原生；ARM64 上靠系统 x64 模拟 | ✅ |

> **universal 为什么不是自动更新通道**：它的架构切换只在**安装期**发生
> （`installer.nsh` 的 `customInstall` 宏），增量更新不重跑那段 NSIS 钩子。
> 让它承载更新会导致「装的时候拿到原生、更新后被换成 x64 包」。
> 详见 plan fix-08 §2.2。

编排在 `apps/desktop/scripts/ci/build-win-all.mjs`：先按架构做能力探测
（MSVC 工具 + rustup target），本机打不出来的包**跳过并提示怎么补**，
一个都打不出来才 exit 1。要缩小范围必须显式说：
`CLAWDAO_BUILD_WIN_TARGET=x64|arm64` / `CLAWDAO_BUILD_WIN_HOST_ONLY=1`。

⚠ **universal 包的装机行为仍未在真机验证过**（与 §4 阶段 1.2 同一类缺口）：
NSIS 钩子目前只有 `universal-arch-paths.test.mjs` 的字符串一致性测试守着。

---

## 1. 背景

2026-10 用户实测：火绒把 ClawDao 安装包判为「这是敲诈病毒，会勒索您的钱财」。
自然想到的假设之一是：**NSIS 自解压壳本身是杀软的高启发式分特征**，
换成 MSI（WiX 路线，无自解压）或许能从根上改善。

本文是对这个假设的完整评估。

---

## 2. NSIS vs MSI 对比清单

### 2.1 功能与用户体验

| 维度 | NSIS（现状） | MSI | 谁更好 |
|---|---|---|---|
| 安装界面语言 | ✅ 已做：`languages: ["SimpChinese","English"]` | ✅ 可做：`wix.language: ["zh-CN"]` | 平 |
| 自定义品牌图 | ✅ 已做：`headerImage` / `sidebarImage` | ✅ 可做：`bannerPath` / `dialogImagePath`，但**尺寸不同**（493×58 / 493×312），需重做图 | NSIS 已有 |
| **自定义介绍说明页** | ✅ 已交付：`MUI_WELCOMEPAGE_*` 长文案 | ❌ **WixUI 没有富文本自定义页**。营销文案只能塞进 `WelcomeDescription` 字符串，而 Tauri 不暴露 `.wxl` 覆盖 | **NSIS 不可替代** |
| 关闭占用进程 | ⚠️ 自造：taskkill + 轮询复核 + 重命名腾位 | ✅ `util:CloseApplication`，微软标准组件，带"文件正在使用"原生流程 | **MSI** |
| 文件被占用 | ⚠️ 自造：`FreeInstallFile` 改名腾位 + `/REBOOTOK` | ✅ MSI 原生：自动排期到重启时删除 | **MSI** |
| 安装权限模型 | ✅ 可 per-user，不强制 UAC | ⚠️ MSI 默认 per-machine，**强制 UAC 提权** | **NSIS** |
| 静默安装 `/S` | ✅ | ✅ `/quiet` | 平 |

### 2.2 分发与运维

| 维度 | NSIS | MSI | 谁更好 |
|---|---|---|---|
| 企业批量部署（GPO / SCCM / Intune） | ❌ 不支持 | ✅ 原生支持 | **MSI** |
| IT 部门统一白名单（按发布者签名） | ✅ 签名即可 | ✅ 签名即可 | 平 |
| 官网直链下载 | ✅ 双击即装 | ⚠️ 需 msiexec / 右键安装 | NSIS |
| 安装包体积 | 较小 | 略大（MSI 有元数据开销） | NSIS |

### 2.3 安全与杀软

| 维度 | NSIS | MSI | 谁更好 |
|---|---|---|---|
| 是否自解压释放可执行文件 | ✅ 是（dropper 典型形状） | ❌ 否（走 Windows Installer 服务） | **MSI** |
| 误报风险 | 较高 | 较低 | **MSI** |
| Authenticode 签名 | ✅ 支持（已接线） | ✅ 支持 | 平 |
| 签名后 SmartScreen 信誉积累 | ✅ 适用 | ✅ 适用 | 平 |

> ⚠️ MSI 的误报优势来自**社区反馈**，不是对 ClawDao 的实测。
> 我们手上没有"同样 payload 打成 MSI 后火绒不再报"的证据。

### 2.4 构建与工程

| 维度 | NSIS | MSI |
|---|---|---|
| Tauri 2.11 支持 | ✅ 成熟 | ⚠️ 受 WiX 3.x 限制 |
| 工具链 | Tauri 自动下载到 `%LOCALAPPDATA%\tauri\NSIS`（已就绪） | Tauri 自动下载 `wix311-binaries.zip` 到 `...\WixTools`（国内网络易超时） |
| 自定义扩展方式 | `installer.nsh`，Tauri 直接 include | `wix.template`（接管整个 main.wxs）或 `fragmentPaths`（只加片段） |
| 调试友好度 | 高（makensis 可本地 harness 编译，见 `check-nsis-hooks.mjs`） | 低（需完整 tauri build 才能验证，约半小时起） |

---

## 3. 🔴 阻塞项：WiX light.exe OOM

### 3.1 证据

仓库里**三处独立记录**指向同一结论：

| 位置 | 记录 |
|---|---|
| `apps/desktop/scripts/ci/build-desktop.mjs:263-271` | v1.0.28+：WiX 3.14 32 位链接器处理不了 agent-server 的 2 万+ 文件，main.wixobj 膨胀到 ~45 MB，light.exe 直接 OOM，表现为 Tauri 的误导性报错「failed to run light.exe」。**Windows 只出 NSIS。** |
| `apps/desktop/scripts/ci/build-win.mjs:144-147` | 同上，`--bundles nsis` |
| `docs/guides/dev-environment-prerequisites.md:51,279` | 「~~WiX~~ **别装**。WiX 3.14 的 32 位链接器处理不了 2 万+ 文件」；「`failed to run light.exe` → **别修这个**，WiX 路径已被禁用」 |

### 3.2 现状数据（2026-10-14 实测）与**阻塞已解除且已验证**

| 指标 | 裁剪前 | 裁剪后 |
|---|---|---|
| `resources/embedded/agent-server` 文件数 | 11,739 | — |
| 旧裁剪（npm 测试夹具）后进包文件数 | 10,197 | — |
| **发布裁剪（丢 `deps/node_modules`）后进包文件数** | — | **136**（实测 `resources/embedded` 全量） |
| 发布包体积 | 147.1 MiB | 大幅下降 |

#### 阻塞是怎么解除的

关键事实：`bin/launcher.js` 由 `bun build src/launcher.ts --outfile bin/launcher.js --target bun`
生成，**已经把整个模块图内联**（实测 3,049 个模块 / 11.69 MB 单文件）。
`setup-embedded-services.cjs` 自己就写着 *"Production is unaffected: `bin/launcher.js` is
Bun-built with everything inlined."*

**2026-10-14 隔离验证**：只保留 `manifest.json` + `bin/launcher.js` 的干净目录里跑生产同款
`bun run bin/launcher.js`：

| 检查 | 结果 |
|---|---|
| `GET /api/health` | HTTP 200 `{"status":"ok",...}` |
| `GET /api/runtimes` | 正常（正确报告 bun.exe 未随目录提供） |
| `POST /api/scripts/run`（memory-extract） | `{"success":true,...}` |

即 `deps/node_modules` 那 ~11,600 个文件在发布产物里**从来没人读过**。

实现：`apps/desktop/scripts/lib/prune-embedded-deps.cjs` 的 `dropDepsForProductionBundle()`，
由 `CLAWDAO_BUNDLE_PRUNE_DEPS=1` 显式开启，四个发布构建脚本
（`build-desktop` / `build-win` / `build-mac` / `build-linux`）都设了它。

**必须 opt-in 的原因**：`tauri dev` 跑的是同一个 setup 脚本，而 dev 与 release 现在共用
同一个 bundle `bin/launcher.js`（`bun build --target bun` 的产物）—— 它需要
`deps/node_modules` 完整存在才能把 `hono` / `croner` / `pino` 等整张图 inline 进去。
默认开启会直接打断 dev 循环（bundle 造不出来）。
`yarn dev:desktop` 直连 `tauri dev`，根本不经过那四个构建脚本。

> ⭐ 2026-10-23（plan 076）：dev 曾有一条独立的 node 运行时路径
> （`bin/launcher.node.js` + 系统 node），那条 bundle 把依赖**故意外置**、运行时才解析。
> 该路径已删除，dev/release/npm 包三种形态统一为 **bun**。

#### 补充：也验证了 `bun build --compile`

单文件可执行方案同样可行，作为 §5 的备选路径已验证可行：

```
bun build --compile src/launcher.ts --outfile agent-server.exe
→ 11.2s / 3,048 modules / 93.2 MB 单个 exe
```

在只含 `agent-server.exe` + `manifest.json` 的干净目录中，`/api/health`、`/api/runtimes`、
`/api/scripts/run` 全部正常。

**当前没有采用它**，因为它要改 Rust 的 spawn 路径（`manifest.entry` 语义从"脚本"变成
"二进制"），而 `dropDepsForProductionBundle` 达到同等文件数效果、零运行时改动。
若将来还想再瘦身（去掉 `bin/bun.exe` 之外的一切），再上 `--compile`。

#### ✅ 实测结论（2026-10-14）：`light.exe` 不再 OOM，MSI 打出来了

**这是本节最重要的一段。** 在 136 文件的发布载荷下跑真实的
`tauri build --bundles msi --target aarch64-pc-windows-msvc`：

```
Finished [tauri_bundler::bundle] 1 bundle at:
  ...\target\aarch64-pc-windows-msvc\release\bundle\msi\ClawDao_1.0.32_arm64_zh-CN.msi
```

| 指标 | 值 |
|---|---|
| 产物 | `ClawDao_1.0.32_arm64_zh-CN.msi` |
| 体积 | 53.6 MiB（56,189,832 字节） |
| 文件头 | `D0 CF 11 E0 A1 B1 1A E1`（OLE2 复合文档，合法 MSI） |
| 进包载荷 | 136 文件（`resources/embedded` 全量） |
| 语言 | `zh-CN`（`wix.language` 生效） |

**v1.0.28 记录的"WiX 3.x 32 位链接器处理不了万级文件"是真的，
但它从来不是 Tauri 的 bug，只是我们自己的载荷太大。** 载荷瘦到 ~136 文件后，
同一个 32 位 `light.exe` 一次通过。

> ⚠ **本次实测不覆盖的部分**（不要外推）：架构是 **aarch64**（本机只有
> `aarch64-pc-windows-msvc` rustup target）；**没做安装 / 升级 / 卸载 / 静默安装的
> 装机验证**；**没有真实杀软环境可验证误报是否消失**（§4 阶段 1.3 仍待做）。
> WiX 的文件处理与 CPU 架构无关，所以"不 OOM"这个结论可以外推到 x64。

#### 走通这次实测踩掉的两个坑（都不在 MSI 本身）

**坑 1：WiX 工具链下不下来（GitHub 被墙）**

Tauri 自己从 `github.com/wixtoolset/wix3` 下载 `wix314-binaries.zip`，本机连不上，
报 `failed to bundle project 'timeout: global'`——看起来像打包 bug，其实是网络。

两条解法（都验证过）：

1. **预置目录**（本机实测用的）。Tauri 的判断逻辑是
   （`crates/tauri-bundler/src/bundle/windows/msi/mod.rs`）：

   ```rust
   let wix_path = dirs::cache_dir().join("tauri").join("WixTools314");
   if !wix_path.exists() { get_and_extract_wix(&wix_path)?; }
   else if WIX_REQUIRED_FILES.iter().any(|p| !wix_path.join(p).exists()) { /* 删了重下 */ }
   ```

   目录存在且 10 个必需文件齐全就**完全跳过下载**，所以把
   `%LOCALAPPDATA%\tauri\WixTools314` 填好即可。
   ⚠ 走镜像下载时**必须用 Tauri 源码里写死的 `WIX_SHA256` 校验**
   （`6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31`）——
   镜像不是可信来源。本机经 `ghproxy.net` 取回的字节与该 SHA256 **完全一致**。

2. **让 Tauri 自己走镜像**（更干净，推荐）：

   ```powershell
   $env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE = "https://<镜像>/<owner>/<repo>/releases/download/<version>/<asset>"
   # 或简单前缀替换：
   $env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://<镜像>"
   ```

   Tauri's `http_utils.rs` 会用这两个变量改写 `https://github.com/...` 的下载 URL，
   且**下载后照样做 SHA256 校验**。对 NSIS / linuxdeploy / WiX 一律生效。

**坑 2：`signCommand` 的脚本路径写错，报成毫无线索的 `failed to run node`**

修 `bundle.windows.signCommand` 之后，MSI 构建直接卡在签名这一步：

```
failed to bundle project `failed to run node`
```

连着两次完整构建（每次 5~8 分钟）都没定位，最后靠 `tauri build -v` 才看到真相：

```
Running `node  scripts/ci/sign-windows-artifact.mjs <abs path>`
Error: Cannot find module 'C:\Projects\clawdao\apps\desktop\src-tauri\scripts\ci\sign-windows-artifact.mjs'
```

**Tauri 在打包阶段把 cwd 切到了 `apps/desktop/src-tauri`**，而不是构建脚本给的
workspaceRoot（`build-win.mjs` 给的是 `apps/desktop`）。而 `sign_command_custom()`
只在 `path.exists()` 为真时才把相对路径转成绝对路径，否则原样透传：

```rust
let cwd = std::env::current_dir()?;          // ← 打包时是 src-tauri
if path.exists() && path.is_relative() {
  cmd.arg(cwd.join(path));                    // 解析得通才转绝对
} else {
  cmd.arg(arg);                               // 否则交给 node 自己解析
}
```

于是配置里的路径要相对 **src-tauri** 写（`../scripts/ci/sign-windows-artifact.mjs`）。

为什么难查——三个坑叠在一起：

1. `output_ok()` 对**非零退出**只回 `failed to run <program>`；spawn 失败反而会给真正的
   io 错误。所以"failed to run node"实际含义是"node 跑了但非零退出"。
2. 它**只在命令成功时**才打 stdout，失败时子进程输出一个字都不给。
3. 失败分支的 stdout/stderr 挂在 **debug 级**，不加 `-v` 全都看不到。

**已加守卫**：`tauri-config-schema.test.mjs` 的
「signCommand 的脚本路径按 tauri 项目目录（src-tauri）解析」一组（4 项），
断言配置里的路径从 src-tauri 出发真实存在。脚本一旦被挪动，测试立刻红，
而不是等到某次发版。**下次再遇到 `failed to run xxx`，第一反应加 `-v`。**

### 3.3 为什么不能顺手绕开

1. **Tauri 2.11 只用 WiX v3。** `WixConfig` 里没有 `wixVersion` 选项，
   Tauri 自己下载并调用 `wix311-binaries` 里的 32 位 `light.exe`。
   **64 位链接器（WiX v4/v5）在 Tauri 2 的 bundler 里不存在**，无法切换。
2. **`wix.template` 换不掉链接器。** 接管整个 `main.wxs` 仍然由 light.exe 链接，
   崩溃点在链接器本身，不在模板。
3. **绕开 Tauri bundler 手写 WiX 4/5 构建**是可行的，但那是另一个量级的工程
   （要手工维护全部 File/Component/Feature 声明、升级逻辑、卸载逻辑），
   且**换来的仍是同一个不确定的误报收益**。

---

## 4. 任务清单

### 阶段 0：已完成（2026-10-14）

| # | 任务 | 状态 | 说明 |
|---|---|---|---|
| 0.1 | 修 `signCommand` 字段名 `command` → `cmd` | ✅ | P0：写错会让**整个 tauri.conf.json** 校验失败，所有 tauri CLI 命令直接报错 |
| 0.2 | 新增 `tauri-config-schema.test.mjs` | ✅ | 13 项，spawn 真 CLI 用真 schema 校验；已用变异测试验证能抓到 0.1 那个 bug |
| 0.3 | 锁定 `wix.upgradeCode` | ✅ | `b4bfbd0c-4f68-5bf5-b8cd-4470d92bd258`。不锁的话改 productName 会静默换 GUID → 用户装出两个 ClawDao |
| 0.4 | 预置 `wix.language: ["zh-CN"]` | ✅ | 未启用时为惰性配置，启用即生效 |
| 0.5 | 显式设置 `bundle.publisher: "ClawDao Labs"` | ✅ | 不设的话 MSI Manufacturer 会退化成 identifier 第二段（现标识 `net.clawdao` 时为 `clawdao`） |
| 0.6 | 守卫测试钉死"构建脚本仍排除 MSI" | ✅ | 防止有人"顺手优化"时无声打开一个**尚未装机验证**的路径 |

### 阶段 1：MSI 可行性实测

| # | 任务 | 成本 | 产出 | 状态 |
|---|---|---|---|---|
| 1.1 | 跑真实 `tauri build --bundles msi` | 30–60 分钟 | light.exe 到底 OOM 不 OOM 的**实证** | ✅ **已通过**：136 文件载荷下 `light.exe` 一次通过，产出 53.6 MiB 合法 MSI（§3.2） |
| 1.2 | 验证安装 / 升级 / 卸载 / 静默安装 | 1 小时 | 完整可用性结论 | ⬜ 未做（需真实装机） |
| 1.3 | 验证杀软是否仍报 | 需真实装机环境 | **本项目唯一缺失的关键证据** | ⬜ 未做 |
| 1.4 | 重做 493×58 / 493×312 品牌图 | 30 分钟 | MSI 品牌资产 | ⬜ 未做（MSI 未启用，不急） |
| 1.5 | 决定引入说明页（`.wxl` 覆盖或放弃该文案） | — | 产品决策 | ⬜ 未做 |

**怎么复现 1.1**（默认产物仍是 NSIS，MSI 要显式开）：

```powershell
# Windows（需先 rustup target add <triple>）
$env:CLAWDAO_BUILD_WIN_BUNDLES = "msi"
yarn build:win:arm64        # 或 :x64
```

> ⚠ 这条路径**必须经由 `build-win.mjs`**（不能手敲 `tauri build`）：`ring` 在 win-arm64
> 上强制用 clang 编 C 代码，需要 MSVC 的 INCLUDE/LIB/Path 注入，否则编译二十多分钟后
> 以 `fatal error: 'assert.h' file not found` 收场。
> ⚠ 首次跑还要能下载 WiX 工具链，见 §3.2「坑 1」。

### 阶段 2：只有 1.1 通过才有意义

| # | 任务 |
|---|---|
| 2.1 | 把 `util:CloseApplication` 写进 WiX fragment，替换 NSIS 侧自造的 taskkill 逻辑 |
| 2.2 | 保留 NSIS 作为 per-user 消费通道（MSI 强制 UAC） |
| 2.3 | `build-win.mjs` / `build-desktop.mjs` 双产物编排 |
| 2.4 | `consolidate-bundles.mjs` 增加 `.msi` 归集 |
| 2.5 | `upload-release.mjs` / `generate-manifest.mjs` 增加 MSI 产物 |
| 2.6 | ARM64 MSI 支持验证 |

---

## 5. 结论与建议

### 5.1 阻塞已解且实测通过，但仍**不切默认产物**

演进路径：v1.0.28「有硬阻塞，不建议」→ 裁剪后「阻塞已解，可启动实测」→
**现在「实测已通过（§3.2），但核心动机仍未验证，所以仍不切默认」**。

理由：

1. **技术侧已经没有反对理由了。** `light.exe` 在 136 文件载荷下一次通过，
   打出合法的 53.6 MiB MSI。v1.0.28 的 OOM 记录**不再是反对迁 MSI 的依据**。
2. **核心动机仍未验证。** 迁 MSI 的全部理由是"可能降低杀软误报"，
   这条证据是社区反馈，不是 ClawDao 上的实测（§4 阶段 1.3 未做）。
   签名 + 申诉两条路径**已经在推进且收益确定**。
3. **迁过去会丢功能。** 自定义介绍说明页在 WixUI 里没有等价物（§2.1），
   且 MSI 默认 per-machine 会强制 UAC。用户已确认可以接受这两个代价，
   但"可以接受"不等于"值得现在做"—— 收益还没被证明。
4. **装机行为完全没验证过**（§4 阶段 1.2）：安装 / 覆盖升级 / 卸载 / 静默安装
   四条路径一条都没在真机上跑过。把没验证过的安装器推给用户，
   代价是"用户升级失败"这种比误报更严重的问题。

**默认产物继续是 NSIS**，MSI 通过 `CLAWDAO_BUILD_WIN_BUNDLES=msi` 一条 env 保持可复现。

### 5.2 真正该做的事

按投入产出排序：

| 优先级 | 动作 | 状态 |
|---|---|---|
| P0 | Authenticode 签名（`signCommand` 已就绪，配证书即可） | 待采购证书 |
| P0 | 误报申诉（火绒 / 微软 / 360），见 `av-false-positive-appeal.md` | 模板已就绪，待提交 |
| P1 | payload 瘦身 —— npm 测试夹具 | ✅ 已 ship |
| P1 | payload 瘦身 —— 发布裁剪丢掉 `deps/node_modules`（10,197 → 136 文件） | ✅ 已 ship |
| P2 | WiX v4/v5 升级路径：查证结论是 **Tauri 无计划迁移**（[#10348](https://github.com/tauri-apps/tauri/issues/10348) 仍 Open，Tauri lead 2026-07-06 明说 "Not a priority atm"，且要先做 tauri v3/GTK4） | ✅ 已查证 |
| P2 | 阶段 1.1 MSI 可行性实测 | ✅ **已通过** |
| P2 | 阶段 1.2 装机行为验证（安装 / 升级 / 卸载 / 静默） | ⬜ 待做，需真机 |
| P2 | 阶段 1.3 真实杀软环境下 MSI 是否仍误报 | ⬜ 待做，需装机环境 |
| P3 | 若 1.3 显示 MSI 确实不再误报，再启动阶段 2 | 依赖 P2 |

### 5.3 什么时候该重新评估 MSI

同时满足才值得重启：

- AV 申诉 + 签名落地后，误报**仍然严重**（即 §4 阶段 1.3 的假设被证明成立）；
- 愿意接受自定义介绍页消失 + UAC 提权。

> 原文第二条"内嵌服务文件数降到千级"已作废——2026-10-14 实测证明**136 个文件就够**，
> 文件数不再是 MSI 的门槛（它当初只是我们自己的载荷太大）。

---

## 6. 维护

- **创建**：2026-10-14
- **2026-10-14 更新**：§3.2 阻塞已由发布裁剪解除（10,197 → ~140 文件）；
  §5.1 结论从"不建议迁"调整为"阻塞已解，可启动实测，但不必立刻切默认"
- **2026-10-14 更新（实测后）**：
  - §3.2 补入**实测结论**：`light.exe` 在 136 文件载荷下一次通过，产出 53.6 MiB
    合法 MSI（`ClawDao_1.0.32_arm64_zh-CN.msi`，OLE2 头校验通过）。
  - §3.2 补入走通实测踩掉的两个坑：WiX 工具链 GitHub 被墙（两种解法）、
    `signCommand` 路径相对 **src-tauri** 解析（否则报成 `failed to run node`）。
  - §4 阶段 1.1 标记 ✅；1.2 / 1.3 明确标注"未做"。
  - §5.1 结论从"阻塞已解，可启动实测"推进为"**实测已通过，但核心动机仍未验证，
    仍不切默认产物**"；§5.3 作废"文件数降到千级"这条（136 个就够）。
  - §3.1 的 v1.0.28 记录**保留但降级为历史**——它描述的 OOM 是真的，
    但成因是我们的载荷太大，不是 Tauri / WiX 的缺陷，且已不复现。
- **重评估触发**：任一成立即更新本文
  - §3.1 三处记录中任何一处被移除（说明有人试过并改主意了）
  - Tauri 升级到支持 WiX v4 的版本（当前查证结论：无计划，见 [#10348](https://github.com/tauri-apps/tauri/issues/10348)）
  - §4 阶段 1.2 / 1.3 的装机验证出结果
- **关联**：[`windows-code-signing.md`](windows-code-signing.md) /
  [`av-false-positive-appeal.md`](av-false-positive-appeal.md) /
  [`dev-environment-prerequisites.md`](dev-environment-prerequisites.md)