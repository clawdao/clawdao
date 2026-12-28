---
title: "杀毒软件误报申诉 SOP"
type: how-to
status: active
date: 2026-10-14
last_updated: 2026-10-14
sibling: docs/security/product-nature-statement.md
---

# 杀毒软件误报申诉 SOP

> **背景**：ClawDao 因"安装器释放可执行文件 + 主程序具备代码执行能力"的形态，
> 被火绒等启发式引擎判为病毒（实测命中"这是敲诈病毒，会勒索您的钱财"）。
> 本文给出**可复用的申诉流程 + 各家正文模板 + 哈希取证步骤**。
>
> 申诉正文的事实依据来自
> [`docs/security/product-nature-statement.md`](../security/product-nature-statement.md)（对外产品性质与安全声明）。
>
> ⚠️ **三条纪律**：
> 1. **先取证再申诉**。没有 SHA256 和威胁名称的申诉，厂商分析师定位不到样本，必被退回。
> 2. **不得夸大安全能力**。产品性质声明 §6 已列明四项已知局限，**照实保留**。
>    夸大被识破 = 本次及后续全部申诉被拒。
> 3. **签名不替代申诉**。签名提高申诉通过率，但未签名期间的误报仍需逐版本申诉。

---

## 1. 申诉前必须准备的信息

### 1.1 必填清单

| 项 | 说明 | 从哪来 |
|---|---|---|
| **文件 SHA256** | 安装包 + 关键内层文件的哈希 | §2 |
| **威胁名称** | 杀软显示的完整检测名（如 `Trojan/Win32/Ransom`） | 杀软界面截图 |
| **命中规则名** | 若杀软可显示规则名，一并记录 | 火绒"安全日志"详情页 |
| **产品版本** | `1.0.32` | `package.json` |
| **文件大小** | 安装包字节数 | 文件属性 |
| **下载来源** | 官网直链 URL | 官网 |
| **平台信息** | Windows 版本、系统架构、是否 ARM64 | 系统设置 |
| **厂商联系人** | 技术负责人姓名 + 企业邮箱 + 电话 | 公司信息 |

> 🔴 **威胁名称和规则名是最容易漏、也最致命的一项。**
> 厂商分析师在云端按 hash 检索样本，检索不到就退件；而误报往往是
> **规则名 + 文件哈希**的组合命中，只给哈希不给规则名，分析师无法定位判定依据。
> 提交前务必从杀软日志里把这两项抄出来。

### 1.2 可选加分项

- VirusTotal 报告链接（多数厂商分析师会先看）
- 已完成的代码签名证书信息（若有）
- 同类已放行先例（如"某国产 IDE / 某本地 AI 助手"已通过同类申诉）
- **产品开源或可审计的部分**（ClawDao 闭源，此项不适用，不要编）

---

## 2. SHA256 取值步骤

### 2.1 取安装包哈希（最关键）

在**下载下来的那个文件**上取哈希，不要对构建产物目录里的取（两者可能因重新打包而不同）。

```powershell
# 方式 A：PowerShell 内置（推荐，Windows 5.1+ 都有）
Get-FileHash -Algorithm SHA256 "$env:USERPROFILE\Downloads\ClawDao_1.0.32_x64-setup.exe"

# 方式 B：certutil（任何 Windows 都可用，便于粘贴给第三方）
certutil -hashfile "$env:USERPROFILE\Downloads\ClawDao_1.0.32_x64-setup.exe" SHA256
```

输出示例：

```
算法 SHA256 的哈希:
<64 位十六进制>
```

### 2.2 取内层文件哈希（部分厂商要求）

误报常由内层某个可执行文件触发，把这些也一并取上：

