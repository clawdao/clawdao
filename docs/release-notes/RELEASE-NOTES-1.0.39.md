# ClawDao v1.0.39 更新说明

**版本**：`v1.0.39`（版本号唯一来源 = `docs/plans/v1/v1.0.39/`，plan 171~189）
**发版状态（写作时实测）**：代码已全部落库；本机已产出 Windows ARM64 安装包；**尚未打 `git tag v1.0.39`**，全平台产物与签名由发版环节执行。

**取证口径**：本文每个数字 / 路径 / 错误原文都来自 ① `docs/plans/v1/v1.0.39/` 各 plan 的 §取证 / §实施记录 / §门禁记录，
② `git log` 与本会话对源码、产物、DB 无关文件的 `grep / read / ls / vitest / node scripts` 抽查。
凡「**本会话实测**」会明写（例：`release/1.0.39/` 安装包字节数与时间、`git tag --list` 无 `v1.0.39`、
`check-doc-links` 的断链数、limschain 工具数守卫现在就是红的）；其余是 plan 里记录的当时实测，
本会话无法复跑的（真机日志 / 用户机器配置 / 跨仓）在「已知问题」里按原状态标注。

---

## 一句话概括

v1.0.38 的更新说明里留了 9 条「已知问题」，这一版**只做一件事：把它们逐条兑现成「已修 + 有守卫」或者「如实标注待授权」**——
本地模型不再被当成 128k（并且超窗 400 不再永久卡死）、MCP 从「显示已启用」修到「模型真能拿到工具」、
托管链路 4 个连环死结（409 无限重试 → 换绑仍 409 → 没工作目录 → 钉不上模型 404）逐个解开、
Windows 上 100% 失败的派工通道修好了、图片「不支持识别」的安装包级根因挖出来了、
空间根从 `~/ClawDao` 搬到 `~/ClawDao/workspace` 让「程序态」和「知识」分开。
没有新增大功能 —— 这一版的产出是**把说过的话兑现**。

---

## 这次更新了什么

### 1. 本地模型：不再「假装自己有 128k」（plan 171）

v1.0.38 承认过 D1/D2/D3 三条代码缺陷没修，只做了「配置层处置」（把用户机 6 个 ollama 模型窗口手写成 65,536）。
那套处置**换一台机器、换一个本地模型就会复现** —— 本版修的是代码。

- **D1 真因已坐实**：`packages/web/src/services/llm/providerSync.ts` 只在 `meta.contextWindow > 0` 时才把窗口写进同步载荷，
  否则只发裸 `{ id }`；而 SDK 的口径是 `contextWindow: definition.contextWindow ?? 128000`
  （实测 `node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js:109`）⇒ **未声明窗口的模型一律被当成 128k**，
  本地 ollama 实际硬顶 32,768 ⇒ 高估 4 倍，两道护栏（70% 水位 / 0.6 自动压缩）全算在错的分母上。
- **改法**：新增 `packages/clawdao/src/server/context-window.ts`，`resolveContextWindow()` **唯一实现**：
  `用户声明` → `内置目录真值` → `已知模型窗口表` →（**本地** ⇒ 保守值 `32768` ／ **远程** ⇒ 保持 `undefined`，SDK 仍兜底 128000）。
  ⚠️ 保守值**只对本地生效**：把全局兜底从 128000 改成 32768 会把内置 26 个远程 provider 一起保守化 = 功能回退。
  同步载荷新增 `category`（本地/远程终于有传输路径了）与 `contextWindowSource: 'unknown'`（「不知道」不再伪装成「默认值」）。
- **不假装能探测**：本机对 ollama 实测 —— `GET /api/tags` 回的 `details.context_length` 是**模型元数据**（`minicpm-v4.6:latest` = 262144），
  不是运行时窗口；`GET /api/ps` 冷机回 `{"models":[]}`（只报已加载的模型）。⇒ 探测不到就写「保守兜底」，不编造真值。
- **UI 说人话**：模型管理页对本地模型标注窗口来源（`用户声明` / `保守兜底`），并写明 ollama 的运行窗口真值在 **Ollama.app 自己的设置**里
  （只 `launchctl setenv` + 重启 Ollama 不够，app 会用它自己的 `context_length` 覆盖回去）。

### 2. 超窗 400：不调 LLM 的确定性裁剪 + 只重试一次（plan 171 D2/D3）

- **先纠正一条旧判断**：SDK **并不是**完全没有兜底 —— `agent-session.js:2416` 识别到超窗会做一次「LLM 压缩 + 重试」。
  但那条兜底**本身要过同一个窗口**：压缩请求要把整段历史发给模型 ⇒ 本地模型「真实窗口 < 声明窗口」时**压缩请求也 400**
  ⇒ 整条兜底链断在第一环 ⇒ 这才是「点多少次重试都是同一个 400」的机制。
  ⇒ 本版补的是**不调 LLM 的确定性裁剪**（丢最老回合组）+ `agent.continue()` **只重试一次**；
  「真的变短了」的判据是**请求体积严格变小**（不是消息条数）；裁不动 ⇒ 不重试；非超窗错误 ⇒ **一次都不重试**。
