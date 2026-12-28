# 5 分钟上手

> 亿检智能体（ClawDao）：任何人的创意都值得被看见、被实现。Claw 是替你干活的数字员工与工具，Dao 是和你一起把创意做出来的社群。
>
> 本文只做一件事：让你在 5 分钟内把客户端跑起来、看到界面。定位与功能介绍见仓库根 [README.md](../README.md)；逐步操作帮助见 [helps/](helps/README.md)。

---

## 方式一：一条命令跑起来（推荐）

**环境要求**：Node.js 22+（≤24）。

```bash
npm install -g @clawdao/clawdao

clawdao gateway start        # 起 gateway + 托管前端 + 自动打开浏览器
```

浏览器打开的页面就是完整客户端（默认地址 `http://127.0.0.1:5291/`）。不需要 Rust，不需要构建。

可选的桌面壳（托盘 / 浮窗 / 快捷键 / 自动更新 / 深链）需要先构建桌面端，再运行 `clawdao desktop`。

---

## 方式二：从源码跑开发模式

适合要改代码、看内部实现或参与贡献的开发者。

### 前置环境

| 项 | 要求 |
|---|---|
| Node.js | 22+（≤24）— [下载](https://nodejs.org/) |
| Yarn | 1.22+（`npm install -g yarn`） |
| Rust | stable（通过 [rustup](https://rustup.rs/) 安装）。**只有要构建桌面壳时才需要**；Tauri 2 平台依赖见 [Tauri 官方文档](https://tauri.app/start/prerequisites/) |
| macOS | Xcode Command Line Tools |
| Linux | `webkit2gtk-4.1`、`libayatana-appindicator3`、`librsvg2` 等 |
| Windows | WebView2 Runtime + Visual Studio Build Tools；**项目路径必须在真 NTFS 上**（不能放 psf / OneDrive / 共享文件夹） |

### 克隆、安装、启动

```bash
git clone https://github.com/clawdao/clawdao.git
cd clawdao

yarn install        # preinstall 钩子自动跑环境校验（Windows 强校验）
yarn dev            # 浏览器形态开发服务器（自动先跑 preflight:dev）
```

终端会打印本地地址，用浏览器打开即可。第一次启动会先构建 `shared-types` / `shared-utils` 并同步 sidecar，耗时略长属正常。

要在开发模式下同时拉起 Tauri 桌面壳（需要 Rust 环境）：

```bash
yarn dev:desktop
```

### 看到什么

- 顶部是 **应用 / 员工名册 / 会话 / 工具 / 设置** 几个面板
- 在「员工名册」里选一个员工，在会话面板输入一句话，收到回复即说明跑通
- 「应用」面板可以从模板开一个新应用（空白 / 编码 / 团队 / 客服 / 内容创作等）

---

## 常用开发命令

```bash
yarn lint          # 前端静态检查
yarn typecheck     # 类型检查
yarn test          # 前端 + 桌面端测试
yarn preflight:check   # 只检查 workspace dist 是否过期，不重建
yarn rebuild       # clean + build:shared + preflight:dev（回到干净可跑状态）
```

所有 `build:*` / `dev*` / `release*` / `lint` / `test` / `typecheck` 都会自动先跑 preflight。构建与发版的完整说明（三平台构建、`yarn release` 的清理-复用规则、Tauri 2 不能跨平台交叉编译）见仓库根 README「快速开始」一节。

---

## 下一步

- **普通用户**：按 [helps/README.md](helps/README.md) 从「01 亿检智能体是什么」开始逐步阅读
- **想了解架构**：[architecture/overview.md](architecture/overview.md)
- **想接入自己的 Agent / Skill / 服务 / 模型**：[extension/](extension/)（7 篇扩展指南）
- **想做可被调用的应用**：[developer-guide-for-projects.md](developer-guide-for-projects.md)
- **AI 编码助手**：先读仓库根 [AGENTS.md](../AGENTS.md)