```powershell
$setup = "$env:USERPROFILE\Downloads\ClawDao_1.0.32_x64-setup.exe"

# 直接从安装包内读取，不安装也能取证（NSIS 用 7-Zip 即可）
# 7z l $setup                 # 先列目录结构
# 7z x $setup -o"$env:TEMP\clawdao-inspect"   # 解到临时目录后取哈希

# 已安装的话，直接取
Get-FileHash -Algorithm SHA256 "C:\Program Files\ClawDao\ClawDao.exe"
Get-FileHash -Algorithm SHA256 "C:\Program Files\ClawDao\embedded\agent-server\bin\bun.exe"
```

> **为什么两个都要给**：安装包整体是 NSIS 自解压壳，厂商先审壳；
> 若怀疑是内层 `bun.exe`（单文件运行时，自解压+含解释器，天然高启发式分），
> 只有内层哈希能让分析师定位到真正的判定对象。

### 2.3 在 VirusTotal 查一遍

把 SHA256 贴到 <https://www.virustotal.com>，看有多少引擎报毒。

- **0/70 左右引擎报毒** → 典型误报，直接引用报告链接
- **大量引擎报毒** → 先自检：安装包里是否混入了不该有的文件（npm 测试夹具、示例项目、
  调试脚本等）。**先清理再申诉**，否则分析师会顺着查出真实问题，申诉直接失效

### 2.4 批量取值脚本

需要一次取多个文件时：

```powershell
Get-ChildItem "C:\path\to\dir" -Recurse -Include *.exe,*.dll,*.msi,*.zip |
  Get-FileHash -Algorithm SHA256 |
  Select-Object Hash, Path |
  Export-Csv "$env:USERPROFILE\Desktop\clawdao-hashes.csv" -NoTypeInformation -Encoding UTF8
```

---

## 3. 申诉渠道（已核实，2026-10-14）

| 厂商 | 渠道 | 用途 | 备注 |
|---|---|---|---|
| **火绒** | 邮件 `seclab@huorong.cn` | **样本上报（首选）** | ⚠️ **不是 `service@huorong.cn`**（那是客服邮箱）。附件为 zip，**默认密码 `infected`**；密码非默认需在邮件中同时提供 |
| **火绒** | <https://bbs.huorong.cn> → 官方服务 → **病毒查杀问题反馈** | 论坛帖 | **需注册账号，且该板块登录前隐藏**。官方运营专员通常当日回帖并转交分析，可 @火绒工程师 |
| **火绒** | 微信公众号「火绒安全」→ 私信 → 人工客服 | 人工通道 | 周一至周五 9:30–18:30 |
| **火绒** | 400-998-3555（按 1 或 0） | 电话 | 语音 |
| **微软 Defender** | <https://www.microsoft.com/en-us/wdsi/filesubmission> | **提交误报** | **需微软账号**；影响面最广，Defender 误报会影响 SmartScreen 信誉 |
| **微软 企业** | <https://security.microsoft.com/reportsubmission> | 企业 MDE/MDB 客户 | 需购买并分配权限 |
| **360** | <https://open.soft.360.cn/report.php> | **仅误报** | 开发者平台 |
| **360** | 邮件 `opensoft@360.cn` | 仅误报 | `opensoft` 明确只收误报；漏报走别的邮箱，别混 |
| **腾讯电脑管家** | 客户端「安全」→「样本举报」 | 样本举报 | V17/V18 路径不同，V18 极简版在「更多工具」 |
| **卡巴斯基** | <https://opentip.kaspersky.com/> | 样本提交 | 要求压缩成 zip，**密码 `virus`** |
| **卡巴斯基** | <https://support.kaspersky.cn/b2c/cn> | 中文支持 | 据社区反馈走此渠道通常**有答复**，效率好于纯邮件 |
| **ESET** | 邮件 `samples@eset.com` | 样本提交 | zip 密码 `infected`；主题写 `False positive` |
| **Avast** | <https://www.avast.com/report-false-positive> | 仅误报 | — |
| **Bitdefender** | 官方表单 | 样本提交 | 社区反馈：邮件通道常无中文环境回复慢，**表单最快** |