- **D2 tools 也进估算**：实测 SDK 16 个内置工具 schema = **15,171 字符 ≈ 3,793 tokens**，
  ClawDao 自注册 13 个工具 = **7,183 字符 ≈ 1,796 tokens**（合计 ≥ 5,600 tokens，再叠 MCP 轻易上万）。
  `estimateMessagesTotalTokens` / `estimateSdkContextTokens` 现在都收 `tools`；
  `before_provider_request` 钩子量出真实 tools 体积并按会话缓存，`context` 钩子的目标水位改成「窗口 − reserve − tools」。
  `tools` 为空 ⇒ 与今天**逐字一致**（零回归）。
- **判定只剩一处**：超窗识别收敛到 `packages/clawdao/src/shared/context-overflow.ts`（SDK 25 条 + 渲染层原 8 条正则的并集），
  渲染侧 `services/llm/contextOverflow.ts` 改成 **re-export** ⇒ 结构上不可能再出现两份正则。
- 守卫有牙齿：把保守分支改成恒返 128000 ⇒ 2 条守卫变红；把「只重试一次」改成两次 ⇒ 计数守卫 2 条变红（均已还原）。

### 3. MCP：让「已启用」真的等于「模型能用」（plan 172）

v1.0.38 只修到「不静默失效」，本版把剩下 4 项 + 1 项文案漂移全部落地：

- **W1-1 自建 server 真的落盘**：新增 sidecar 命令 `mcp_registry_upsert_user_server` / `..._remove_user_server`
  （路径由 sidecar 解析、**按 id 合并**、**原子写**、清单坏了**抛错不覆盖**、凭据字段走白名单**不进清单**、显式拒绝 `path` 类参数）。
  渲染侧顺序是「先写 sidecar 清单，再存 localStore」——清单写失败 ⇒ 什么都没存；失败语义按用户拍板取 **A fail loud**：
  「MCP server「X」未保存：sidecar 未运行，或清单落盘失败（原因）」+ 下一步。
- **W1-3 HTTP / streamable_http 传输**：新写 `mcp-http-client.ts`（329 行，JSON-RPC + SSE 分块拼帧 + `mcp-session-id` 全程携带 +
  404 会话失效重建重试一次 + 协议版本回带）；桥接改成**按传输分派**（原来两处 `transportType !== "stdio"` 硬判定已删），
  未实现的 `sse` **如实报错**（不再静默跳过）。
  **真机实测**：对真实的 `https://docs.qq.com/openapi/mcp` 发起握手 —— 握手**真的发出去了**，
  回 `HTTP 401 Unauthorized — {"error":"invalid_token",...}`，**错误原文界面可见**（不再是「界面零提示」）。
- **W2-1 可写工具进审批闸门**：读 MCP 规范的 `annotations.readOnlyHint`，**无标注 ⇒ 按可写**（fail-closed）；
  闸门判定只在 `resolveGateDecision()` 一处；审批弹窗新增 `mcp_tool` 分支（server / 工具名 / 参数摘要 200 字 / 只读·可写徽标 / 判定依据）。
  后台派工与定时任务**零订阅者 ⇒ 立刻放行**（不让一条没人看的弹窗把整轮拖死 60s，有行为级守卫钉住 <1s 返回）。
- **W2-2 超时 + abort**：默认 **30s**（清单条目可覆盖，非法值回落默认）；真的用 `AbortSignal` 竞速；
  并且**区分「server 卡死」与「工具本身慢」**（超时那一刻看 `client.isAlive()`），文案给两条出路（调大 `timeoutMs` / 换 server）。
  HTTP 的 IO 超时**故意比工具超时晚 5s** —— 否则两个定时器同时触发，文案会随机漂（这个坑实施时真撞到，已被单测抓出）。
- **W2-5 假能力收口**：先取证（`buildToolCatalog` 其实**还在**，全仓 29 处引用，且仍在注入提示词）⇒ 必须改代码：
  开关判定收敛成 `shared/mcp-native-toggle.ts`，`CLAWDAO_PI_NATIVE_MCP=0` 时装配处把 MCP 工具目录**整块剔掉**。
- **W3 文案漂移**：亿检链条目的三语描述从「16 个 MCP 工具」改为 21，工具数收敛成**镜像常量**，
  守卫按常量比而不是写死数字。（⚠️ 这条现在**又漂了**，见「已知问题」第 7 条。）

### 4. 托管 / 抢单：四个连环死结（plan 178 / 179 / 180 / 181）

这一串是用户视角最痛的一段，四个 bug 是**互相咬着**的：

- **178：旧令牌残留导致 409 无限重试**。真机日志实测 `register-failed` **25,858 条**，其中 **25,640 条**是
  「这台机器已经注册到另一个账号」，间隔**恒定 60s**（相邻时间戳差 59,998ms）⇒ 不是业务重试，是 `setInterval` 盲打。
  改法：`409`（及老服务端的 400/403 + 等价文案）判**终态** `blocked`：不再排定时器、只打 **1 条** `register-blocked`；
  可恢复错误（网络 / 5xx）走**指数退避**（注册 30s→封顶 10min，长轮询 3s→60s）；前端给出**「重新连接」**出口。
  用真机那条 409 原文跑 24h 虚拟时间：修前 ≈1,440 条/天 ⇒ 修后 **1 条**（`registerInstance` 只调用 1 次）；5xx 从 1,440 条/天降到 **148 条/天**。
