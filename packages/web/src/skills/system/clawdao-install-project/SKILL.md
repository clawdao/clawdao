---
name: clawdao-install-project
description: Install ClawDao applications (Projects) when a user asks to install, download, or set up an app from the ClawDao ecosystem. Use when the user says things like "install video factory", "download the live streaming tool", "setup voice clone studio", or asks about adding new capabilities to ClawDao. This is a built-in skill for the ClawDao desktop app.
category: platform
---

# Install ClawDao Project

This skill handles installing ClawDao applications (Projects) from the official registry or GitHub repositories. When a user asks to install an app, follow this flow to search, download, and register it.

## When to Use

Trigger when the user expresses intent to install a ClawDao application:

| Trigger Patterns | Examples |
|-----------------|----------|
| 安装 / 下载 | "安装视频工厂", "下载直播工具箱" |
| 添加 / 引入 | "添加语音克隆工具", "引入数据分析助手" |
| 设置 / 部署 | "部署一个 AI 客服", "设置内容创作环境" |
| English | "install video factory", "download live streaming toolkit" |

## Step-by-Step Install Flow

### 1. Parse the project name

Extract the project name from the user's request. Common project names include:

| Name | ID | Description |
|------|----|-------------|
| 视频制作工厂 / 视频工厂 | `clawdao-video-factory` | 视频/音频处理工具集 |
| 直播工具箱 | `live-stream-toolkit` | 直播数字人 + 中控 |
| 数据分析助手 | `data-analysis-agent` | 数据分析和可视化 |
| AI 开发团队 | `ai-dev-team` | 虚拟软件团队模板 |
| 内容创作助手 | `content-creator` | 社媒内容创作 |
| 语音克隆工作室 | `voice-clone-studio` | 语音克隆 + TTS |

If the project name isn't in this list, search the [ClawDao App Registry](https://ddn.net/api/v1/apps) or GitHub repositories under the `clawdao` organization.

### 2. Determine the install source

Check sources in this order:

**a. Official Registry** — `https://ddn.net/api/v1/apps`
- Search with `GET /api/v1/apps?q={projectName}`
- Response includes `sourceType` (git/zip) and `sourceUrl`

**b. GitHub / GitLab** — For known ClawDao projects:
- `https://github.com/clawdao/{project-id}.git`

### 3. Choose the install location

Default: `~/ClawDaoProjects/{project-name}/`
Or the user's preferred location if specified.

### 4. Install the project

**Git clone:**
```bash
git clone {sourceUrl} {targetDir}
```

**ZIP download:**
```bash
curl -L {zipUrl} -o /tmp/{project}.zip
unzip /tmp/{project}.zip -d {targetDir}
rm /tmp/{project}.zip
```

### 5. Scan and register in ClawDao

After download, register the project in ClawDao:

```bash
# Read the project manifest
cat {targetDir}/.clawdao/project.json
```

If the manifest exists, the project is ClawDao-compatible. Registration is handled by:

**a. Sniff the project kind (Node/Python/Rust):**
- Check for `package.json` → Node
- Check for `pyproject.toml` → Python
- Check for `Cargo.toml` → Rust

**b. Write metadata to `.clawdao/project.json`:**
- Read existing manifest (if any)
- Write/update with current project info
- The `schemaVersion` should be `1`

### 6. Report success

Tell the user:
- ✅ Project installed successfully
- Location: `{targetDir}`
- How to open it: ClawDao → 我的应用 → 找到项目 → 打开

## References

### Registry API (for search)

```
GET https://ddn.net/api/v1/apps?q={query}
GET https://ddn.net/api/v1/apps/{id}
```

### ClawDao Project Structure

A valid ClawDao project has:
- `.clawdao/project.json` — metadata and protocol declaration
- `package.json` (Node) or equivalent manifest
- Protocol endpoints (for HTTP services)

### Troubleshooting

| Issue | Solution |
|-------|----------|
| Git clone fails (permission) | Use HTTPS instead of SSH |
| No `.clawdao/project.json` | Run `clawdao` → 我的应用 → 设置 → 协议配置 |
| Port conflict | Change port in `.env` or project config |