> **提交顺序建议**：火绒（邮件 + 论坛双投，国内用户受影响最大）→ 微软（影响 SmartScreen 信誉）
> → 其余按用户反馈的实际拦截情况补。每个版本重新提交，不要攒。

---

## 4. 正文模板

### 4.1 通用正文（三家通用主体）

> 以下模板中 `{...}` 为占位符，提交前替换。**`[已知局限]` 段落必须保留**，见纪律 2。

---

**主题**：`【误报申诉】ClawDao 1.0.32 安装包 —— 本地 AI Agent 运行平台，非恶意软件`

---

各位安全分析师老师好：

我是 ClawDao（亿检智能体，ClawDao Labs）的技术负责人，就以下误报提交申诉，恳请复审。

**一、样本信息**

- 文件名：`ClawDao_1.0.32_x64-setup.exe`
- 文件大小：{文件字节数} 字节
- SHA256：`{SHA256}`
- 官方下载地址：{官网下载链接}
- 贵方检测名称：`{威胁名称，如 Trojan/Win32/Ransom}`
- 命中规则名：{规则名，如有}
- 操作系统：Windows {版本}（{x64 / ARM64}）

**二、产品是什么**

ClawDao 是一个**本地优先的数字员工运行平台**。它的核心功能就是：
把大模型接到用户自己机器的文件、终端和应用上，**代替用户执行用户明确下达的任务**。