- **179：「重新连接」只换令牌不换身份 ⇒ 仍是死胡同**。178 落地后的真机复核发现根因不是令牌残留：
  服务端 `issueManaged.js:226-230` 是 `existing.userId !== device.userId ⇒ 409`，即 **`instanceId → userId` 全局绑定**；
  而 force 配对只覆盖 `credentials.json`（换 `cld_` 设备令牌），`instance.json` 里的 `instanceId` 从 2026-11-15 起**从未变过**。
  改法：**只在用户显式点「重新连接」时**、且确认冲突后，轮换 `instanceId`（`rotateInstanceIdentity()`，只换 id 保留机器名）；
  网络抖动 / 5xx **绝不轮换**。代价如实告知：**旧账号上的托管单不会迁移**（toast 明示）。
- **180：托管单压根没有工作目录**。`~/.clawdao/config.json` 里没有 `issueAgent.repoPath` ⇒ 执行前直接
  `finishManagedIssue(state='failed')` 并回传终态（本地 `CL-1` 行已是 failed，之后不再领）。改法：报错文案给出**具体配置文件路径** + 键名 + 「重启本机执行器」；
  换绑后弹窗拿旧 `instanceId` 导致 403（弹窗「没动作」）⇒ 配对成功后立刻 `managed.refresh()`。
- **181：托管承接单的 LLM 404**。`{"type":"not_found_error"}` 不是模型不存在（curl 实测两个模型都 200），
  而是**协议族与端点族混搭**：`api=openai-completions`（内置目录的）+ `baseUrl=https://api.deepseek.com/anthropic`（用户自配的端点）
  ⇒ 请求打到了 `.../anthropic/chat/completions`。为什么只有托管单中招：普通会话与原生派工都**钉了模型**（fix-52 的 `strictModelPin`），
  而托管 / 抢单这两条**无人值守**链路不钉 ⇒ SDK 从内置目录挑一个，provider composer 把用户端点盖上去却保留内置 `api`。
  改法：新增 `unattended-model-pin.ts` **复用**同一套 `resolveDispatchModelPin`，两条无人值守链路都钉死
  （`strictModelPin: true`：钉不上就让本回合**失败并回报原因**，绝不静默跑一个注定 404 的模型）；
  404 文案从原始 JSON 换成**人话 + 出口**（保留 `request_id`）。
- **183 / 反馈工作台**：托管状态与操作对齐（终态「已结束」去重、`failed` 行给「重新托管」、重新托管新一轮复活本机 failed 行）；
  服务端新增 `canHost` 三态 —— 已被别的客户端完成的行**不再显示「交给 ClawDao」**，托管请求被 409 拒绝时给人话提示 + 重读列表（不静默失败）。

### 5. Windows 上派工 100% 失败：会话文件名里的冒号（plan 185 / CL-3）

- **现场**：员工会话文件名规则是 `employee:<employeeId>:<sessionId>.jsonl`，**冒号在 NTFS 上非法** ⇒ 底层抛**裸 ENOENT**，
  把「文件名非法」说成了「文件不存在」⇒ 现场只能靠肉眼读路径才判断得出。
  ⇒ Windows 上派工 **100% 失败**，而且连带死锁：连「把诊断写成文档」这一步都做不到（写盘同样失败）。
- **为什么在开发机上永远复现不了**：macOS / Linux 的文件名允许 `:`。
- **改法（不换成 `-`）**：会话文件名**可逆转义**（`:` → `%3A`，`%` 自身 → `%25`）。
  ⭐ 为什么不换成 `-`：文件名**反向决定 sessionKey**（`listAllSessionsFromDisk()` 用文件名反拼 key），
  换成 `-` 会丢掉 `<owner>` / `<sid>` 的边界（uuid 与 `ceo-<ts>-<n>` 本身都含 `-`）⇒ 会话列表 key 漂移 ⇒ 前端 / 路由 / 绑定表全 miss。
  另外：写盘前校验（win32 抛**可诊断**错误：完整路径 + 命中的非法字符 + 禁用规则 + 下一步；POSIX 只 warn 不挡人）、
  **老文件双读**（canonical 优先 + 老名字兜底，历史上下文不丢）、闸门降级（派工**实际失败**才撤 `dispatched`；被取代 / 排队不算失败）。
- **补上缺失的观测路径**：新增 `.github/workflows/windows-test.yml`（`windows-latest`、25 分钟超时），
  跑**显式清单**的 29 个文件 / 392 例（不用 glob、不跑全量 —— 恒红的门禁等于没有门禁），
  外加端到端脚本「派工 key → 真落盘 → 读回」，并含一条**与平台无关**的断言（否则在 mac 上「转义被回退」会静默通过）。
- 变异自证：把 `escapeSessionFileName` 变异回修复前的算法 ⇒ 单测 **6 条红**、端到端 **2 条断言红**（在 mac 上也红），跑完逐字节还原。

