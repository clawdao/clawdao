---
title: "安全策略与审计：员工能做什么不能做什么"
type: help
audience: 高级用户
related: 06-multi-employee.md
---

# 安全策略与审计

> ClawDao 给数字员工配了 **PolicyEngine + AuditLog + RateLimit + PathGuard + ShellEscape** 五件套，让员工能干活但不能乱来。本文讲清每一件的作用 + 怎么配置。

---

## 5 件套总览

| 组件 | 作用 | 默认值 |
|---|---|---|
| **PolicyEngine** | 拦截命令 / 文件 / 网络调用，按策略放行或拒绝 | 全部允许（dev） |
| **AuditLog** | 把所有关键 Tauri command / 沙箱事件写盘 | 开启 |
| **RateLimit** | 限流（每分钟最多调用 N 次） | 60 次 / 分钟 / 员工 |
| **PathGuard** | 文件系统路径白名单 / 黑名单 | 见下文 |
| **ShellEscape** | shell 命令注入校验 | 严格（plan 060） |

📷 *待补截图*：安全 5 件套总览（`001-stack.png`）

> ⚠️ 默认是「**沙箱模式（沙箱 + 严格 PathGuard）**」。需要开启完整权限时切换到「dev bypass」并写 audit log。详见 ADR-042 + plan 060。

---

## 第 1 步：进入「设置 → 安全」

左侧导航 → 「设置」 → 「安全」：

📷 *待补截图*：安全设置入口（`002-entry.png`）

---

## 第 2 步：PolicyEngine 策略

每个员工可以挂一条**策略**，控制：

| 维度 | 可配置项 |
|---|---|
| 文件系统 | 允许读 / 写的目录（默认 `~/Documents/clawdao/<project>/`） |
| Shell 命令 | 命令白名单 + 参数化（plan 060 shell injection validator） |
| 网络 | URL 白名单（默认仅允许 Provider API + 远程服务） |
| 工具 | MCP / Skill 调用白名单 |
| 资源 | CPU / 内存 / 文件大小上限 |

📷 *待补截图*：策略编辑器（`003-policy.png`）

> ⚠️ `sh -c "<任意字符串>"` **不再允许**——必须用命令白名单 + 参数化（plan 060 R-1）。

> 🔐 **fs:scope deny 列表**：`.ssh/` / `.aws/` / `.gnupg/` 永远在黑名单，不允许任何员工访问。

---

## 第 3 步：AuditLog 查看

「设置 → 安全 → 审计日志」 → 看到最近的关键操作：

| 字段 | 说明 |
|---|---|
| 时间戳 | UTC + 本地时区 |
| 员工 / 用户 | 谁触发的 |
| 命令 / 操作 | 具体行为 |
| 路径 / URL | 操作对象 |
| 决策 | allow / deny / shell-injection-blocked |
| 原因 | 命中了哪条策略 |

📷 *待补截图*：审计日志（`004-audit.png`）

> 💡 Audit log 默认存 `~/.clawdao/audit/`，按日期分文件。建议**每周归档**到加密盘。

---

## 第 4 步：RateLimit 限流

「设置 → 安全 → 限流」 → 给每个员工配：

- 每分钟最大调用次数
- 每天最大调用次数
- 触发限流后的行为：排队 / 报错 / 切换备用 Provider

📷 *待补截图*：限流配置（`005-ratelimit.png`）

> ⚠️ 如果经常触发限流，先看是员工循环调用还是限流值配太低——别无脑调高。

---

## 第 5 步：iframe 沙箱（如果员工用网页工具）

如果你的员工用了 `http_fetch` 之类会加载网页的工具：

- 「设置 → 安全 → 沙箱」 → 配置 iframe sandbox
- 默认 `allow-scripts + allow-same-origin` + **postMessage origin 校验**
- `clipboard-read` 允许，`clipboard-write` **禁止**（plan 056 §6.3 风险 20）

📷 *待补截图*：iframe 沙箱配置（`006-iframe.png`）

> ⚠️ 「allow-same-origin」必须配 origin 校验，否则视为配置错误，会弹警告。

---

## 6 个常见安全场景

| 场景 | 配置 |
|---|---|
| 员工要访问我的下载文件夹 | fs allow 加 `~/Downloads/` |
| 员工要调内部 git server | URL 白名单加 `https://git.mycompany.com` |
| 某个员工频繁报 429 | rate_limit 调到 120 次/分钟 |
| 审计日志太大 | 改「每日滚动 + 自动压缩」 |
| 我想完全放权给某个员工 | 策略设为「dev bypass」+ 自动写 audit |
| 误把 `.ssh/` 加进了 allow | fs:scope deny **永远优先**，会拦截 |

---

## 🎉 5 分钟给员工配好安全策略：

| ✅ | 任务 | 耗时 |
|---|---|---|
| 1 | 看一眼 5 件套默认状态 | 30 秒 |
| 2 | 给一个员工加一条 fs allow 规则 | 1 分钟 |
| 3 | 看审计日志最近 10 条 | 1 分钟 |
| 4 | 给高频员工调高限流值 | 30 秒 |
| 5 | 配 iframe sandbox origin 校验 | 1 分钟 |

下一步：

- 📚 [11 数据备份与迁移](11-backup-migration.md) —— 把审计日志一起搬走
- 📚 [12 常见问题 FAQ](12-faq.md) —— 「我的命令被拦截了」怎么办

---

## 📷 待补截图清单

| 文件名 | 内容 |
|---|---|
| `001-stack.png` | 安全 5 件套总览图 |
| `002-entry.png` | 设置 → 安全 入口 |
| `003-policy.png` | 策略编辑器（5 维配置） |
| `004-audit.png` | 审计日志列表（按时间倒序） |
| `005-ratelimit.png` | 限流配置（每个员工一行） |
| `006-iframe.png` | iframe sandbox 配置（origin 校验） |