换句话说——**本产品的核心功能就是执行用户授权的 agent 代码**，
这是产品目的，不是实现缺陷。（完整说明见
[产品性质与安全声明](https://www.limschain.com/docs/security/product-nature-statement)）

**三、为什么会被判定为恶意软件**

我们理解贵方启发式引擎的判定逻辑。以下特征叠加，构成了典型的投放器（dropper）画像：

1. 未签名的桌面应用，无法验证发布者身份
2. 自解压式安装器，会向用户可写目录释放可执行文件（`ClawDao.exe` / `bun.exe`）
3. 安装包体积较大（内嵌 Bun 单文件运行时与完整 npm 依赖树）
4. 主程序本身具备代码执行能力（工具含文件读写与 shell）

**这四项中，第 4 项是产品本质、不会改变**；第 3 项我们已通过安装包瘦身处理
（移除了不应进入发布包的 npm 测试夹具与压缩包）；第 1、2 项是我们正在改进的方向
（计划引入 Authenticode 代码签名）。

**四、我们做了什么**

| 措施 | 说明 |
|---|---|
| 三档安全模式 | Trusted / **Review（推荐）**/ Restricted，危险操作需用户审批 |
| 规则引擎 | 对命令 / 文件读 / 文件写 / 网络四类目标逐条判定：放行 / 询问 / 阻止 |
| 路径守卫 | 白名单为主 + 敏感目录显式拒绝（`.ssh` / `.aws` / `.gnupg` / `/etc`），含符号链接逃逸检测 |
| Shell 注入防护 | 外部进程命令经注入校验与跨平台转义 |
| 进程沙箱 | macOS / Linux 下独立会话 + 内存 + 文件描述符上限 |
| 安装包瘦身 | 移除 npm 测试夹具、示例项目、调试产物 |
| 决策点确认 | 员工遇分叉决策时弹窗询问用户，不静默替用户决定 |

**五、已知局限（我们主动披露，不做淡化）**

1. Tauri 命令的审计日志覆盖率偏低，目前未做到全量覆盖
2. Windows 平台沙箱为降级实现，未达 macOS / Linux 的内核级隔离强度
3. 默认安全档位由用户选择，Trusted 档不做危险操作审批
4. Windows 代码签名尚未上线，发布产物未签名

**六、我们的请求**

1. 请基于上述事实复审，恢复本产品的误报样本；
2. 恳请在误报库中为 `{SHA256}` 建立放行条目；
3. 若仍判定为恶意，请**告知具体命中规则与判定依据**，我们据此改进后重新提交。

我们愿意配合任何额外的样本分析要求。

顺祝商祺

{姓名}
{职位}
{公司}（ClawDao Labs）
{企业邮箱}
{电话}
{官网}

---

### 4.2 火绒专用补充段（发邮件时附在正文末尾）

```
附件说明：
- 本邮件仅提交 1 个文件，压缩包密码为 infected
- 若需分析安装包内层文件，请告知对应内层文件的 SHA256，我方可单独提交
  （内层可执行文件哈希见附表）

威胁名称：{如 Trojan/Win32/Ransom}
命中规则：{如 有}
样本 SHA256：{如上}

我们同时在论坛「病毒查杀问题反馈」板块发帖同步本信息：
{论坛帖链接}
```

### 4.3 微软专用补充段

```
Requested action: False positive — please review and whitelist.

Additional notes for the analyst:
- This is a legitimate desktop application (AI agent runtime), not a malware sample.
- The application intentionally executes user-authorized agent code; this is the
  product's core function, not malicious behavior.
- We have NOT yet implemented code signing. We understand this increases your
  false-positive rate and we are working on Authenticode signing.
- Detection appears to be heuristic. If possible, please advise which specific
  signature or heuristic rule triggered, so we can remediate.

Please also note: a false positive here additionally harms our SmartScreen
reputation, which we are actively trying to build.
```

### 4.4 360 专用补充段

```
【误报反馈】
检测名称：{威胁名称}
文件 SHA256：{SHA256}
文件名：ClawDao_1.0.32_x64-setup.exe
文件大小：{字节数}
下载来源：{官网链接}
产品性质：本地 AI Agent 运行平台，功能为执行用户授权的代码
详见：{产品性质声明链接}
```

---

## 5. 提交后的跟进

| 阶段 | 动作 |
|---|---|
| 提交后 24h | 记录提交凭证（工单号 / 帖号 / 邮件 Message-ID），**没有凭证不算提交成功** |
| 3 个工作日无回复 | 论坛帖下追问，@火绒工程师；邮件回复原线程 |
| 7 个工作日无回复 | 走电话或公众号人工客服，**带上工单号** |
| 收到误报回执 | 记录回执日期与新的检测结果，**这是下次申诉的证据链** |
| 新版本发布 | 检测名可能随版本变化，**按版本重新申诉**，不要沿用旧工单 |

> **踩坑提醒**：厂商的"恢复误报"经常**只对特定哈希生效**。
> 每次重新打包（哪怕只改了一个文案）都会产生新哈希，误报会重新出现。
> 申诉是**按版本持续动作**，不是一次性动作。

---

## 6. 企业白名单路径（面向 IT 管理员）

若用户在受管企业环境，可绕过个人申诉，直接走 IT 策略：

| 手段 | 做法 |
|---|---|
| **Windows Defender 排除项** | GPO → `Exclusions\Paths` 添加安装目录与数据目录 |
| **AppLocker / WDAC** | 对 `ClawDao.exe` 及其安装目录建立允许规则 |
| **火绒企业版信任区** | 由企业管理员统一下发信任，无需逐台用户操作 |
| **签名验证** | 若上线签名，可在 WDAC 策略中按**发布者签名**放行，比按路径更稳 |

> 按路径放行不如按发布者签名放行——应用升级换目录后按路径的规则会失效。
> 这是推动代码签名上线的另一个内部理由。

---

## 7. 维护

- **创建**：2026-10-14
- **校核**：§3 渠道表已于 2026-10-14 核实（含火绒上报邮箱 `seclab@huorong.cn` 的更正）
- **同步要求**：正文模板 §4.1 的安全措施表与
  [产品性质声明 §4](../security/product-nature-statement.md) 保持一致；
  声明中的已知局限被修复后，两处都要同步
- ⚠️ **不要把申诉模板当成营销文案改**。删掉"已知局限"段落会显著降低通过率