### 6. 「换模型保存失败」其实是前端等不到回执（plan 186）

- **现场**：员工换模型点保存报超时，但**其实已经存进去了**；sidecar 侧 curl 实测 **15ms**（并发 91ms）；
  采样渲染进程只有 **3 Established / 8 TimeWait**，而 Chromium 对**每主机 6 条** HTTP/1.1 连接池 ——
  长回合（LLM `/prompt`）本来就占着名额，员工命令排在后面等不到。
- **改法**：员工命令族（`employee_create` / `employee_update` / `employee_delete`）改走 **Rust 原生 IPC**（不经过渲染进程的连接池），
  并且旁路集由生成器**从源模块派生**而不是手抄清单（`391` 已实现 / `60` 原生 / **`44` 旁路**，原来是 36）。
- **坏数据的源头**：首启向导模板里写死了 `modelProvider/modelName`（这就是 `anthropic/claude-3-opus` 的出处）⇒ 模板不再写死，
  落库成空串 = 「跟随 CEO」；**存量**员工的坏 pin **不自动清**（员工设置页既有文案承诺「不会自动回落到跟随 CEO」，自动清 = 违背契约）。
- **报错文案指到真正的落点**：原文只说 `Settings → Models`，而模型是在「员工设置 → 该员工 → 个性 → 运行配置 / 跟随 CEO」里改的（保留原文，追加真落点）。
- **可诊断性**：sidecar 新增「命令已到达 sidecar，客户端先放弃了」日志（用 `c.req.raw.signal` 判客户端跑掉）。
- **顺带修一条一直红的守卫**：「路由表不许漂移」守卫**从来没真正跑过** —— `gen-gateway-commands.mjs` 的 shebang 让 vitest 解析失败，
  整个测试文件加载即挂。删掉 shebang（脚本一律 `node scripts/...` 调用）后 13 例全绿。

### 7. 视觉：模型真能读图却被判「不支持」（plan 188）+ 图片引擎打包缺件（plan 189）

- **188（用户 4 条批注）**。真机事实：pi-ai 1.3.0 的内置目录里 MiniMax 系列**只到 M3** ⇒ `MiniMax-M4` 属于「**没有任何元数据**」；
  而目录 miss 时走的 `synthesizeModel()` **写死 `input: ['text']`** ⇒ 把「不知道」写成了「仅文本」（同一个洞，两处）。
  还有第二个洞：会话缓存里的模型对象**能力变了不会重钉** ⇒ 用户改完配置发现「明明改了还是不能看图」，直到重启。
  改法：无元数据 ⇒ **fail-open `['text','image']`**（真不支持时上游会显式 400，可诊断，比静默丢图好）+ 会话缓存按能力重钉；
  **能读图时不下发兜底视觉技能**（技能不删，读不了图照旧下发）；兜底顺序**定稿**：
  `直调已配置密钥的视觉模型 → 换一个能读图的模型 → 最后才装本地脚本`（且先告诉用户要装什么）。
- **189（安装包级根因）**。现象：CEO 页发图被回复「不支持图片识别」，12-10 起 **10 条**带图消息全部被替换成
  `[Image omitted: could not be resized below the inline image size limit.]`。
  真因：桌面安装包把整个 `packages/clawdao` 映射进 `embedded/agent-server`，但打包步骤会整删 `deps/node_modules`，
  而 SDK 的 `photon.js` 只在 `dirname(process.execPath)` / `execDir/photon` / cwd 找 `photon_rs_bg.wasm`
  ⇒ 找不到 ⇒ `loadPhoton()` 返回 null 并**进程级永久缓存** ⇒ **所有图片在进模型之前就被静默丢弃**。
  改法：新增声明式清单 `RUNTIME_ASSETS` 把 wasm 带到 launcher 旁（缺件即 fail-fast；ABAB 复现：不带 ⇒ NULL，带上 ⇒ OK，还原 ⇒ NULL）；
  运行时自检 + **真话提示**（告诉模型：这是安装包缺陷，**禁止**缩图 / 切块 / 用 `read` 绕路 / 派工绕路）；
  图片提示语改成「图片已随本消息发送，直接查看即可，无需用 read 工具读取」；视觉模型清单**排除语音 provider**（funasr 曾混进去）。

### 8. 派工：先判「是不是同一件活」，满了就排队（plan 177 / 187 / 189）

- **177：连续派工只有最后一单跑完**。真机 `dispatches.jsonl` 实测 363 单里 4 单被取代，其中 **3 单是不同的活** ——
  取代判据只看「谁 + 在哪 + 还在跑」，**完全没有「任务身份」这一维** ⇒ 谁新派工谁赢。
  （plan 155 当初否决「文本相似度」是正确的：同一件活 Jaccard ∈ [0.060,0.178]，不同的活 ∈ [0.050,0.338]，区间完全重叠。）
  改法：取代**必须**命中「同一件活」（归一后**逐字相同**的任务指纹）**或** CEO 显式点名（`supersedesDispatchIds`）；
  满员 ⇒ **异步排队**（工具立刻返回 `queued: true`），有空位自动启动，**不阻塞 CEO 回合**。
