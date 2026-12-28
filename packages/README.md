# packages/ —— 工作区成员一览

> ⭐⭐ **哪个是主程序？**（plan 076 R2）

| 包 | npm 名 | 角色 | 发布？ |
|---|---|---|---|
| **`packages/clawdao/`** | **`@clawdao/clawdao`** | ⭐⭐ **主程序** —— 核心运行时 + CLI（`clawdao` 命令）+ gateway（`clawdao gateway start`） | ✅ **发布**（唯一发布的包） |
| `packages/web/` | `@clawdao/web` | 前端（浏览器形态下由 gateway 同源托管） | ❌ `private: true`（只构建不发布） |
| `packages/agent-sdk/` | `@clawdao/agent-sdk` | 供外部集成的 agent SDK | 视版本策略 |
| `packages/ddn-client-hub/` | `@clawdao/ddn-client-hub` | DDN 客户端桥 | 视版本策略 |
| `packages/im-gateway-generic/` | `@clawdao/im-gateway-*` | IM 网关实现（微信 / 飞书 / 钉钉等） | 视版本策略 |
| `packages/shared-types/` | `@clawdao/shared-types` | 跨层类型 | 视版本策略 |
| `packages/shared-utils/` | `@clawdao/shared-utils` | 跨层工具 | 视版本策略 |

## ⭐ 主次为什么靠命名区分（而不是靠目录层级）

⭐ **这是 yarn v1 的硬约束**：
根 `package.json` 有 `workspaces` 但**没有** `private: true` 时，yarn v1 直接报错
`Workspaces can only be enabled in private projects.`
⇒ 根目录**不能**直接当发布包
⇒ ⇒ 主程序住 `packages/clawdao/`，**源码即发布物**（不需要 staging 复制）。

⚠️ **主包 `packages/clawdao/` 不是 yarn workspace 成员**（2026-12-13 / plan 191）：
它的 `node_modules` 是指向 `deps/node_modules/`（bun 按 `deps/bun.lock` 装的生产树）
的符号链接，而 yarn v1 会顺着链接把生产树剪成残树（安装包里的 wasm 等运行时资源
随之消失）⇒ 根 `workspaces` 用**显式列表**并排除它，sidecar 依赖由
`yarn setup:sidecar` 装。它仍然是**唯一发布的包**（发布与 workspace 成员资格无关）。

⚠️ 代价（要记住）：`packages/` 下**主包与辅助包并列**，
「主次」只能靠**命名**（`clawdao` = 主程序，其余是辅助包）区分
⇒ 所以本文件与 [`docs/conventions/entity-naming-dictionary.md`](../docs/conventions/entity-naming-dictionary.md)
都**显式**写了这条。

## 运行时形态（plan 076 的目标形态）

```
npm install -g @clawdao/clawdao
clawdao gateway start      # → 起 gateway、托管前端、打开浏览器 ⇒ 完整客户端
clawdao desktop            # → 可选：拉起 Tauri 壳（托盘/浮窗/快捷键/Updater/深链）
```

- **浏览器是一等公民**：前端与 API **同源**（gateway 托管）⇒ 不需要 CORS。
- **Tauri 是可选壳**：Rust 侧只留**原生能力**（托盘 / 浮窗 / 快捷键 / Updater / 深链 / IM 侧车 / 文件），
  业务逻辑与 schema 归 sidecar（`packages/clawdao/src/server/`）。
- ⭐ **业务 DB 的唯一 schema 写入方是 sidecar** ⇒ 同一个 DB 文件**只有一份** DDL 来源
  （`packages/clawdao/migrations/*.sql`）。

## 目录速查

- `packages/clawdao/src/server/` —— gateway（Hono）：`launcher.ts`（组装）+ `routes/`（17 个路由模块）
  + `commands/`（sidecar 托管的业务命令）+ `schema.ts` / `db.ts`（schema 与连接）
- `packages/clawdao/src/cli/` —— `clawdao` 命令行（gateway / desktop / doctor / sandbox / agent / …）
- `packages/clawdao/migrations/` —— **唯一的 schema 来源**（`.sql`，由 `check:schema` 守卫）
- `packages/web/src/` —— 前端（React）
