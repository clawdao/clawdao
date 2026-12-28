# Agent Asset Storage Paradigm — v1.0.34 Single Source of Truth

> 状态：v1.0.34 active · 2026-09-14
> 适用范围：ClawDao 全栈（Rust 后端 + 渲染端 + 共享类型）
> 配套文档：[mcp-and-skills.md](./mcp-and-skills.md)（Capability 层）

## 0. 一句话

四类 Agent 资产（**Skill / MCP / Model / Employee Template**）的存储范式目前是**四种混合**，v1.0.34 把范式收敛为「**YAML/JSON 文件为主，Redux + localStorage 仅作运行时缓存**」。本 ADR 给出当前现状、目标态、和执行约束。

## 1. 现状（v1.0.33）

| 资产 | 存储位置 | 格式 | 范式 | 评估 |
|---|---|---|---|---|
| **Skill** | `~/.clawdao/skills/<id>/SKILL.md` + `src/skills/` 内置 | Markdown + YAML frontmatter | ✅ **纯文件** | 范式最干净，Agent-native |
| **MCP** | 静态 `packages/web/src/data/mcpRegistry.json` + 用户级 `localStore` overrides + 企业级 `localStore` | JSON + localStorage | 🟡 **混合** | 静态 JSON 是"内置源"，localStore 是"用户态覆盖" |
| **Model** | `clawdao.models.v1` (localStore) + 内置 `services/llm/builtinProviders.ts` + `~/.clawdao/models.json` 桥 | localStorage + JS + JSON 桥 | 🟡 **混合** | 已向文件桥演进但 localStore 仍承担运行态 |
| **Employee Template (AgentPreset)** | `agentPreset.slice` Redux + `clawdao.agentPresets.v1` localStorage + `~/.clawdao/employee-templates/*.yaml` + 远端 Tauri `agent_preset_*` | **三套并行 + 远端** | 🚨 **最混乱** | A/B 入口数据不互通是 v1.0.33 三处 UI 重复的根因 |

## 2. 目标态（v2.0）

四类资产统一为「**文件主存储 + Redux/localStorage 仅作运行时缓存**」：

```
~/.clawdao/
├── skills/<id>/SKILL.md           # Markdown + YAML frontmatter（已有）
├── mcp/<id>.json                  # MCP 配置（含 override）
├── models/<provider>.json         # LLM 提供商配置
├── presets/<id>.yaml              # AgentPreset 主存储
└── auth.json                      # 凭证（已有）
```

每个文件 = 1 个资产，可 git 化、可手编辑、可 `clawdao asset install <file>` 同步。

## 3. v1.0.34 立即收敛（本 ADR 同步执行）

### 3.1 Skill 维持现状

- 文件路径不变（`~/.clawdao/skills/`）
- `packages/web/src/data/skills/` 仍是内置扫描源
- **不允许新增 `skillService` 之外的 skill 数据通道**

### 3.2 MCP 维持混合范式

- `mcpRegistry.json` 是只读内置源
- 用户 override 仍写 `localStore`（v1.0.10 决定）
- v1.0.34 不动存储，**但禁止在 `data/mcpRegistry.json` 之外的位置定义 system MCP**

### 3.3 Model 维持混合范式

- localStorage 是 fast-path
- `~/.clawdao/models.json` 是 sync 桥
- **v1.0.34 不动**，但禁止新增第三条通道

### 3.4 AgentPreset 强制单一源（v1.0.34 修复入口重复）

| 数据 | 主存储 | 运行时缓存 | 写入路径 |
|---|---|---|---|
| **AgentPreset** | Redux `agentPreset.slice`（shared-types AgentPreset） | localStorage `clawdao.agentPresets.v1` | thunk `createAgentPreset/updateAgentPreset/deleteAgentPreset` |
| **YAML 导出** | `~/.clawdao/employee-templates/<id>.yaml` | 无 | `packages/web/src/employees/publish.ts` `writeEmployeeTemplate`（**仅副作用，不反向同步**） |
| **Template**（组织模板） | Redux `presetLibrarySlice` 的 `templates` 字段 | store | 独立 |

**约束（ESLint 强制）：**
- ❌ 禁止 `useAppSelector((s) => s.agentPreset.xxx)`，必须用 `selectAllAgentPresets / selectAgentPresetById` selector
- ❌ 禁止新增 `agentPreset_xxx` 之外的 preset 通道
- ❌ 禁止在 `EmployeeTemplatePanel / PresetLibraryPanel` 之外创建 preset UI 入口
- ❌ 禁止在 `~/.clawdao/employee-templates/` 之外创建 preset YAML 文件