- **187：派工任务会话「看不见」+「查看执行 →」点了没反应**。后端接口里任务会话**都在**，前端 store 里**一条都没有**。
  改法：会话列表改「**合并**」语义（只增不删、正文不倒退、形态归一 —— 整体替换会在网络抖一下时把列表清空）；
  跳转**顺序是契约**（先切视图 + 选中，再补数据；缺 key 不再静默 return，给可见 toast）；入库失败允许**下一轮重试**（原来失败一次就永不再入库）。
- **189：5h45m 的派工**。与 `pmset -g log` 对账：**350 分钟**机器在睡（DarkWake 每 16~17 分钟一次）；
  交互式派工 40~170 次工具调用、bash 占 ~78%，同一段 python heredoc **重复 14 次**而 `spin-guard` 一次都没拦。
  三个缺口：① 旁白被算成进展（模型每步带一句「再试一次」⇒ 计数永远到不了 50）；② level 1 提示是**死代码**（先置位再判空）；
  ③ 派工与交互式共用 50 步阈值（没人盯着，多等一步就多烧一次全量上下文的 LLM 调用）。
  改法：旁白（不带工具调用的纯文本）不再算进展；level 1 提示复活；**无人值守紧阈值 10 步**；
  拦一次工具调用后给模型**一次收尾机会**（旧的直接结束，最终消息是「让我再试一次」这类废话）；
  台账启动收口 —— 16 单遗留 `running` 就地改写 `failed`（备份 `dispatches.jsonl.bak-20261213`）。
- **新增「有任务时不休眠」设置项**（用户指定放设置里，**默认关**）：macOS `caffeinate` / Linux `systemd-inhibit` /
  Windows `SetThreadExecutionState`，失败一律降级不阻止；同时让看门狗把「休眠导致的时间跳变」识别为休眠而**不再误报成卡死**。
  真机验证：持有期间 `pmset -g assertions` 出现 `PreventUserIdleSystemSleep 1 (by caffeinate)`，释放后消失。

### 9. 空间根从 `~/ClawDao` 搬到 `~/ClawDao/workspace`（plan 184）

- **为什么搬**：`~/ClawDao` 实测 **14G**，其中**只有约 2.3G 是程序态**（`sessions/` `outputs/` `projects/` `.trash/` `.work/`…），
  **11.9G 是你的知识/内容**（`短视频/` 6.1G、`运营管理/` 4.9G…）—— 两者混在同一层，跟「清理 / 重置」这些功能缠在一起。
- **为什么是 `workspace` 不是 `knowledge`**：`app-reset.ts` 的 `L2_USER_DATA_SUBDIRS` **含 `knowledge`**
  ⇒ 空间根放那里 = 点一次「Level 2 重置」就把知识库清空。`workspace` 不在清单里。
- **为什么只改默认值不够**：主库实测 `space_settings: 1 | /Users/devuser/ClawDao | …`（`source='db'`）⇒ 老安装改默认值零效果，必须迁移那一行（已实现自动迁移）。
- **归档锚点搬出空间**：产物归档从 `<空间根>/projects/<名>/outputs/` 改到 **`<clawdaoHome>/.archive/projects/<名>/outputs/`**
  —— 否则「每回合产物副本」会把刚腾空的 workspace 重新堆满。
- **Level 2 重置不再清空间**（只改弹窗文案）。**搬家已执行**：13 项 / 11.9G **同盘 `mv -n`**（无拷贝，搬完总量仍 14G），
  搬前实测 `/Applications/ClawDao.app` 已退出、`lsof` 无进程占用、目标无同名冲突。
- **搬完的连带修复如实记录**：3 条定时任务因 prompt 里写死旧绝对路径而失效 ⇒ 已改库（路径改成 `$HOME/ClawDao/...` + `workspace`），
  复核「旧路径」判据 4 条**全部零命中**、新路径逐条 `os.path.exists` **全部存在**；
  跨仓脚本里写死的旧根改成三层解析（`grep -rn '/Users/devuser/ClawDao' src/` **零命中**）；
  `workspace/开源日报/备用池` 的**绝对软链**（已断）改成相对软链。

### 10. 界面与体验（本版用户批注驱动的改动）

- **会话列抽成共享模块**：拖宽（220~560px + 记忆）、折叠进左侧边沿、新建会话 + 搜索、置顶/应用/任务分区头、应用分组头「+」——
  老板页与员工页终于是一套语言（老板页「补齐员工页能力」）。
- **老板页会话列改三分组**（置顶 / 应用 / 任务）+ 会话行简化（常驻操作条收进右侧悬停「⋯」菜单）+ 序号写死（重启不变）；
  **派工任务跟随各自的 CEO 会话**并支持折叠（以前把所有派工集中成一块挂在顶部，与归属会话脱钩）。
