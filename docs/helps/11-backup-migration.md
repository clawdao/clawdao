---
title: "数据备份与迁移：把岛搬走"
type: help
audience: 普通用户
related: 01-clawdao-island-intro.md
---

# 数据备份与迁移

> ClawDao 的应用 = **本地文件夹**，搬岛 = 复制文件夹。本文带你 5 分钟搞定「备份 / 迁移到新机器 / 团队共享」3 个常见场景。

---

## 数据存在哪里

ClawDao 把所有数据都存在你的电脑本地，**不上云**：

| 数据 | 位置 |
|---|---|
| 应用（每个项目） | `~/Documents/clawdao/<project-name>/` |
| 组织配置 | `~/.clawdao/` |
| 员工记忆 / 数据库 | `~/.clawdao/databases/<org-id>.sqlite` |
| API Key | `~/.clawdao/services/<name>.env` |
| 审计日志 | `~/.clawdao/audit/<date>.jsonl` |
| 录播 | `~/Movies/clawdao/<project>/<date>/` |

📷 *待补截图*：数据位置示意图（`001-paths.png`）

> 💡 所有路径都在**用户目录**下，重装系统 / 换电脑时把它们一起带走就行。

---

## 场景 A：备份到外接硬盘

最简单的方法：

```bash
# 整岛备份
rsync -avh ~/Documents/clawdao/ /Volumes/Backup/clawdao/

# 组织配置
rsync -avh ~/.clawdao/ /Volumes/Backup/clawdao-config/

# 录播（可选，可能很大）
rsync -avh ~/Movies/clawdao/ /Volumes/Backup/clawdao-recordings/
```

或者用 ClawDao 自带：**「设置 → 数据 → 一键备份」** → 选目标磁盘 → 自动打包成 `<date>-clawdao-backup.zip`。

📷 *待补截图*：一键备份（`002-backup.png`）

> ⚠️ 备份前**先关掉 ClawDao**——避免 SQLite WAL 在写入时被打断。

---

## 场景 B：迁到新机器

按这个顺序操作：

### B.1 新机器先装 ClawDao

同 [02 5 分钟跑起来](02-quickstart-5min.md) —— 装好先不启动。

### B.2 复制数据

```bash
# 1. 应用文件夹
scp -r old-machine:~/Documents/clawdao/ ~/Documents/clawdao/

# 2. 组织配置（含记忆 / Provider）
scp -r old-machine:~/.clawdao/ ~/.clawdao/

# 3. 录播（可选）
scp -r old-machine:~/Movies/clawdao/ ~/Movies/clawdao/
```

### B.3 启动 ClawDao

启动时它会检测到 `~/.clawdao/` 已存在 → 自动恢复组织 / 员工 / Provider / 记忆。

📷 *待补截图*：启动恢复（`003-restore.png`）

> ⚠️ 如果 API Key 在旧机器**手动 shell export** 过（没走 `~/.clawdao/services/*.env`），新机器不会自动带过来——重新填一遍。

---

## 场景 C：把单个应用分享给同事

单个应用 = 单个文件夹，**最便携的分享方式**：

### C.1 打包

「应用」→ 选中要分享的应用 → 「导出」→ 选格式（`.zip` / `.tar.gz`）→ 自动打包。

📷 *待补截图*：导出应用（`004-export.png`）

### C.2 给同事

- 微信 / 邮件 / U 盘都行
- 同事收到后：「应用」→ 「导入」→ 选 `.zip`
- 应用进同事的「我的应用」列表，**记忆 / Provider 不带**（隐私隔离）

> 🔐 **默认不打包的内容**：员工记忆（`AGENT` scope）、API Key、组织级规则（`GLOBAL` scope）。需要带的话在导出对话框里勾选「包含敏感数据」。

---

## 场景 D：定期自动备份

「设置 → 数据 → 自动备份」：

| 项 | 说明 |
|---|---|
| 启用 | 开关 |
| 频率 | 每天 / 每周 |
| 保留版本 | 默认 7 个，超过自动删最旧 |
| 目标路径 | 外接硬盘 / 网盘（同步盘）挂载点 |
| 加密 | AES-256（密码保护） |

📷 *待补截图*：自动备份配置（`005-auto.png`）

> 💡 加密备份**强烈推荐**——`~/.clawdao/services/*.env` 里是明文 API Key。

---

## 数据丢失怎么办

| 情况 | 怎么救 |
|---|---|
| 在「空间」里误删了文件/文件夹 | 打开「空间」工具栏的**垃圾箱** → 找到条目 → **还原**（回到原位置）。删除的东西保留 **30 天**，到期自动清除；「彻底删除 / 一键清空」之后不可恢复 |
| 整个 `~/.clawdao/` 被清 | 用最近的备份恢复（场景 A）——垃圾箱在空间目录内，目录整个没了它也跟着没了 |
| SQLite WAL 损坏 | 启动时自动检测，提示「重建索引」——选重建 |
| 录播文件损坏 | mp4 / srt / json 三件套如果只有 mp4 损坏，srt/json 仍可读 |
| 员工记忆全丢 | 重新初始化员工，从最近的会话复盘 |

---

## 🎉 5 分钟把岛搬走：

| ✅ | 任务 | 耗时 |
|---|---|---|
| 1 | 看一眼数据存在哪 | 30 秒 |
| 2 | 跑一次「一键备份」 | 1 分钟 |
| 3 | 选 1 个应用导出 zip | 1 分钟 |
| 4 | （可选）开「自动备份」 | 2 分钟 |
| 5 | 看一眼「回收站」机制 | 30 秒 |

下一步：

- 📚 [12 常见问题 FAQ](12-faq.md) —— 各种「数据丢了」的快速问答
- 📚 [04 应用市场](04-app-marketplace.md) —— 分享后也可以发到社区市场

---

## 📷 待补截图清单

| 文件名 | 内容 |
|---|---|
| `001-paths.png` | 数据位置示意图（应用 / 配置 / 录播） |
| `002-backup.png` | 一键备份对话框（选目标） |
| `003-restore.png` | 启动时检测到已有数据 → 恢复提示 |
| `004-export.png` | 导出应用对话框（格式 + 敏感数据勾选） |
| `005-auto.png` | 自动备份配置（频率 / 保留 / 加密） |