**为何保留 presetLibrarySlice：**
- `PresetLibraryPanel` 是独立组件（AgentGrid 中打开的弹窗）
- `selectAllTemplates` 给 `OrgManagerPanel`（组织模板，非 AgentPreset）
- **T4 阶段把 presetLibrarySlice 的 `AgentPreset` 部分迁移到 agentPreset.slice，只保留 Template**

### 3.5 三处"员工模板" UI 入口的唯一入口

v1.0.34 之后：

| 入口 | 状态 | 数据源 |
|---|---|---|
| 「员工管理 → 员工模板」`EmployeeTemplatePanel` | **保留** | `agentPreset.slice` |
| 「设置 → 员工模板」`TemplatesTab` | **降级为「已导出 YAML 文件列表」视图** | `local_template_list`（只读） |
| AgentGrid → `PresetLibraryPanel` | **保留** | `agentPreset.slice`（T4 迁移后） |
| 「发现」`DiscoverTab` | **保留**（DDN-Hub 远程市场，与本地范式正交） | DDN-Hub iframe |

**禁止行为：**
- ❌ 设置 → 员工模板 不再提供编辑/新建入口
- ❌ 设置 → 员工模板的"从文件导入"按钮改为"打开员工管理"

## 4. v1.0.35+ 未来工作（不在 v1.0.34 范围）

### 4.1 AgentPreset → YAML 主存储
- 把 `agentPreset.slice` 的主存储迁到 `~/.clawdao/presets/<id>.yaml`
- `createAgentPreset/updateAgentPreset/deleteAgentPreset` 改为写 YAML
- Redux 改为 fast-path 缓存，启动时从 YAML 加载

### 4.2 MCP overrides → 文件
- `mcp_override::<id>` 从 localStorage 迁到 `~/.clawdao/mcp/<id>.json`

### 4.3 Model entries → 文件
- `clawdao.models.v1` 从 localStorage 迁到 `~/.clawdao/models/<provider>.json`

### 4.4 CLI：`clawdao asset`
```bash
clawdao asset list [--kind=skill|mcp|preset|model]
clawdao asset export <id> [--format=yaml|json]
clawdao asset import <file>
clawdao asset install <url>          # 远程 + clawdao:// deep link
clawdao asset sync                   # 本地 ↔ 远程 git 同步
```

## 5. 死代码清理（v1.0.34 已执行）

T1 已删除以下孤儿模块：

| 文件 | 行数 | 原因 |
|---|---|---|
| `packages/web/src/apps/marketplace/marketplace-browser.tsx` | 200 | 硬编码 `DEMO_ITEMS`，0 引用 |
| `packages/web/src/components/AgentHub/{AgentHub,AgentDetail,AgentCard,index}.tsx` | ~600 | v1.0.23 被 `ProjectsPage + DiscoverTab` 取代 |
| `packages/web/src/components/Marketplace/{MarketBrowser,MarketAgentCard}.tsx` | ~280 | 同上 |
| `packages/web/src/store/slices/coworkSlice.ts` | 35 | 孤儿 slice，无 reducer 注册 |
| `packages/web/src/components/cowork/{CitationTooltip,KnowledgeBaseSelector}.tsx` | ~150 | cowork 视图从未落地 |
| `packages/web/src/services/ddnHubHandoff.ts` | 207 | 0 调用方，孤儿模块 |
| `packages/web/src/types/cowork.ts` | ~50 | 孤儿类型 |

总计删除：**~1,500 行死代码**。

## 6. CI 防护（v1.0.34 已加）

`scripts/find-orphan-exports.mjs`：每周扫一次"被 export 但 0 import"的模块，发现孤儿立即 fail。

## 7. 历史背景

- v1.0.10 引入 Capability 层（MCP + Skill 统一）
- v1.0.23 重写应用市场为 `ProjectsPage + DiscoverTab`，但 `AgentHub / MarketBrowser / marketplace-browser` 残留
- v1.0.27 引入 `~/.clawdao/employee-templates/` 作为 YAML 导出位置
- v1.0.30 引入 `agentPreset.slice` 作为运行时 preset
- v1.0.33 用户报告三处"员工模板" UI 入口数据不互通 → 触发本 ADR