- **员工页不再混入 CEO 会话**（真 bug：`/api/sessions` 自 plan 140 起补扫 `sessions/ceo/`，而员工页侧栏没排除这些行），页头改名「员工」。
- **定时会话行标题三段式**「定时任务 · 标题 · MM-DD HH:mm」。
- **会话输入框**：图片整块可点开大图（以前只有缩略图能点）；**附件暂存随会话保留**（以前切一次会话附件就丢，文字却不丢）。
- **反馈工作台**：托管状态与操作对齐、终态去重、`failed` 给「重新托管」出口；「我的反馈」按本机 CID 取数 + 本机托管单可见；
  右栏 CEO 会话行标出「已派工、等员工回报」；员工 Tab 角标改成按「单」计数（同一员工 2 单在途不再显示 1）。
- **文案**：对外定位用语「赚钱系统」统一改为「**业务系统**」（降低对外承诺与合规风险）；Updater 首选源切到 limschain。

### 11. 质量：把一直红的门禁清零

- commit `48c9a35c` 清零了全量测试里 6 个既有失败（注册表白名单 / `employee_update` 参数契约 /
  进程取证与 reap×2 同根因改用 `proc_pidpath` / route-inventory ⑥ 把 `command-diagnostics.ts` 提到 `server/`），
  该 commit 记录：**clawdao 全量 3082 pass / 0 fail / 3 skip**（3 skip 是 plan 064 的 `describe.skip` TODO）。
- 一条原则写进了纪律：**量具不许写死历史值、守卫必须有牙齿（先确认它现在就是红的，再改回来）** ——
  本版每个修复条目都附了变异自证。

---

## 怎么升级

- **直接下载新版本覆盖安装**即可，数据不用搬家：老会话、已有任务、空间里的文件都在，**不需要重新登录**。
- Windows（ARM64）：`ClawDao_1.0.39_arm64-setup.exe` —— ✅ **本机已构建**（46,078,663 字节，2026-12-13 14:29）。
  ⚠️ 该产物**没有** `.sig` 与 `latest-*.json`（签名与更新清单由发版环节产出）。
- Windows（x64）：`ClawDao_1.0.39_x64-setup.exe` —— 由 CI（`.github/workflows/release.yml`）产出；⚠️ 本地无该产物、未在本机验证。
- macOS（Apple 芯片 / Intel / universal）：`ClawDao_1.0.39_aarch64.dmg` / `_x64.dmg` / `_universal.dmg` —— 由 CI 产出；⚠️ 本地无该产物、未在本机验证。
- 也可以在应用内「关于 → 检查更新」升级（更新清单 `latest-*.json` 由发版环节产出）。
- ⚠️ **升级后请重启一次桌面端**（不是关窗口）：本版大量改动落在 sidecar（`packages/clawdao/src/server/`），旧进程不会自动加载。
- ⚠️ **空间根迁了**：默认空间根现在是 `<用户目录>/ClawDao/workspace`，产物归档在 `<用户目录>/ClawDao/.archive`。
  首次启动会自动迁移 `space_settings` 那一行；**如果你曾用旧版本把知识放在 `~/ClawDao` 顶层，请自己挪进 `workspace/`**（本版不替用户搬知识文件）。
- ⚠️ **`~/ClawDao/workspace` 之前必须让新版本先起来**：已安装的旧 App 跑的是旧 sidecar（默认根仍是 `~/ClawDao`、没有启动迁移、归档还写进空间根），
  直接用旧 App 打开会让空间「看起来是空的」，并把旧根剩下的程序态目录当成空间内容索引。

---

## 已知问题与注意事项

### A. 空间这一批：真机验收**没做**，边界照旧

- ⚠️ **plan 173 状态仍是「未开始」**：判据 **10**（会话里只说「把这份要点存到空间」是否真的不索要路径）、
  判据 **11**（改根后新会话是否用新根）、判据 **12**（`CLAWDAO_DSML_FALLBACK=1` 下判据 10 是否同样生效）
  —— 这三条**没有实测**，它们是「提示词里写了」与「真的生效」的分界。
- ⚠️ **空间能力边界**（本就如此，不是本版引入）：PDF **不进空间索引**（只支持手动导入）；
  向量层**默认关**，「建索引 → 语义检索命中」端到端**未验**（开发机无可用 embedding 端点）；向量只在应用开着时更新；
  AI 整理**应用关闭时不会自动跑**（凭据在渲染侧，下个整点补跑）；单轮提示词上限 **24,000 字符** ⇒ 一次只覆盖**一百多个文件**，
  其余如实计入「排队到下次」；提示词里的空间段有 **≤800 字符**硬预算 ⇒ 空间根路径极长时会丢可选说明行（根路径与必需规则一定保留）。
- ⚠️ **空间治理四笔历史账：只登记，没清**（都需要你另行授权）：
  `.clawdao-uploads/`（约 28MB 会话附件缓存，搬走会破坏「附件相对路径 + read 工具」这条已验证能力）；
  `config/wechat_accounts.json`（**是活文件** —— 主库两条定时任务的 prompt 明确引用它，任何清理前必须先看定时任务）；
  `~/ClawDao/clawdao.db`（0 字节空壳，主库在别处）；历史垃圾（`每日科技/*/raw`、`outputs/` 顶层约 430MB 等）。
- ⚠️ **归档会产生第二份产物**：`<项目>/outputs/` 与 `<clawdaoHome>/.archive/projects/<名>/outputs/` 两处都在，归档副本**不会自动清理**。
  （plan 184 §9 R2 已明确「已知并接受」，加 TTL 的保留策略留下一版。）
