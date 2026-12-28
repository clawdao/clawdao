# Windows 代码签名（Authenticode）接入 SOP

> 面向 ClawDao 桌面端。解决的问题：2026-10 用户实测 1.0.32 升级时，
> 火绒把安装包判成「这是敲诈病毒，会勒索您的钱财」，点名
> `embedded\agent-server\deps\node_modules\thread-stream\test\ts-commonjs-default-export.zip`。
>
> **一句话结论**：裁掉 npm 测试夹具只是去掉"证据"，真正改变判定结果的是**给安装包签名**。
> 本文覆盖：证书去哪买 → 拿到什么形态 → 怎么装到构建机 → 怎么进 CI → 怎么验收。

---

## 0. 先看清楚约束：你多半拿不到 .pfx

这一条决定了后面所有操作，**先读完再买**。

自 2023 年 6 月起，CA/Browser Forum 要求**新签发的 OV 代码签名证书私钥必须存放在
HSM 或硬件令牌中**，明文导出成 PKCS#12 文件不再合规。所以现实里证书只有三种落地形态：

| 形态 | 你会收到什么 | 构建机上要做什么 | 适合我们吗 |
|---|---|---|---|
| **云 HSM** | 账号 + 客户端安装包 | 装客户端，证书被载入 Windows 证书库 | ✅ **推荐**，无邮寄、可上 CI |
| **USB 硬件令牌** | 一个 UKey（顺丰/国际快递） | 插 UKey + 装驱动 | ⚠️ 可行，但**构建机必须插着**，且 CI 无法无人值守 |
| **.pfx 文件** | 一个 .pfx + 口令 | 放文件、设环境变量 | ❌ 新 OV 基本不可能；仅遗留/IV 证书 |

好消息：**云 HSM 和 UKey 最终都表现为"证书在 Windows 证书库里"**，所以我们的签名脚本
统一按证书指纹（thumbprint）调用 `signtool`，两种形态用同一套环境变量。

