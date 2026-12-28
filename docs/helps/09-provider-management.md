---
title: "Provider / 模型管理：换大脑、改 API Key"
type: help
audience: 中级用户
related: 03-init-wizard.md
---

# Provider / 模型管理

> 想给某个员工换更聪明的大脑？想临时加一个国内模型？本文带你 5 分钟搞定 Provider 和模型的增删改。

---

## 什么是 Provider

Provider = **大模型来源**（员工的大脑）。ClawDao 内置 35+ Provider：

| 厂商 | 协议 |
|---|---|
| 自研 7 家 | 自研 gateway（clawdao-gateway） |
| Pi 内置 26 家 | OpenAI / Anthropic / DeepSeek / Gemini / Qwen / Groq / OpenRouter / … |
| 第三方 2 家 | 自定义 HTTP / OpenAI 兼容 |

📷 *待补截图*：Provider 列表（`001-list.png`）

> ⚠️ 5 个 capability（chat / embedding / tts / asr / vision）**复用现有 Provider 字段扩展**——不会引入新 Provider 类型。

---

## 第 1 步：进入「设置 → 模型管理」

左侧导航 → 「设置」 → 「模型管理」：

📷 *待补截图*：模型管理入口（`002-entry.png`）

---

## 第 2 步：添加新 Provider

点「**+ 添加 Provider**」：

1. 选厂商（OpenAI / Anthropic / Gemini / DeepSeek / Qwen / 自定义 OpenAI 兼容）
2. 填 **API Key**（粘贴）
3. 选 **API 协议**（OpenAI / Anthropic / Gemini / 自定义）
4. 填 **Base URL**（自建代理 / 国内镜像时填）
5. 点「**检查**」→ 通过 → 保存

📷 *待补截图*：添加 Provider（`003-add.png`）

> 🔐 **API Key 保存位置**：`~/.clawdao/services/<name>.env`，权限 `0600`。详见 plan 060 W3-3。

> 💡 Base URL 留空 = 走官方；想用国内代理（如 DeepSeek 官方 / 火山方舟 / 月之暗面），填对应 URL 即可。

---

## 第 3 步：给员工绑定 / 切换大脑

「员工」 → 选中员工 → 「大脑」下拉：

- 列出当前所有可用模型（按 Provider 分组）
- 选一个 → 立即生效
- 新对话用新大脑，旧对话保留原大脑的历史

📷 *待补截图*：切换大脑（`004-switch.png`）

> ⚠️ 切换大脑后，员工**记忆 / Prompt 不变**，只是底层推理换了。

---

## 第 4 步：测试连通性

「模型管理」→ 选中 Provider → 「**测试**」按钮：

- 跑一个 5 token 的 ping 请求
- 显示延迟 / 状态码 / 返回内容
- 失败时给错误原因（401 / 网络 / 模型不存在）

📷 *待补截图*：测试连通性（`005-test.png`）

> 💡 每月 1 号 ClawDao 自动跑一次「全 Provider 健康巡检」，结果写到 audit log。

---

## 第 5 步：删除 Provider

「模型管理」→ 选中 Provider → 「删除」：

- 二次确认：「将影响 N 个员工，确定？」
- 删除后该 Provider 下所有模型从下拉消失
- 历史对话**不删**，但无法继续用

📷 *待补截图*：删除 Provider（`006-delete.png`）

> ⚠️ 如果某员工**唯一**的大脑被删，该员工无法继续对话——系统会提示先绑其他大脑。

---

## 进阶：自定义 OpenAI 兼容服务

如果你自己跑了一个 OpenAI 兼容的 LLM 服务（如 vLLM / Ollama / LocalAI）：

1. 「+ 添加 Provider」 → 厂商选「**自定义 OpenAI 兼容**」
2. Base URL 填 `http://localhost:11434/v1`（Ollama 示例）
3. API Key 留空（或填 `ollama` 占位）
4. 模型名填本地模型（如 `qwen2.5:32b`）
5. 点「检查」

📷 *待补截图*：自定义 Provider（`007-custom.png`）

> 💡 ClawDao 完全支持本地推理——核心功能**离线可用**，云端 LLM 走可选 Provider。

---

## 🎉 5 分钟搞定大脑切换：

| ✅ | 任务 | 耗时 |
|---|---|---|
| 1 | 进入「设置 → 模型管理」 | 30 秒 |
| 2 | 添加一个新 Provider（贴 Key + 检查） | 1 分钟 |
| 3 | 给某个员工切换大脑 | 30 秒 |
| 4 | 跑一次测试连通性 | 1 分钟 |
| 5 | （可选）加一个本地 Ollama Provider | 2 分钟 |

下一步：

- 📚 [10 安全策略与审计](10-security-policy.md) —— 谁能用哪些 Provider
- 📚 [12 常见问题 FAQ](12-faq.md) —— 「Key 配了但一直 401」怎么办

---

## 📷 待补截图清单

| 文件名 | 内容 |
|---|---|
| `001-list.png` | 模型管理首页（Provider 列表） |
| `002-entry.png` | 设置 → 模型管理 入口 |
| `003-add.png` | 添加 Provider 对话框（5 字段） |
| `004-switch.png` | 员工大脑下拉选择 |
| `005-test.png` | 连通性测试结果（延迟 / 状态） |
| `006-delete.png` | 删除确认对话框 |
| `007-custom.png` | 自定义 OpenAI 兼容 Provider 配置 |