- ⚠️ 搬家遗留：旧 `.trash/`（168M / 385 行）成为**孤儿**（界面看不到、purge 不到）；`L2_USER_DATA_SUBDIRS` 仍含 `knowledge` 目录名
  ⇒ 你以后往 `~/ClawDao/knowledge` 放东西，重置仍会删它（文案已如实标注）。

### B. 发布门禁与授权：plan 174 状态仍是「未开始」

- ⚠️ **亿检链 MCP `@clawdao/limschain-mcp` 0.9.0 未发布**（发布是不可逆外部动作，需你明确授权；npm 账号是 `auth-and-writes`，必须人工过 OTP）。
  桌面端取的是 `bun x --bun @clawdao/limschain-mcp`（**不锁版本**）⇒ 发布后还必须**清 `bun x` 缓存 + 重启会话/重建应用**才生效（这是已踩过的坑）。
- ⚠️ **亿检链修订链路真机验收未做**（需作者本人令牌 + 一篇已发布文章 + 管理员在审核台看 diff 合并）。
- ⚠️ **Windows / Linux 实机验证未做**：本机是 Windows ARM64，**macOS 与 Linux 上没有实机跑过**；
  plan 174 §W0 的 10 条验证清单（大小写、递归 `fs.watch`、`birthtime` 在 Linux 可能为 0、junction、临时产物名形态、DOCX/CSV 抽取、配置迁移 EXDEV 回退…）**一条都还没执行**。
  「静态分析通过」不等于「已验证」。
- ⚠️ **两条被删 IPC 的兼容说明仍未写**：任意命令执行 / 任意写二进制文件这两条已移除（我们确认过前端零真实调用），
  但如果你自己写过脚本或第三方扩展在调它们，它们会直接失效 —— 进程启动与写文件请改走固定入口（`agent_runtime`、fs 插件）。
  （替代入口对照表在 plan 174 §W3 里已列出来，但**还没整理进对外文档**。）
- ⚠️ **文档断链 4 条仍在**（本会话实测 `node scripts/check-doc-links.mjs`：相对链接 1,644 条 / 断 **4**）：
  `docs/api/internal-interfaces.md:499/500` 与 `docs/api/internal-interfaces-zh_CN.md:499/500` 指向已删除的
  `packages/web/src/services/knowledgeBase/parser.ts` 与 `webCrawler.ts`（plan 174 §W4 未做）。

### C. 本版实现里仍然存在的缺口（每条都写了「还差什么」）

- ⚠️ **MCP 还差 4 件事**（plan 172 §还差什么）：① `W1-2`「会话接入状态」**不在本版范围** ⇒ 用户在 MCP 列表里仍**看不到**「已接入会话 + 工具 N 个」；
  ② `updateServerEnabled` 的启用状态落盘是 **best-effort**（该方法同步、调用方不 await），sidecar 此刻不可用只记日志；
  ③ 17/21 官方条目仍靠 `npx` ⇒ 没 Node 的机器上大面积起不来；④ 工具名 sanitize 后**无去重**（`a-b` 与 `a_b` 会撞成同一工具名）。
  另外「HTTP server 需要 token 才有工具」这条只验到 `401 invalid_token`（握手成功、错误可见），**「工具数 > 0」未验**（无有效 token）。
- ⚠️ **本会话实测发现一处守卫现在就是红的**：`packages/web/src/services/mcp/__tests__/officialRegistry.test.ts` 的
  「limschain 描述里的工具数与镜像常量一致」—— `npx vitest run` 实测 **1 failed / 7 passed**，
  报错原文 `expected 31 to be 21`。原因：清单三语描述已被后一次改动写成 **31 个 MCP 工具**（commit `9a69b88d` 记录 27→31），
  而镜像常量 `LIMSCHAIN_MCP_TOOL_COUNT` 仍是 **21**（plan 172 W3 当时写的）。⇒ 两处必须同步；
  按纪律**不擅自改**（改哪个数字取决于上游 `TOOL_NAMES.length` 的真值），单列报告。
- ⚠️ **托管链路**：服务端**仍无**「同 `instanceId` 换绑」接口（178 §6 只做了评估）⇒ 跨账号只能靠客户端轮换身份；
  `blocked` 状态**不持久化**（只活在本进程）；真机旧日志里那 **25,858 条** 噪音**不清理**（删用户日志属破坏性动作，未授权不做）；
  **旧账号上的托管单不会迁移**到当前账号。
- ⚠️ **托管单的工作目录**：`~/.clawdao/config.json` 只有全局一个 `issueAgent.repoPath`，「**托管时选工作目录**」仍未做（一条 issue 指向别的仓库就没法办）；
  且「没有工作目录」这种**可修复**的错误仍会把 issue 标成终态（重启配置后不会自动重试）。