`sign-windows-artifact.mjs` 三种模式都支持，详见 [§4](#4-把证书接进构建脚本)。

---

## 1. 买哪种：先把三个约束说清楚

### 1.1 EV 已经不值得为 SmartScreen 付溢价

微软官方明确说明：**自 2024 年起，EV 证书不再有"立即绕过 SmartScreen"的特权**，
和 OV 一样要靠下载量积累信誉（[Windows 代码签名选项](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options)）。
EV 仍然只在内核驱动 / WHQL 提交等场景有意义——**我们只是普通桌面应用，直接上 OV**。

### 1.2 Azure Artifact Signing（微软自家的托管签名）我们用不了

它约 \$9.99/月、无需硬件令牌，是非商店分发的推荐方案，**但地域受限**：
组织限美国 / 加拿大 / 欧盟 / 英国，个人开发者限美国 / 加拿大。
**中国主体不在范围内**，请直接排除这条路线。

### 1.3 时间戳不是可选项

没有时间戳，证书一过期**所有已安装的副本都会开始报警**。我们的脚本默认强制打
RFC-3161 时间戳，不要关。

### 1.4 推荐选型

| 方案 | 大致费用 | 说明 |
|---|---|---|
| **SSL.com OV + eSigner 云签名** | 证书 \$129/yr + eSigner 订阅 \$180/yr 起 | 官网直营价最低，eSigner CKA 直接对接 `signtool`，CI 友好 |
| **Certum OV + SimplySign** | 国内渠道报价 ¥1200/yr 上下 | 国内代理商报价，支持云签名，审核快，全中文支持 |
| **GlobalSign / Sectigo OV** | 国内渠道 ¥2800~3200/yr | 老牌 CA，品牌认知度高，多为 UKey 交付 |
| **DigiCert OV** | 国内渠道 ¥4400/yr | 兼容性最好，最贵 |

> 价格说明：上表「国内渠道」来自国内代理商公开报价，美元价来自 SSL.com 官网，
> 两者口径（是否含硬件、是否含时间戳、汇率）不同，**下单前以供应商书面报价为准**。
> 2026 年起 CA/B 新规单张证书最长有效期 459 天，续期频率比往年高。

**给 ClawDao 的建议**：先走 **OV + 云签名**。理由是构建机要同时跑 x64/ARM64 打包，
UKey 方案在无人值守 CI 上会直接卡住。

### 1.5 开源项目例外

如果 ClawDao 未来开源，**SignPath Foundation 为符合条件的开源项目提供免费代码签名**，
优先去看 [signpath.org](https://about.signpath.io/)。

---

## 2. 申请需要准备什么材料

OV 证书要核验企业法律身份，通常需要：

- 营业执照副本（加盖公章）
- 法定代表人身份证正反面
- 经办人（联系人）身份信息 + 手机号 + 企业座机
- 企业注册地址（CA 会做工商数据库交叉核验 + 电话回拨）

审核周期一般 1~5 个工作日；EV 更严，需额外核验办公地址、法人、银行账户。

**建议**：通过国内代理商（安信、天威诚信等）下单，中文材料预审能显著降低被驳回返工的概率。

---

## 3. 拿到证书之后：装到构建机上

### 3.1 云签名（推荐）

以 SSL.com eSigner CKA 为例（Certum SimplySign / DigiCert KeyLocker 流程类似）：

1. 把证书注册到对应的云签名服务（证书和签名服务是**两笔独立订阅**）。
2. 在**构建机**上安装签名客户端。eSigner CKA 是一个用 CNG 接口暴露 KSP 的 Windows 程序，
   作用是把云端证书"虚拟 UKey"挂进 Windows 证书库。
3. 登录后确认证书已出现在证书库。
4. 取指纹（见 §3.3）。

### 3.2 USB 令牌

1. 收到 UKey → 装厂商驱动（SafeNet Authentication Client 等）。
2. 设置 8 位以上强口令，激活。
3. **插在构建机上**，某些令牌还要在 CSP/KSP 里选对容器（见 §4.2）。
4. 取指纹。

> ⚠️ 构建机是 Windows VM（见 `multi-platform-vm-dev.md`）。UKey 方案需要那台 VM
> 物理上插着 UKey，远程构建会失败；云签名没这个约束。

### 3.3 取 SHA-1 指纹（两种形态通用）

```
certmgr.msc  →  个人  →  个人签名  →  双击证书  →  详细信息  →  指纹(SHA1)
```

英文系统：`certmgr.msc → Personal → My → double-click cert → Details → Thumbprint (SHA1)`。

复制形如 `A1 B2 C3 …` 的 40 位十六进制串。脚本会自动补冒号，格式宽松。

---

## 4. 把证书接进构建脚本

签名钩子已接线，无需改配置：`bundle.windows.signCommand` 指向
`apps/desktop/scripts/ci/sign-windows-artifact.mjs`。**没配置证书时脚本打印一行提示后
放行**，构建行为与今天完全一致（不会把构建搞挂）。

在打包前设置对应环境变量即可，脚本按顺序取第一个匹配的：

### 4.1 模式 A：.pfx（遗留 / IV / 一次性构建机）

```powershell
$env:TAURI_WINDOWS_CERT_PFX     = "C:\certs\clawdao.pfx"
$env:TAURI_WINDOWS_CERT_PASSWORD = "…"
```

### 4.2 模式 B：证书已在 Windows 证书库（**云签名 / UKey 走这条**）

```powershell
$env:TAURI_WINDOWS_CERT_SHA1 = "A1B2C3D4E5F6…（40 位十六进制）"
# 仅当令牌的 CSP 需要显式指定时：
$env:TAURI_WINDOWS_CERT_CSP = "SafeNet RSA CSP"
$env:TAURI_WINDOWS_CERT_KEY_CONTAINER = "…"
$env:TAURI_WINDOWS_CERT_PASSWORD = "…"     # 令牌 PIN（部分厂商需要）
```

### 4.3 公共选项

```powershell
$env:TAURI_WINDOWS_TIMESTAMP_URL = "http://timestamp.digicert.com"   # 默认值，一般不改
```

### 4.4 脚本做了什么（以及为什么）

- 强制 `/fd SHA256` + `/td SHA256` + RFC-3161 时间戳。
  按微软 KB 5125813（2026-08），Windows 正在轮换生产 CA（2011 根将于 2026-10-19 过期），
  年底还会切到 RSA-3072/SHA-384、2027 年转 PQC。**SHA-256 全程仍被接受**，
  而把算法对写死正是那份 KB 明确反对的做法。
- 签完立刻跑 `signtool verify /pa` 自检。**验证不过就让构建失败**——
  一份"签了名但不受信"的产物比不签更糟，它只会训练用户无视警告。
- 非 Windows 平台走 `osslsigncode`（macOS 交叉编译路径用）。注意：**云签名在 macOS/Linux
  上没有对应 CLI**，那种组合只能用可导出的 .pfx，或者干脆把签名放到 Windows 构建机上做。

---

## 5. 入库（进 CI）

### 5.1 铁律：私钥不进仓库

`.gitignore` 已加 `*.pfx` / `*.p12` / `*.pkcs12` / `*.pem` / `*.key`。
**一旦提交过就必须吊销重发**——git 历史里的东西删不掉，所有克隆都能翻出来。

本仓已有的同类先例是 minisign 更新密钥：`docs/guides/updater-key-management.md`，
那套「本地文件 + base64 环境变量 + CI secret + 提交前 roundtrip 校验」的 SOP 可以照搬。

### 5.2 推荐形态（云签名）

云签名根本没有私钥文件要入库，CI 只需要：

1. **构建机**上预装签名客户端（一次性，见 §3.1）。
2. CI 里注入**账号凭据 / 指纹 / PIN**：

| Secret | 内容 |
|---|---|
| `TAURI_WINDOWS_CERT_SHA1` | 证书指纹（公开信息，但集中管理便于审计） |
| `TAURI_WINDOWS_CERT_PASSWORD` | 账号口令 / 令牌 PIN（**真正的秘密**） |
| `TAURI_WINDOWS_TIMESTAMP_URL` | 可选，时间戳地址 |

### 5.3 一次性构建机（.pfx 形态）

1. 把 .pfx 存进 CI secret storage（GitLab CI Variable / GitHub Actions Secret）。
2. 构建时从 base64 还原到临时文件：

```powershell
[IO.File]::WriteAllBytes("$env:TEMP\clawdao.pfx", [Convert]::FromBase64String($env:CLAWDAO_PFX_B64))
$env:TAURI_WINDOWS_CERT_PFX = "$env:TEMP\clawdao.pfx"
# …build…
Remove-Item "$env:TEMP\clawdao.pfx" -Force
```

> 参照 `scripts/ci/load-updater-key.mjs` 的做法——把密钥内容放进文件再读，
> 而不是走 shell 传参，避免截断和转义问题。

### 5.4 提交前自检

```bash
yarn --cwd apps/desktop check:nsis-hooks   # 顺带确认签名钩子没被改坏
```

签名脚本本身的接线由 `scripts/__tests__/nsis-installer-regressions.test.mjs` 守着
（`signCommand` 存在、`%1` 占位符在、脚本文件在）。

---

## 6. 验收：怎么确认真的签上了

```powershell
signtool verify /pa "release\1.0.32\clawdao-1.0.32-installer.exe"
# 期望：Successfully Verified: … （而不是"unsigned"或"untrusted root"）
```

也可以右键 exe → 属性 → 数字签名，看签名者名称与时间戳。

**还要确认两件事**：

1. **SmartScreen 提示不会立刻消失**。新证书信誉为零，需要真实下载量积累
   （通常几百次干净下载后信誉明显提升）。别把"还弹窗"误判成"签名没生效"。
2. **火绒/360 这类国内杀软**：有效签名是加分项，但它们还有自己的启发式规则。
   装机量起来之后可以走各家的**误报申诉 / 白名单**流程，把安装包和
   `%LOCALAPPDATA%\ClawDao` 提交复检。签名能显著提高申诉通过率，但通常不替代申诉。

---

## 7. 续期与轮换

- 单张证书最长 459 天（CA/B 2026 新规），**到期前 30~90 天启动续期**。
- 续期要重新核验企业信息，**名称/地址/法人必须与首次申请一致**；企业改名需附工商变更通知。
- 换证书后 `TAURI_WINDOWS_CERT_SHA1` 要更新到新指纹。
- 微软文档提到：**续期证书比全新证书更快重建信誉**，有时几天或几百次干净下载即可。

---

## 参考

- [Windows 应用程序开发者的代码签名选项（微软官方）](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options) —— 选项对比、EV 已无 SmartScreen 特权、Azure Artifact Signing 地域限制
- [KB 5125813 为下一代代码签名准备 Windows 生态系统](https://support.microsoft.com/help/5125813) —— CA 轮换时间表与"不要写死算法"的要求
- [SSL.com eSigner for Code](https://www.ssl.com/products/software-integrity/signing-service) —— 云 HSM 代码签名与 eSigner CKA 接入 signtool
- 仓库内：`scripts/ci/sign-windows-artifact.mjs`、`docs/guides/updater-key-management.md`、`docs/guides/multi-platform-vm-dev.md`