- ⚠️ **181 的上游口子还在**：`provider-composer.js` 的「内置模型 id + 用户自配 provider 端点」混搭仍会拼出 404 地址（那是 `node_modules` 里的上游代码）；
  本仓侧的防线是**钉用户自己配过的模型**。`resolvePinnedModel` 也没有对「目录命中的模型自身的 api/baseUrl 是否成对」做族校验。
  用户侧可立刻自保：把 deepseek 的端点与协议配成**成对**（`anthropic-messages` + `.../anthropic`，或 `openai-completions` + `.../v1`）。
- ⚠️ **派工（177）**：语义重复但文本不同 ⇒ 机制**不会**自动停（这是刻意的，相似度区间重叠 ⇒ 任何阈值都误杀），
  CEO 手里只有 `list_running_tasks` / `cancel_running_task` / `supersedesDispatchIds` 三条路；
  老快照（24h 落盘窗口内、没有 `taskFingerprint`）**不会被顶掉** ⇒ 升级后头一天可能仍有重复并行；
  排队是**进程内的** ⇒ sidecar 重启时排队单如实标失败。
- ⚠️ **Windows 派工通道（185）**：真 Windows runner 上的 CI 结论**没取到**（workflow 已推送，但本机无 GitHub 凭据 ⇒ 不冒充已验）；
  「把 mac 上含冒号的老文件搬到 Windows 仍能读」这条**未验**；
  `commands/fs.ts#writeTextFile`（`space_write` 同路）在 Windows + 路径含 `:` 时**仍会抛裸 ENOENT**（登记，属空间特性线，不是本次事故成因）。
- ⚠️ **换模型 / 派工可见性（186 / 187）**：桌面形态的端到端**未复测**（改的是前端构建产物，需重装才生效）；
  长回合（LLM `/prompt`）**仍**走渲染进程 `fetch` 并占那 6 条连接名额（这是池占满的另一半成因，另一单）；
  派工轮询风暴（每 3s × 每条运行中派工）**未降频**。
- ⚠️ **图片引擎（189）**：Windows / Linux 的 wasm 打包拷贝与 keep-awake 实现**未在实机验证**（本机只有 macOS/Windows 开发机，未做打包产物级验证）；
  `read` 工具自己触发的图片（不是用户附件）不经过 `req.images` ⇒ 不会触发 mismatch 警告，靠兜底技能注记兜住。
- ⚠️ **视觉 fail-open 的代价**：`models.json` 的 fail-open 会把非视觉模型也标成 `['text','image']`（如本地 ASR 条目）⇒
  真不支持时由上游显式 400（可诊断）。「已配置的视觉模型」清单可能包含「声明来自 fail-open」的模型。

### D. 本版明确「不做」的（避免误读为「漏了」）

- plan 166 的 `W3-1 / W3-2 / W3-3`（版本化 HTTP / 只读 MCP server / 市场第 7 类资产）—— 仍标「待用户拍板」。
- 把 PDF 塞进空间索引（需要引入异步扫描管线，另一个量级）。
- 一次性清历史垃圾（破坏性动作，需你明确授权）。
- 删 / 搬 `.clawdao-uploads/`、动 `config/wechat_accounts.json`、删 `~/ClawDao/clawdao.db`。
- 清归档副本（可能是你**唯一**的副本）。
- 改 `package.json` / `tauri.conf.json` 版本号、打 tag、发布安装包（由发版环节统一执行）。
- 任何「顺手重构」（发现别的问题单列报告，不擅自处置）。

⭐ 另外，`docs/plans/v1/v1.0.39/README.md` §7「执行中新发现的项」三条现状：
**N1**（`docs/api/internal-interfaces*.md` 4 条断链）**仍未收口**（见上面 B 段实测）；
**N2**（`buildToolCatalog` 仍在、旧取证作废）**已在本版按 E3 现查重做**（plan 172 W2-5）；
**N3**（超窗判定两份正则）**已收敛到 `packages/clawdao/src/shared/context-overflow.ts`**（plan 171 D3）。

### E. 版本号与产物

- `package.json` / `apps/desktop/package.json` / `packages/web/package.json` / `packages/clawdao/package.json` /
  `apps/desktop/src-tauri/tauri.conf.json` **全部已是 `1.0.39`**（本会话实测 `grep '"version"'`）。
- **`git tag v1.0.39` 尚未打**（本会话 `git tag --list` 无该 tag）⇒ 本文件不声称「已发布」。
- Windows ARM64 安装包已在本机构建；其它平台产物与签名、更新清单**均未产出**。

### F. 写作时仍在进行中的并行工作（不写进上面的“已修”清单）

- ⚠️ `docs/plans/v1/v1.0.39/` 目录下同时在写 **plan 190（派工耗时治理：命令时间预算 / 慢调用守卫 / 派工墙钟 / 耗时归因）**，
  它已登记进 `README.md` 的索引表，但写作本文件时**§4 门禁记录还是空的**、代码也未提交 ⇒
  **本文件不把 190 的任何一条当作已交付**。是否随本版发布、以及它修了什么，以它自己的 `§实施记录 / §4 门禁记录` 为准。
- ⚠️ 同一时期还有多个并行会话在同仓改动（会话列 UI / 反馈闭环 / 派工队列等），
  ⇒ 本文件引用的测试数字均**标注了来源 commit**，不当作「写作这一刻的全量基线」。
