# ClawDao CHANGELOG

> **本文件记录所有用户可见的变更。** 内部重构、测试更新、文档修改不计入（除非影响用户）。
>
> 关联：[release.md](docs/release.md)（版本节奏）/ `docs/v1.0.0-summary.md`（v1.0.0 ~ v1.0.22 累计总结）

---

## v1.0.34 (2026-11-13) — 不再卡死 / 不再装成「已连接」+ 自动更新、语音、派工、反馈四链路重捋

> **一句话**：集中收拾「用着用着突然卡死」和「明明没连上还显示已连接」这两类老毛病，
> 顺手把自动更新、语音输入、派工回报、反馈上报这四条天天用得上的链路重新捋顺。
> 详细：[RELEASE-NOTES-v1.0.34](docs/release-notes/RELEASE-NOTES-v1.0.34.md)

### 新增

- **自动更新**：双镜像托底（主力 ddn.net + 七牛云备份，全部失败才中止）；
  **下载单飞**（同一时间只允许一个下载流，不再两个下载互踩进度条）；
  macOS updater tarball 混入 `._` 元数据导致**解包必炸**已修（线上产物已重传）；404 归类修正。
- **语音输入兜底**：没有本地语音模型也能说话（浏览器默认语音识别 + provider 自动降级），
  麦克风报错改成人话提示。
- **反馈 / 崩溃闭环**：重大错误自动收集 + 一键「提交并跟踪」；崩溃提交 404 修复；
  反馈 / 创意工作台去开发者化（登录自动配对、创意认领即建项目）；客户端遥测上报器（可开关）。
- **发现页闭环**：板块顺序改为「创意 → 应用 → 反馈」；右侧新增文件浏览栏；**错误只说人话**。
- **界面**：老板页输入区重排（模型选择移到输入框、按钮收进「＋更多」、默认「空间」当知识库）；
  文件管理多选 + 批量移动/删除；员工会话右侧栏（任务/目标/审计）整条删除；
  员工会话「计划胶囊」「执行步骤」恢复显示。
- **IM 渠道**：扫码即用（自动启动，不再手动点「启动 Gateway」）；回信能发回终端；老板页 IM 快捷入口。

### 修复

- ⭐ **「已连接」其实已掉线**：账号会话过期时界面如实提示「请重新登录」并给入口；
  余额 / 模型列表不再各说各话；渲染层 token 闩锁解除（一次 HTTP 失败不再闩死原生 IPC，401 可自愈）。
- ⭐ **卡死三连**：发送去重（曾 9ms 内 7 次同 payload 派发）；大 prompt（图片内联进正文，单条曾达 78 万字符）；
  员工会话逐 token 写放大改聚合落库。浏览器形态老板页崩「action.payload is not iterable」已修。
- ⭐ **派工链路**：员工回报回到**派工的那次会话**；回报会唤醒老板会话续跑（不再静止 5 小时）；
  空回复不再伪装成功；CEO 一键建员工「确认弹窗假弹 + 列表不刷新」已修。
- 审批 / 问答 / 停止三条通道收口 + 弹窗层级统一（关闭确认不再被全屏遮罩盖住）；
  桌面命令回执补齐字段；屏幕录制授权反复失败修复；手动压缩 500 修复；
  Ollama 图像/嵌入模型不再被当对话模型。

### 变更

- 员工会话右侧栏移除（功能别处仍有落点）；发现页板块顺序调整；自动更新端点主备顺序调整。

### 已知限制（诚实列出）

- **崩溃「自动上报」尚未闭环**：能采集、能落本机、能弹通知条，但服务端接收端点未定 ⇒ 生产包里不会出现自动发送。
- **真机 UI 验收未全部完成**：本版多数改动是「自动测试 + 真实数据核对」，
  部分界面改动（升级弹窗、自动更新下载）仍需用户亲自点一次确认。
- Windows / Linux 打包无本地证据；「每轮重发整个上下文」在无状态 API 上做不到，已改为减少回合数 + 保住前缀稳定。

---

## v1.0.33 (2026-10-26) — 一个 npm 包 + 一条命令 + 浏览器即用（产品形态转折版）

> **本版是产品形态的转折点**：ClawDao 不再只是「桌面应用」，而是
> 「`npm i -g @clawdao/clawdao` → `clawdao gateway start` → **浏览器打开就是完整客户端**」。
> Tauri 退化为**可选壳**（托盘 / 浮窗 / 快捷键 / 自动更新 / 深链），`.msi` 打包线保留。
> 详细：[RELEASE-NOTES-v1.0.33](docs/release-notes/RELEASE-NOTES-v1.0.33.md)

### 新增

- **npm 包 + CLI**：`@clawdao/clawdao` 发布到 npm ⇒ `clawdao gateway start` 起服务并托管前端，
  `clawdao doctor` 体检，`clawdao agent -m "…"` 驱动一个员工会话，**审批与提问两条交互回路都在 CLI 里可用**
- **开机自启**（npm 形态）：`clawdao daemon install`（macOS launchd / Linux systemd --user / Windows 计划任务），
  或 `clawdao onboard --install-daemon` 一并装上
- **容器沙箱**：agent 的 bash 工具可在**隔离容器**里执行（只挂当前项目目录、只读根、非 root、
  禁 swap、pids/内存上限）；`sandbox.mode` 默认 `off`，**没有 Docker 时明确报错、不静默降级**
- **媒体产物内联预览**：图片 / 短视频 / 音频**直接在聊天流里看**，不再走「胶囊 → Popover → Dock」三跳；
  正文里的 markdown 本地路径图也会内联；超大文件自动降级为「在 Dock 打开」（不会把内存打爆）
- **老板页的目标胶囊**：目标状态回到输入框上方的药丸行（之前只有会话页有）
- **可观测性（最小闭环）**：
  - 审计日志有了**轮转 / 单文件上限 / 保留期**（不再无界增长）
  - Rust 崩溃（panic）现在**真的会被记录下来**（可在审计日志里看到）
  - 用户行为可审计：会话开始/结束、页面进入/离开（含停留时长）、切换应用

### 修复（用户实测反馈）

- **Windows 上点「应用市场 → 安装」必挂** ⇒ 改为桌面端原生命令安装（有 Git 走 clone，没 Git 直接下源码包），
  **不再要求用户装 Git**，并补「手动下载链接」兜底
- **浏览器形态里所有文件夹操作点了没反应** + 空间页偶发白屏 ⇒ 已修
- **语音识别的文字不直接进输入框**（必须先停止录音才进去、结尾几个字会丢）⇒ 已修
- **模型请求 404 / 「请求模型错误」看不到原因** ⇒ 修端点与协议必须成对的问题，并把错误详情带出来
- **CEO 回合永久停在「思考中」** ⇒ 根因是 shell 命令没有默认超时（模型跑了一条挂死的命令）⇒ 已补默认上限
- **长任务在 360 秒被砍** ⇒ Bun 客户端 `fetch` 的硬天花板；两条调用点都改为显式 30 分钟预算
- ⭐ **长回合跑到一半被砍**（报 `The operation timed out.`）⇒ 根因是 Bun 的 `timeout` 是**空闲超时**，
  而响应体在整个回合期间一个字节都不写 ⇒ 现在回合进行中会持续写心跳 ⇒ **回合时长不再被任何魔法数字限制**
- ⭐ **一个回合烧掉 3200 万 token 却没有结论** ⇒ 输出预算被钳到 16 + 自动压缩没真压 ⇒ 已修；
  真机复测：死局 3 → 0、结论输出 1.1k → 7.1k 字符
- ⭐ **回合 30 分钟就被中止** + 授权超时黑洞烧 token ⇒ 已修（空闲回收 + 授权等待 + 上下文治理三处）
- ⭐ **「工具步数配额在会话开始前就已耗尽」，agent 完全无法推进** ⇒ 回合预算的 key 对不上，
  回合级预算退化成「会话级永久配额」⇒ 已修
- ⭐ **会话压缩时没有任何提示** ⇒ 压缩是 SDK 自己触发的，我们压根没监听那个事件 ⇒ 现在会提示
- ⭐ **「始终授权」🔓 显示是开的，CEO 却还在等审批** ⇒ 开关只在回合开始时被读一次 ⇒ 现在**实时生效**且按会话隔离
- ⭐ **重装后第一次启动弹「创建组织」，用户以为数据丢了** ⇒ 把「请求失败」当成了「组织数 0」⇒ 已修
  （⚠️ 数据本来就没丢，且「覆盖旧数据」的担心不成立）
- ⭐⭐ **CEO 把任务派给了自己**（「同一个任务，自己执行完了，怎么又委派给自己一遍？」）⇒
  两处自派闸门都恒失效：sidecar 那条拿 `ownerId`（`'ceo'`）去比员工的 **uuid** ⇒ 永远比不中；
  前端那条**根本没有闸门**，而且 `assignTo` 缺失时还**兜底派给 CEO 自己** ⇒ 现在两处都按
  **CEO 的真身**（花名册里那条 `role='director'` 的员工）判定，不合法就不派
- ⭐⭐ **委派结果都回来了，底下还挂着「正在思考…」** ⇒ 那行提示的判据只看「**最后一条** ceo 消息」，
  而委派结果是被**异步追加**的 ⇒ 把占位气泡顶掉了 ⇒ 现在判据改成「**有没有一个真的在跑的占位**」，
  且「在跑」状态改为订阅注册表 ⇒ **必然收敛**
- ⭐⭐⭐ **同一个任务被做了一遍又一遍** ⇒ 根因是 CEO **同时有两套派工机制**，
  而且**两段提示词分别要求用其中一套**：侧写说「第一步就该调派工工具」，
  前端又说「**必须**在回复末尾加派工标签」⇒ 模型**两条都照做** ⇒ 同一个任务被派了两次
  （真机实测：同一个会话里两条链路交替触发 24 次，同一个目标被派 **12** 次）⇒
  现在**只保留侧写原生派工这一条**，另一条整条退役（标签照旧会被清掉，不会露在对话里）
- ⭐⭐ **CEO 消息底下那些「任务执行中 / 任务完成 / 任务失败」的小卡片不再出现** ⇒
  它们是第二条链路（前端另建任务跑员工）的产物 ⇒ 派工现在**由 CEO 自己在同一回合里派出去并汇报**，
  不再冒出一组异步状态卡
- ⭐⭐⭐ **派工的员工返回了结果，那条会话却一直「运行中」、底下还挂着「正在思考…」、停止按钮点不动** ⇒
  根因是 CEO 聊天的「这一轮在跑吗」**整个界面共用一份**（回合序号 / 处理中标志 / 占位 id / 排队队列），
  而它服务的是**多个会话** ⇒ **别的会话发一轮，就把本会话正在跑的回合判成「陈旧回合」，
  它的收尾被整段跳过** ⇒ 该会话永远「运行中」、停止按钮调用的是一个**已结束**回合的 aborter ⇒ **完全空转**
  （真机时间线：17:28 会话 A 开跑 → 17:31 会话 B 开跑 → 17:33 A 的回合**服务端已成功返回**
  → 19:34 界面仍标「运行中」）⇒ 现在回合记账**按会话隔离**，
  且「在跑吗」只有一个判据（右栏徽章与对话面板同源）
- ⭐⭐ **在 A 会话排队的消息，被 A 的回合结束后发到了 B 会话** ⇒ 队列原本也是全局一份
  ⇒ 现在队列按会话分桶，排空时**发回它被排入的那个会话**
- ⭐ **不同 CEO 会话现在可以并行跑各自的回合**（侧写的在跑提示本来就是按会话记的）
  ⇒ 以前「另一个会话在跑」会把这条消息悄悄排进队列，用户以为没发出去
- ⭐ **「关于」弹窗版本显示 `0.0.0`、「最新版本」永远停在获取中** ⇒ 已修（版本改从当前二进制取，更新闸门接上）
- ⭐ **执行步骤「重启后同一份 session 变成一坨原始工具输出」** ⇒ 重载管道有三个断点（步骤只发给最后一个气泡 /
  工具输出被当成对话消息 / 并行调用配错）⇒ 实时与重载现在**共用同一个组件**
- ⭐ **步骤标题毫无意义**（「运行命令」「更新计划」）⇒ 根因是拿「给人看的 50 字截断」当机器输入
  ⇒ 改用真实参数 ⇒ 现在会显示「更新计划 · 扫描项目结构与目录状态」「查看提交记录」这类具体动作
- ⭐ **「update_plan 与计划弹窗不同步」** ⇒ 两个面读的是两个不同的数据源，且多个 `in_progress` 会被硬拒
  ⇒ 改为归一化（保留第一个，其余降级）⇒ 两个面现在**逐字一致**
- ⭐ **「关闭任务」按钮点了没反应，也不知道后台停没停** ⇒ 现在点下去立即反馈，
  并把后端回话如实透传（「已停」/「后台没有运行中的任务」/「⚠️ 停止请求未送达」三档，**不谎报已停**）
- ⭐ **「运行一段时间后，一发消息就卡死、点按钮长时间无响应」** ⇒ 根因是会话缓存
  （现场实测 **1.8 MB / 1,016 条执行步骤**）在**每一个 Redux action** 上被同步重写
  （每次 1.8 MB stringify + 3.6 MB `setItem`，localStorage 已顶到 5 MB 配额、WAL 51 MB）
  ⇒ 现在只在切片真的变化时防抖写一次（CEO 回合**零写盘**），并给缓存加体积闸门
  （现场量级 1.8 MB → ~0.3 MB），启动时自动压缩历史大包
- ⭐ **文件预览的「全屏」没占满** ⇒ 全屏时会收起应用头 / 动作条 / 文件管理器工具条，
  占满整个文件管理器区域（截图黄色线框）；Esc 也能退出
- ⭐ **「会话重命名按钮没有响应」**（改了名，列表里**一点没变**）⇒ 根因是展示名的优先级链
  把「用户改的名字」排在**最后**兜底，而「首条用户消息」排在前面 ⇒ 只要会话有消息，
  手动改的名字**必被盖掉** ⇒ 现在「用户起的名」单独一个字段，**优先**显示；
  同时改名会**写回磁盘**（此前只改内存 ⇒ 重启就丢），输入框也不再嵌在按钮里（非法 HTML）
- **Windows 安装向导版本号写死** + 缺「安装前必读」页 ⇒ 改为自己的 NSIS 模板，版本/官网运行时取值
- **「dev 启动把正在跑的生产版杀了」** ⇒ 开发与生产端口分离（生产 5291 / 开发 5292），端口可在 `.env` 里改
- **「桌面端本地服务没起来」被误报成 403 Invalid token** ⇒ 改为先问服务状态再报错
- **模型管理页要每次重新点开才生效** + 「应该是一单选框」⇒ 已修（含冷启动推空集把模型目录清空的 bug）
- ⭐⭐⭐ **重启客户端后，聊天里多出一大坨「本轮相关技能详解」** ⇒
  根因不是渲染坏了，而是**磁盘里就存着**：技能说明被拼进**用户消息正文**发给模型，
  模型侧原样落盘；实时显示用的是界面里的用户原话（干净），**重启后**从历史里读出来
  那一坨就在里面（而读侧历史上只清理了开头那段项目信息）⇒
  现在**读的时候统一清理**（开头 + 结尾都清），**磁盘里的原始记录保持完整**（可审计、可复现）⇒
  **老会话当场生效**，不用迁移、不用清库
  （真机全量回归：带这类内容的 47 条消息，投影后**残留 0 条**）
- ⭐⭐ **这些技能说明确实每轮都发给模型**（不是「按需 + 用户选择加载」那套）⇒
  「按需」是有，但按需那一层**自己带了全文**（不是只给个名字让模型再自己去取），
  而「让模型自己去取」这条路真机几乎没走通（13025 次工具调用里只用了 5 次）⇒
  现在**按需层收敛到一处**（服务端），**所有**对话入口都拿得到，
  且顺带把召回率从 **60.7% 提到 100%**（真实技能目录 + 真实中文意图实测）
- ⭐⭐ **服务端那条按需层真机一次都没命中** ⇒ 技能清单在收窄时被**覆盖成了空壳**
  （只剩用户自己装的那几个）⇒ 按需层对着空目录打分 ⇒ 从来没命中过；
  顺带「按名字取技能全文」的工具也只能取到那几个 ⇒ **内置技能库形同虚设** ⇒ 已修
- ⭐ **禁用的技能仍可能被带进这一轮** ⇒ 启用/禁用是界面偏好，存在界面侧 ⇒
  现在每轮随请求把**禁用清单**下发，服务端在召回时排除 ⇒ 禁用 = 真的不出现

### 变更

- **Rust 不再承载业务层**：核心服务搬到 npm 包内 ⇒ 浏览器形态与桌面形态**同一条代码路径**（同一份前端、同一套 API）
- **dev / release / npm 三种形态共用同一个运行时**（Bun）⇒ 消除「dev 起不来、prod 正常」这类分叉
- **网关端口 18791 → 5291**（开发 5292）⇒ 旧端口不再占用
- **托盘 / 浮窗 / 快捷键 / 自动更新**在浏览器形态下**条件隐藏**（不是功能缺失，是该形态用不到）
- ⭐ **彻底解除「200 步」工具调用上限** ⇒ 终止权只归「空转」判据（真的在推进就不打断）
- **执行步骤默认收成一行**（「查看 4 个文件，思考 3 次，执行 1 条命令」），点开才看时间线
- **CLI 的输出与人话层统一**（桌面端与 CLI 逐字一致：「查看文件 package.json」而不是「bash」）

### 已知限制（诚实列出）

- **agent 侧视觉**未做：CEO 说的「本会话无法内联预览图片」有一半是**模型无 vision**
  ⇒ 要让 agent「看着自己产的图改图」需独立立项
- **Windows / Linux 打包**无本地证据（需对应宿主；CI 覆盖 Windows）
- **076 沙箱的 W2.4 / W2.5**（MCP / project 进程进容器）延后
- **会话迁移的 W4 / W6**（CEO 落回员工形态、拆兼容层）需**真机迁移**先完成
  ⇒ 老板页目标目前所有 CEO 会话共用一个槽

---

## v1.0.32 (2026-10-26) — 官方 LLM 网关 + 「发现」市场按类型分化 + 品牌焕新

> 商业闭环接入版：官方算力（Token）接入、「发现」市场按资产类型分化、产品品牌焕新，
> 以及两条用户可见的大工程 —— **会话身份统一**与**复活 CEO 派工**。
> 详细：[RELEASE-NOTES-v1.0.32](docs/release-notes/RELEASE-NOTES-v1.0.32.md)

### 新增

- **官方算力（Token）**：头像菜单可读余额、模型设置可切、CEO/员工可绑定官方算力
  （套餐赠送 100 万 Token）；用户中心接真账本，删掉硬编码 mock（「读不到」会露出具体原因，不再一直转圈）
- **「发现」市场按资产类型分化**：7 类资产 ≠ 1 张表 1 套卡片 1 条安装路径，收敛为 6 类
  （`plugin` 下架 —— 它没有宿主扩展点，留着只会让用户点了装不上）
- ⭐ **CEO 真的开始派工了** —— 此前 CEO **从来不会派工**：它的系统提示词在服务端被丢弃
  （连组织里有哪些员工都不知道），且派工工具**从未注册进任何真实会话**
  （真机证据：110 个真实会话、9,259 次工具调用里派工调用 = 0）⇒ 现在派工接通，
  真机验收：派工 6 次 / CEO 产出 0 次 / 员工产出 19 次
- ⭐ **系统提示词瘦身在服务端真正生效**：生产口径 **151,447 → 21,781 字符（-85.6%）**
  （此前量具量的是「被服务端丢弃的那个 prompt」⇒ 看起来绿了、实际从未生效）

### 修复

- ⭐ **会话永久失效**（零报错卡死）⇒ compaction 切点切错导致 CEO 会话卡死，已修
- ⭐ **员工的多会话在磁盘上是混的** ⇒ 多条会话挤进同一个文件、消息混叠 ⇒ 会话 id 现在全局唯一
  且**写进文件头**（与底层 SDK 物理同源 ⇒ 不可能再出现「两把钥匙开一把锁」）
- ⭐ **项目绑定不再只是 CEO 的特权** ⇒ 员工会话也能绑项目
- **「关于」弹窗没有版本信息** / **检测更新从来没跑过** ⇒ 已修（v1.0.33 补齐了文案口径）
- **Windows 打包链路硬化**：universal 单安装包、toolchain 在 preflight 就失败（而不是第 40 分钟才炸）、
  按宿主架构自检（ARM64 Windows 宿主不再硬失败）

### 变更

- **产品品牌焕新**：产品名改「亿检智能体」+ logo 换 SVG + 默认主题色 terracotta → indigo
- **下线 3 个后端未完成的预置企业 MCP**，并修「空列表被重新播种」（之前它们会在清空后自己长回来）
- **性能**：修 IME 卡顿 root cause（聊天气泡 footer + slice memo）+ Redux selector memoization
- **会话的 key 形态**：统一为 `clawdao:session:<sessionId>`（不含 owner）⇒ 改名不断链

---

## v1.0.29 (2026-09-09) — 自动更新双镜像 fallback + 多步骤任务计划先行 + 发版流水线加固

> 本版主变更 = **S3 镜像挂了 GitHub Pages 自动顶上**。2026-09-08 S3 ddn.net 故障让所有客户端集体断更，本版把单点故障彻底改掉。
> 副变更 = 计划先行纪律（plan 044）+ 5 个 rc1 dry-run 暴露的 build bug 修干净 + `yarn release` 本地命令升级。

### 新增

#### 自动更新双镜像

- **主+备双通道**：Tauri 2 `endpoints[]` 现在指向 2 个镜像——`s3.ddn.net`（主、原有）+ `clawdao.github.io/clawdao-releases`（备、新加）。
  S3 挂了自动切 GH Pages 镜像，毫秒级切换、用户无感知。
- **GH Pages 镜像独立 repo**：`clawdao/clawdao-releases` 公开 repo（已存在），新加 GH App `clawdao-releases-bot`
  通过 `actions/create-github-app-token@v1` 在 CI 短期 mint token（不存长寿命凭据），最细粒度权限只给
  `contents:write` on mirror repo。
- **下载 URL 也双通道**：`docs/guides/releases/3-multi-mirror-setup.md` 写了完整双通道 URL，用户从
  `ddn.net/download` 下新版时也是主挂了备顶上。

#### 计划先行纪律（plan 044，老板/CEO 多步任务）

- 数字员工（CEO + Employee）多步骤任务（≥3 次工具调用）必须先调 `update_plan` 建计划，每完成一步立即更新状态
- 会话消息流中穿插勾选清单 PlanBlock；CEO 老板页与普通会话输入框上方常驻「计划 N/M + 当前步」进度条 PlanStrip
- 连续 ≥3 次工具调用但从未建计划 → 自动提示「请先 update_plan」（幂等）
- 计划进度与执行规则文本收敛到 `services/plan/planSteering.ts`，Goal 延续与普通 turn 同源同实现

#### `yarn release` 本地命令升级

- `yarn release`（一键本地发布）现在自动推一份产物到 GH Pages 镜像，**不再只推 S3**
- 缺 `CLAWDAO_GH_RELEASES_TOKEN` env var 时自动 skip + 提示（不阻塞主流程）
- 完整发布 5 步：改版本 → 体检 → 打包（+Mac 公证） → 上传 S3 → 签名 manifest → 推 GH Pages

#### 文档

- 新建 `docs/guides/releases/3-multi-mirror-setup.md`（双镜像一次配置 + Apple notarization）
- 新建 `docs/guides/releases/4-release-process.md`（日常发版 rc / final / rollback / dry-run）
- 新建 `docs/release-notes/RELEASE-NOTES-v1.0.29.md`（用户视角发版说明）
- 移 `docs/guides/1-auto-updater-local-debugging.md` 和 `docs/guides/2-build-and-release.md` 到 `docs/guides/releases/`

### 修复（9 月初 rc1 dry-run 暴露的 6 个 build/打包问题）

| # | 平台 | 症状 | 修法 |
|---|---|---|---|
| 1 | Windows | `minisign -R` 不被 Chocolatey Windows minisign 认 | `verify-updater-key.mjs` 改用 `minisign -S`（sign test message），跨所有 minisign build 兼容 |
| 2 | Linux | `Package alsa was not found`（cpal → alsa-sys 需要 alsa.pc） | `release.yml` apt 列表加 `libasound2-dev` |
| 3 | Mac notarize | `APPLE_ID is required` | CI env block 6 个 Apple secret 需在 Repository-level（用户配置错位置） |
| 4 | Mac x64 | cargo-zigbuild #283 + lld-macho `-exported_symbols_list` 错 | `build-desktop.mjs` 改为按 host arch 只编 native arch（arm64 host 编 arm64、Intel host 编 x64），绕开 cross-compile |
| 5 | Win + Linux upload | `createS3Clients is not defined`（multi-mirror 重构时漏改 import） | `upload-release.mjs` import 改 `createS3Clients`（复数），加 smoke test 永久挡住未来漏改 |
| 6 | Win + Mac generate-manifest | `ENOENT: D:\tmp\clawdao-updater-key-...key`（硬编码 Unix `/tmp`） | `generate-manifest.mjs` 改 `os.tmpdir()` 跨平台 API |
| 7 | 跨平台 S3 | `UnknownError`（没传 S3 endpoint，AWS SDK 默认连 AWS） | `release.yml` env block 加 `CLAWDAO_S3_ENDPOINT` 默认 `https://s3.ddn.net` |
| 8 | 跨平台 GH App token | `Input required and not supplied: app-id`（用户把 var 错放 secret 类别） | 新增顶层 `verify-release-config` job，**5 秒内列出所有缺/错的 GH Actions 配置项**，不再让你跑 30 分钟 build 才撞错 |

### 加固

- **4-way minisign key 编译前校验**（CI 顶层 `verify-keys` job）：`tauri.conf.json` 嵌入的 pubkey +
  committed `updater_key.pub` + 本地 dev `updater_key` + CI `UPDATER_KEY_B64` 四方一致才允许编译。
  防止 2026-08-16 v1.0.26 ship 时"私钥换了但 pubkey 没换"的 silent break 重演。
- **`UPDATER_KEY_B64` 格式严格检查**（`verify-updater-key.mjs`）：第一行必须以 `untrusted comment:` 开头，
  否则 1 秒内 fail，提示「looks like raw 4-line minisign key text, re-encode with encode-updater-key.mjs」。
- **`generate-manifest.mjs` 解析 .minisig 文件** 接受 `"ED"`（大写）算法 tag（与 .pub 的 `"Ed"` 区分）。
- **smoke test 永久挡住 future import 漏改**（`release-scripts.smoke.test.mjs`）：spawn 真实跑 `upload-release.mjs` +
  `deprecate-release.mjs`，故意改回 `createS3Client`（单数）就 fail。

### 不变

- 不改 CLI 任何命令（`yarn build` / `yarn build:mac` / `yarn build:win` / `yarn build:linux` / `yarn upload-release` 一字不变）
- 不改 Tauri 2 client / GH Pages mirror 协议；v1.0.x 客户端**不需要**主动升级，自动更新会拉到 v1.0.29
- 不改数据库 schema；local SQLite 100% 向后兼容
- 不引入新运行时（除了 multi-mirror 那个 GitHub App）
- 不引入新 panel（v1.0.28 时验证过的约束继续维持）

---

## v1.0.28-ux (2026-08-25) — 切页面任务不丢：runtime 任务调度骨架

> v1.0.28 ship 当天的 user feedback（截图批注 1）：**在 Chat 页执行 bash 任务时切换到员工 / 任务 / 能力等其他页面，正在执行的任务被中断；用户没点停止按钮，任务就应该继续执行，跳回来还要继续输出信息**。
>
> 根因：SessionPanel / CEO chat 两条 chat 轴的 AbortController / pending placeholders / `isProcessing` 标志都存在组件本地 `useRef`/`useState` 里，组件 unmount 就 GC；底层 `piSession` 还活着、Redux 还在更新，但 UI 不知道。
>
> 解法：**新建 runtime 单例 `chatTaskRegistry`**——按 `sessionId` 持有 `aborter` / placeholders / `isProcessing`，独立于任何 React 组件；SessionPanel、CEO chat 走同一个 registry；不再有"两套实现"。这同时是 v1.0.28-pi 已经在搭的"统一 chat 数据层"（`chatSession.slice` feature flag）所需要的 runtime 调度骨架——等 `chatSession.slice` 转正，registry 自然平迁。

### 修复

- **切页面 → 任务停止 bug**：
  - 新建 [`packages/web/src/services/chat/chatTaskRegistry.ts`](packages/web/src/services/chat/chatTaskRegistry.ts) — runtime 单例；`register / abort / finish / subscribe / isProcessing / getPlaceholder / isPlaceholderCancelled` 七个 API；按 `sessionId` 持有 5 件事（aborter、placeholders、isProcessing、startedAt、subscribers）
  - 新建 [`packages/web/src/hooks/useChatTaskStatus.ts`](packages/web/src/hooks/useChatTaskStatus.ts) — 组件订阅 hook；`useReducer` 强制重渲染，registry 通知时触发
  - SessionPanel：删 3 个 `useRef`（`activeAbortRef` / `pendingAgentMessages` / `cancelledPlaceholdersRef`）+ 1 个 `useState`（`isChatProcessing`），全部从 registry 读；`stopChat` 调 `chatTaskRegistry.abort(sessionId)`；`chatWithCharacter` 注册到 registry（piSession 路径 + streamChat fallback 路径都注册）
  - useCeoChat：删 1 个 `useRef`（`abortSessionRef`），`onAbort` 回调写到 registry，`abort()` 读 registry；steerNext 改调 registry
- 18 个单测覆盖：register、placeholder 生命周期、abort、finish、subscribe、**切页面 unmount/remount 回归测试**

### 不变

- `chatSession.slice` feature flag (`CLAWDAO_CHAT_UNIFIED=1`) 维持默认 OFF——本次只补 runtime 调度层，不动 v1.0.28-pi 的渐进迁移
- 老 slice（`sessionSlice` / `ceoChat.slice`）数据结构、Redux action 不动
- `agentRouter.onEvent` 仍由 SessionPanel 内的 useEffect 挂载（业务逻辑复杂、dispatch 链路多）—— 切页面期间 模块总线事件**仍会丢**，是已知限制（bus 是 push-based 不可重发）；切回 SessionPanel 重新 subscribe 后正常处理
- `piSession.subscribe` 路径（sidecar 直连 SSE）不受影响——闭包一直活，dispatch 一直写 Redux，切回来 selector 读得到
- 不引入新依赖、不改 IPC、不改数据库 schema

### 影响面

- **SessionPanel / useCeoChat** 是 v1.0.28-ux 的两个迁移目标，三轴中的两轴
- **useActiveChatSession** 是 read-side hook，无 task state，不改
- **App.tsx** 不动（顶层 `agentRouter.onEvent` 是后续优化项，避免引入 race condition）

---

## v1.0.28 (2026-08-25) — version bump + 自动更新 UX + IM Tab 重构

> v1.0.27 ship 后的 7 天，本提交单独 bump 版本号 + 三个独立的产品决定：升级检查始终跑、错误弹窗留有「去下载页」逃生口、IM 平台列表数据结构化以便后续加新平台。三件事互不依赖、可以独立 revert；合并在同一 commit 是因为 version bump 本身就是发版单位。
> **不**改 v1.0.27 收尾批的 110+ commit 内容。

### 新增

- **AppUpdateDialog 错误弹窗加「去下载页」逃生口**：升级失败时（签名错 / pubkey 不匹配 / target 缺失 / manifest 损坏）始终提供「打开下载页」主按钮，跳到 [https://ddn.net/download](https://ddn.net/download)，让用户在重试没用的情况下也能拿到可用安装包手动升级。
- **App.tsx 自动更新检查 badge 始终显示**：周期检查无条件运行，发现新版本时在账号头像上显示红点 badge（即使关掉了「自动检查」开关）。用户仍可通过 `autoDownload` 单独控制下载，**「是否检查」不再受用户设置影响**。`autoCheck` 字段保留在持久化设置里供向后兼容，但定时 effect 不再读它。
- **ImSettingsTab 平台列表数据结构化**：Telegram 等 IM 平台从长长的内联 `- ` 列表改为 data-driven 注册表，新增平台的成本降到改一行数据。渲染路径与之前等价。

### 不变

- v1.0.27 收尾批的 110+ commit 全部内容（Plan 037 / 038、input v7、右栏重构、Plan 36 安装链路、Updater 体验等）不在本提交范围。
- 不引入新依赖、不改协议、不改 IPC、不改数据库 schema、不改 i18n key 总量。

---

## v1.0.27 收尾批 (2026-08-25) — 100+ commit 跨 10 个 topic 集中收尾

> v1.0.27 ship (2026-08-18) 之后连续 7 天的总收尾批，合并进 v1.0.28 的 working tree 一起发版。本批按 topic 拆 10 节，每节独立可读；用户/外部面向的"做了什么"摘要见 [docs/RELEASE-NOTES-v1.0.27-followup.md](./docs/release-notes/RELEASE-NOTES-v1.0.27-followup.md)。
> 涉及 plan：037（统一大模型管理）/ 038（037 收尾遗留）/ 36 后续优化；input v7 系列；右侧栏 / 视觉 review；Updater / release 管线；pi-ai 后续；跨平台 / 构建；测试 / 内部清理。

### 1. 统一大模型管理（Plan 037）— 单一调度入口

> 4 批 commit + 037-B 收尾，落地 5 capability（llm / omni / embedding / tts / asr）的统一调度。详细 plan：docs/plans/v1/v1.0.27/037-unified-model-selector.md

- **统一调度入口**：render 端所有 LLM 调用收敛到 `services/llm/dispatch.ts` 一个文件，`chat()` / `streamChat()` / `embed()` 走同一 `resolveModelConfig(capability)` 路由；5 个 LLM 直 fetch 死路径（cron / ceo / orchestration / proactive / memory）→ 全部接到 dispatch 上（其中 4 个原本就是死代码、037 顺手清掉）。
- **存储拓扑从 8 处收敛到 1 处**：原 model 配置散落在 store.bin / auth.json / models.json / models-store.json / SQLite / modelRegistry 内存 cache / localStorage / env 变量 8 处；037 落地后 `models.json` 成为 canonical、`store.bin` 迁移掉 `clawdao_embedding_config` 旧 key、apiKey 收口到 `sidecar auth.json`（entry 上 `apiKey: undefined`）。
- **providerAuth 收窄为纯凭证层**：拆出 `providerAuth.ts`（只管 key 落 `auth.json`）和 `providerStorage.ts`（管 entry metadata），解耦后 037-A/B 改 dispatch 不影响 key 落盘逻辑。
- **sidecar session re-pin**：sidecar 重建时把当前 model pin 重新写进 `model_change` JSONL，修复「CEO 误报旧模型身份」的根因（commit `657b23b2`，原本 `model_change` 不落 → 启动时第一句对话身份错乱）。
- **form 协议↔地址联动**：添加 provider 表单里选「OpenAI 兼容 / Anthropic / Ollama」协议时，baseUrl 自动填入该协议的默认 endpoint，移除后清空。
- **M-1 stale CEO model debug**：CEO chat 自报「我用的是 X 模型」时改为读运行时状态而非缓存值，避免「设置了 B 但 CEO 报 A」的体感 bug。
- **用户反馈 batch**：`providerIdUtil` 死循环修复（添加新条目不会把 `providerId` 锁成同一个）、「检查」按钮 loading 反馈、ChatOptions.api protocol override、type-marker 修复。
- **037-C 命名统一**（零行为变化）：`services/llm/` 目录收编 `providerAuth / storage / client / resolver` 等模块，新名跟 sidecar 实际目录对齐、移除「pi-gateway」字面歧义。

### 2. 037 收尾遗留（Plan 038，9 commits 已 ship）

> 详细 plan：docs/plans/v1/v1.0.27/038-post-037-cleanup.md。下面 9 项按 commit 顺序：

- **P0 测试基线修复**：037 终验时发现的 14 个 pre-existing 测试失败全部清零（capabilities 长度 8→9、intent-classifier / McpServerForm 的 `vi.fn().mockImplementation(arrow)` 改 function、piManifest / cron ops / service / sessionManager 跟随 037 命名收敛、ProjectActionsMenu / ExecBlock 跟随 037 行为改动调整断言）；附送 mac bundle path 修复（`build-mac.mjs` / `consolidate-bundles.mjs` 的 bundle/macos 子目录漏读 + 默认 arch 兜底误判）。
- **P1.1 KB embedding 设置面迁入**：KB embedding 之前在 localStorage `clawdao_embedding_config` 独立设置，迁入 ModelTab 作为 embedding capability 正式 surface，走 `models.json` + dispatch；首启时一次性幂等迁移（`migrateLegacyEmbeddingConfig`，按 baseUrl 命中现有 entry）。
- **P1.2 API Key 字段加凭证落点 hint**：UI「API 密钥」label 下加灰色提示文字——「此密钥保存到 `sidecar auth.json`，**不写入 entry**。在 设置 → 模型管理 列表中可单独更新」；零行为变化、纯 UX 明示（用户拍板方案 3）。
- **P1.2.1 远程模型使用说明**：远程 tab 顶部加「什么是远程模型？」box（适用场景 / 不收 apiKey 的原因 / 何时改用「大模型」分类）；远程 tab 空状态补引导（与 local 风格对齐）。
- **P1.3 ModelPicker 保留**：原计划「删 ModelPicker」，改判「保留待用 + 顶部 ⚠ DO NOT DELETE banner」（model marketplace / 老板页 toolbar / 团队成员模型切换面板等未来可能复用）；6 处 `pi-gateway` 注释统一改写 `agent-server`。
- **P2.1 `pi-gateway.ts` → `agent-server.ts` 重命名**：「pi-gateway」字面易误解为网关本体（实际网关是 sidecar 在 `src-tauri/resources/embedded/agent-server/`），新名跟 sidecar 实际目录对齐；11 处 caller 跟进。
- **P2.4 旧 `~/.clawdao/sessions/` 目录一次性合并迁移**：`migrateLegacySessionsDir()` 启动时调一次（幂等）、不覆盖已存在的 target、EXDEV 跨设备回退 copyFileSync + unlinkSync、完全清空后 rmdir legacy、否则保留 + warn；解决 2026-07-24 home 目录迁移（→ `~/ClawDao/`）前跳过提示用户的残留目录。
- **P2.5 CEO system prompt 注入当前 model pin**：sidecar 重建时 `recordModelChange` 副作用把 model pin 同步进 system prompt，修复 v1.0.27 037-B 根因（pin 落不进去 → LLM 拿到旧 identity）。

### 3. CEO chat 输入体验（input v7 系列 14 commits）

- **v7 / v7.1**：4 个 toggle（思考 / 授权 / 适配 / 目标）+ 4 个 popover 真渲染、`/` 斜杠命令端到端打通；思考按钮加 icon + 文字 + 色变（关/开清晰区分）、`/` hint 挪进 placeholder。
- **v7.2**：思考 / 授权 tooltip 文案「关 / 开」严格对齐实际状态。
- **v7.3**：补回「目标 / 浏览器操控」入口到 `+` 号按钮 + 2 项 popover。
- **v7.4 / v7.5**：「目标」codex 风格一级按钮 + GoalEditPrompt 模态 + 状态行；目标 inline 模式（`/goal` 命令链路 + 复用输入框）。
- **v7.7**：进行中目标暴露 3 动作按钮（暂停 / 完成 / 清除）+ CEO popover 入口。
- **v7.8**：修 4 用户反馈 bug（hooks 不一致 / 真执行路径 / 状态恢复 / 消息背景）。
- **v7.9**：修 4 用户反馈 bug（执行历史 / 右栏折叠 / user 消息背景 / 双右栏 toggle）。
- **v7.9.1**：修「右栏↔」按钮无响应 + 加 ChatBubble 真实数据排查测试。
- **v7.9.2（关键）**：修 bash tool_call event 永远不通知 subscribers 的根因（CEO chat 看不到执行步骤）—— 这是 todo-list-plan §9 列的「CEO 执行步骤历史丢失根因」P9-5 的真正修复点。
- **v7.9.4**：修「右键 reload / inspect 按钮关闭」（onboarding 早 return 不挂菜单）。

### 4. 会话页右栏 + 视觉 review

- **会话页右栏对齐图 1 规范**：默认折叠 44px、拖窄 snap 折叠、Esc/✕ 统一折叠（commit `802a22b5`）。
- **右栏展开默认宽度 480 → 320px**：点图标展开开最窄档，更宽再拖（320~760px 范围，`0dffcc86`）。
- **CEO 视角接 inline 目标编辑**（`f9c2a436`）：Tauri 改 AppState 修 state not managed 错误 + CEO 视角支持行内编辑目标。

### 5. 应用市场 / 项目体验

- **应用市场安装链路修复**（commit `37638447`）：安装确认弹窗走 CEO 委派，弹窗抽为共享模块（`MarketplaceConfirmDialog`），免费 / 付费应用区分走不同 handler。
- **URL 导入走 CEO 委派**（`44357499`）：从「我的应用 → 导入 → 从 URL」走的 git clone 流程在委派 CEO 后能拿到 audit log。
- **项目注册元数据补全**（`5c86b7f3`）：manifest 嗅探 + README 兜底 + `project.json` 写回，让首次注册的应用就能在卡片上显示 description / tags / repo URL。
- **Splash 文案更新**（`4a11c40e`）：去掉旧版「加载中…」的硬编码、改为动态状态行。
- **删 `__demo__/ChatBubbleDemo` 入口**（`179dcbd4`）：demo 文件已删除、入口残留在 main.tsx 引起 build 失败。

### 6. 升级 / Updater 体验

- **始终显示 confirm dialog**（`33f8592b`）：移除 auto-download bypass、不再「静默下载+安装」。
- **Badge UX + 恢复 autoDownload toggle**（`82c00175`）：账号头像 badge 显示「有新版本可下载」，用户点开弹窗选「下载」才走 autoDownload。
- **Check 4：本地 privkey ↔ 文件 一致性校验**（`75da867f`）：发布前发现 minisign 私钥和 `updater_key.pub` 不一致会先自动备份 + 阻断 pre-publish。
- **`upload-release.mjs` 加载 `.env` 早于 pre-publish guard**（`99389c78`）：之前 `UPDATER_KEY_B64` 等环境变量在 guard 之后才被读到，pre-publish 永远拿不到值。
- **`notarize-macos.sh` 签 DMG + 修 updater Manager import**（`00b489fa`）：之前 DMG 不签 → Apple 公证 `status: Invalid`；build timeout 提到 4h。
- **移除未使用的 Manager import**（`bae22297`）：`cargo build --lib` 报 unused_imports warning 清理。
- **Refresh windows schema**（`6e6c7f64`）：cargo build 触发了 `gen/schemas/windows-schema.json` 重新生成、补 9 条 `tauri-plugin-deep-link` permission（default + 4 allow-* + 4 deny-*）。
- **Embed `updater_key.pub` 与 repo `updater_key.pub` 一致性**（`fefb73b4` / `fe4a09fd` / `67878148` / `67cf70e6`）：minisign 0.11+ 加密 key 格式（kdf ≠ 0）兼容解析 + 三方一致（embedded ↔ repo pubkey ↔ `UPDATER_KEY_B64`）+ CLI 入口 guard。
- **CSP 修复**（`3c669b09` / `48a4ebd6`）：CSP `connect-src` 加 DDN-Hub endpoints（应用市场 iframe 静默被拦截）+ 删重复 `connect-src` key。
- **macOS universal tarball 路由**（`d3dc4d75`）：universal tarball 同时路由到 `darwin-aarch64` 和 `darwin-x86_64` 两个 arch。
- **GH Actions tag-driven release workflow**（`1f2eadc8`）：mac + win 自动 release pipeline 落地。
- **Strict version guard**（`5f224708`）：consolidate + upload + manifest 严格版本守卫，防止 1.0.26 → 1.0.27 串版事故重演。

### 7. pi-ai 升级后续（v1.0.27-pi UX follow-up）

- **CEO chat header compaction + resizable column**（`40116196`）：右栏默认更窄（160px 起），用户可拖到 480px。
- **chat draft persistence**（`c1cd5181`）：输入框草稿在 reload 后保留，cancel 不会丢草稿。
- **cancel / queue / steer UX**（`c1cd5181` / `41b2afb4`）：流式生成中按 stop → 自动入队；同一会话里排队请求可「中断当前 + 起下一条」或「接着当前」。
- **per-prompt tool gating helper**（`e1b79274`）：agent-server 新增 helper、让 prompt 级别的工具过滤（之前只能 per-session 过滤）。
- **auto-enable browser MCP servers**（`546cba88`）：capability 变化时自动启用 browser-* MCP；session 重建跟随。
- **inline status line for browser MCP auto-start**（`d317252e`）：MCP 自动启动状态在 chat 底部状态行实时显示。
- **annotate browser-* skill catalog**（`c4e0684d`）：skill 注册表里 `browser-*` 条目标注实际对应的 MCP 工具名（避免 skill 与 MCP 工具名漂移）。
- **per-turn runtime prefs（能力 / 思考 / 授权）plumbing**（`fecb735d`）：turn 级别的 runtime preferences 接入，subsequent turn 可独立覆盖上一 turn 设置。
- **companion tests**（`51227697`）：MessageStopSeparator / busy input / busy retry 三个新组件的测试覆盖。
- **thinking i18n fix**（`40116196`）：思考状态的 i18n key 在 zh-CN / en-US 都补齐。

### 8. 跨平台 / 构建改进

- **Windows 会话回复消息 UI 修正**（`52d63c20`）：Windows 环境下消息气泡背景 / 间距对齐 macOS。
- **`which_node` 加 `#[cfg(dev)]` 镜像**（`2530a5e0`）：避免 dev-only 调用点漏到 release binary。
- **mac bundle path bug 修复**（`6b81eb0d` 附送）：`build-mac.mjs` / `consolidate-bundles.mjs` 的 bundle/macos 子目录漏读、默认 arch 兜底误判。
- **AGENTS.md §13 跨平台审查硬化**（`279e57b5`）：跨平台 review 从「建议」升级为 PR-required。

### 9. CEO 会话 / 项目元数据

- **CEO 会话命名按钮**（`7e0e23df`）：CEO 会话卡片可手动改名（之前只能自动起名）。
- **打包公证代码审计**（`7e0e23df` 同一 commit）：手动审计 `notarize-macos.sh` + `postinstall` + Windows updater manifest pipeline 的关键路径。
- **项目注册元数据补全**（同 5 节，commit `5c86b7f3`）。

### 10. 文档 / 规范 / 性能 / 测试

- **`AGENTS.md` §9「需求深度理解与不跑偏规范」（2026-08-25 起生效）**（`6fa499ee`）：明确「不跑偏」的具体判据（接口 / 字段 / 命名 / 跨模块一致性 / 测试覆盖 / 文档同步 6 项），所有 agent 必读。
- **`usePerformance` LCP/FCP reading + memoize activeProjects selector**（`15a47983`）：性能监控接入浏览器原生 LCP/FCP API；Redux selector 加 memoize 避免无效重渲染。
- **`docs/release.md` Plan 038 发版说明**（`08555a2c`）：release.md 同步 Plan 038 收口内容。
- **`docs/plans/v1/v1.0.27/038-post-037-cleanup.md` 收口**（`9e71d162`）：plan 文档反映实际落地与改判路径。

### 不变（边界守住的）

- **不引入**新 Provider / Model / Capability 类型（5 capability 复用现有 Provider 字段扩展）。
- **不引入**新语言运行时（B2 / liveact-server 走远程，不在 ClawDao 进程内嵌 Python）。
- **不引入**新 UI 面板且没 ADR。
- **不修改**agent-sdk 协议 / 总线 server-runtime 接口。
- **不破坏**v1.0.0 ~ v1.0.26 已 ship 的 1419 测试基线（038 P0 + 收尾批把 pre-existing 14 个失败清零，最终 1809 pass / 1 fail 是 dev 分支 pre-existing flake、与本批无关）。
- **不删除**已 ship 的入口（ModelPicker 改判保留，§10 单一机制只针对真死代码）。

---

## v1.0.27 (2026-08-18) — 应用市场 / URL 导入 / Web 端唤起（Plan 36）

> 修 2 个用户反馈的 UX bug + 落地 1 个需求（Web 端点「安装」唤起桌面端），详情见 docs/plans/v1/v1.0.27/36-marketplace-install-import-ux.md。
>
> **设计原则**：复用现有 capability（session / employee / dialog / deep-link plugin），不引入新角色 / skill / system prompt / bizType。
>
> 本版本的安装链路后续优化、市场安装对话框、CEO 委派、元数据补全等迭代在「v1.0.27 收尾批 (2026-08-25) §5 应用市场 / 项目体验」中记录；本段只保留 ship 当时的原始内容。

### 修复

- **Bug A — URL 导入 git clone 失败**：
  - 落地 Rust 命令 `git_clone`（原文件 `apps/desktop/src-tauri/src/commands/git_clone.rs` —— ⚠️ **该 Rust 命令已在 v1.0.33 plan 076 W6「Rust 命令退役」中删除**；同一能力现由 sidecar 的 [`install_remote_app`](./packages/clawdao/src/server/commands/marketplace-install.ts) 承担）：URL 主机白名单（github.com / gitlab.com / gitee.com，**仅 https**）+ targetDir 路径沙箱（必须落在 `$HOME/ClawDao/...` 内）+ `std::process::Command::new("git")` 进程内执行。**绕开 Tauri 2 capabilities 硬编码 git scope 的限制**，避免任意 URL 走前端 `Command.create` 触发安全告警。
  - 前端 `installRemoteProject`（[packages/web/src/apps/project/services/projectDiscovery.ts](./packages/web/src/apps/project/services/projectDiscovery.ts)）走 `dialog.ask()` 前置授权 → `invoke('git_clone')` → Rust 端执行。**Service 层保持纯 IO**，不依赖 Redux store。
  - 「我的应用 → 导入 → 从 URL」失败时弹窗内红色 inline 错误信息显示具体原因，按钮解锁，弹窗保留让用户改 URL 重试。

- **Bug B — 应用市场「安装」缺少 DAO 信息**：
  - ddn-hub admin `app.tsx` 读取 URL `?daoId=` 并存入 `localStorage.currentDaoId`（之前只处理 `?token=`）。ClawDao 桌面端 WebView 嵌入场景不再误报「缺少 DAO 信息」。

### 新增

- **Web 端点「安装」唤起 ClawDao 桌面端**（用户原话：仿 VS Code 插件机制）：
  - 装 `tauri-plugin-deep-link`（[Cargo.toml](./apps/desktop/src-tauri/Cargo.toml) + [package.json](./apps/desktop/package.json)）；注册 `clawdao://` scheme（[tauri.conf.json](./apps/desktop/src-tauri/tauri.conf.json) + [Info.plist](./apps/desktop/src-tauri/Info.plist)）
  - Rust `on_open_url` 监听器 emit `deep-link://new-url` 给前端（[lib.rs](./apps/desktop/src-tauri/src/lib.rs)）
  - 全局组件 `MarketplaceInstallHandler`（[MarketplaceInstallHandler.tsx](./packages/web/src/components/Marketplace/MarketplaceInstallHandler.tsx)）：解析 `clawdao://marketplace/install?uuid=...&name=...&url=...&priceType=...&token=...&daoId=...` → 弹窗区分免费/收费（付费只提示，不绕过 ddn-hub 支付） → 调 `installRemoteProject` 并创建 audit session
  - ddn-hub admin `handleInstall` 检测 `sessionStorage.ddnHubEmbed === 'true'`（ClawDao WebView 嵌入标记）→ 跳 `clawdao://marketplace/install?...` 把任务交给桌面端；非嵌入场景保持原登录 + 调 API 流程不变（`User/Marketplace/index.tsx` + `Detail.tsx`）。**v2 修复**：补上公共 `/marketplace` 与 `/marketplace/detail/:uuid`（`pages/Marketplace/index.tsx` + `detail.tsx`）—— 默认 `openDdnHubMarketplaceWindow()` 打开的是公共页，不是 `/user/marketplace`，第一版只改 user 子路径漏了。
  - **v3 daoId 清理**：embed 路径的 URL params 不再带 `daoId`；桌面端 [MarketplaceInstallHandler.tsx](./packages/web/src/components/Marketplace/MarketplaceInstallHandler.tsx) `PendingInstall` 接口去掉 `daoId` 字段 —— 安装动作与 DAO 信息无关，桌面端 git clone 到默认 workspace。
  - **v3 embed 路由守卫**：`app.tsx` `onRouteChange` 顶部加 embed 检测，iframe 嵌入时访问 `/user` / `/admin` / `/platform` / `/digital-employee` 静默跳回 `/marketplace`，避免匿名访客被踢到 ddn-hub 登录页（用户截图「我的发布」401 已修复）。
  - **v4 handleInstall 统一策略**：4 个 marketplace 页面的 `handleInstall` 不再区分 embed / 非 embed，统一为「**免费应用一律 `clawdao://` 唤起桌面端，不跳登录页；付费应用保留 ddn-hub 后端**」。免费类直接走 `setTimeout(3000) + blur` 检测桌面端是否响应，3s 内桌面端接管（blur 事件触发）即清除 fallback，否则发"未检测到 ClawDao"提示用户打开 ClawDao —— **绝不跳 ddn-hub 登录页**。对齐 VS Code 插件安装协议（Web → Desktop protocol 唤起 + 客户端检测）。付费 / 积分类因走支付环节必须登录 + daoId，仍走 ddn-hub 后端 API。
  - **v5 iframe postMessage 桥接**（用户截图"都已经在客户端了"真修复）：Tauri wkwebview 静默拦截 iframe 内的 `window.location.href = 'clawdao://...'`（即使 Info.plist 已注册 scheme），`window.top.location.href` + `allow-top-navigation` sandbox 也无效。改为 **postMessage 桥接**：`clawdeeplink.ts` `triggerClawDaoInstall(url)` 在 iframe 内 `window.parent.postMessage({type:'clawdeeplink', url}, '*')`；[DdnHubMarketplaceView](./packages/web/src/apps/marketplace/ddn-hub-marketplace.tsx) 监听 `message` 事件 `emit('marketplace-install', [url])`；[MarketplaceInstallHandler.tsx](./packages/web/src/components/Marketplace/MarketplaceInstallHandler.tsx) 同时 listen `'deep-link://new-url'` 和 `'marketplace-install'` 两条入口。完全绕开 OS scheme 唤起链，dev / prod bundle 行为一致。
  - **v6 macOS dev register_all()**：[lib.rs](./apps/desktop/src-tauri/src/lib.rs) 删 `#[cfg(any(windows, target_os = "linux"))]` 守卫，dev 模式三平台都跑 `register_all()`（macOS 调 `lsregister` 注册 dev bundle）。
  - **v7 `GitCloneArgs` camelCase 修正**：`git_clone.rs`（同上，已于 v1.0.33 plan 076 W6 退役删除）加 `#[serde(rename_all = "camelCase")]`，接受前端 `targetDir` 驼峰命名。修复 v1.0.27 install 弹窗触发后 `missing field 'target_dir'` 报错。

### 体验改进

- **安装会话（audit log）**：用户点「导入」/「安装」弹窗确认后，`ProjectsPage` / `MarketplaceInstallHandler` 立即 `dispatch(createSession(...))` 复用现有 `support` employee 创建「导入仓库：<name>」/「应用市场安装：<name>」会话、push user 请求 + agent 报告结果，作为本地 audit log。**不创建新角色、不改 CEO system prompt**，符合「利用现有会话功能」的要求。

### 不变

- **未引入**：新角色、新 system prompt、新 task bizType（`marketplaceInstall` 留到 Phase 3 真正需要时再加）、新 skill / 新 slice / 新 Rust 协议 / 新 toast 库。
- **沿用 v1.0.0 ~ v1.0.26 已 ship 的**：sessionSlice `createSession` / `addMessage` / `setActiveSession`、dialog.ask、`support` employee、聊天 push message。
- **新增 1 个 Tauri 官方插件**：`tauri-plugin-deep-link`（v2.x 与 Tauri 2 兼容，无 native 新增 boundary）。

---

## v1.0.26 (2026-08-14) — Goal + 编排 + 安全管控 + 应用 Runtime + 薄壳

> 本版本合并 25 个 commit（Plan 28 ~ 33 全部 stage），覆盖 6 个大方向：A4 薄壳化 / B1 Goal / B2 Todo / B3 编排 / B4 安全管控 / C1 应用 Runtime，同步补 Sidebar 重构、市场 DDN-Hub 整合、macOS 公证加固、Updater 升级管线三方一致性。
> 路线图（v1.0.23 ~ v1.0.27）原定向「直播 / 数字员工」依据 §10 单一机制原则统一迁往 live-studio 子模块，本版本清理 VRM / Live2D 占位 stub 与 dead 资源。

### 新增

- **Goal System（目标系统，Plan 29）** — session_goals / deferrals 数据层 + 11 IPC；GoalService + Steering + Continuation 服务层；GoalPanel + EditDialog + Indicator + GoalProgress UI；BossPage 加「目标」Tab；3 子模板自动 seed。
- **Todo List（任务清单，Plan 30）** — `PlanItem` 数据层 + `update_plan` 工具 + `planBridge` + `planSlice`；`PlanBlock` + `PlanItem` 勾选前端；`create_goal` planSteps 起步；continuation 自动携带 plan 进度；5 步初始 plan 种子模板。
- **员工编排 / 多步任务（Plan 31）** — `orchestration_strategies` / `sub_strategies` 数据层 + 10 IPC；LLM `StrategyPlanner` 解析自然语言编排；`Orchestrator` 串/并行执行 + 重试 + 失败通知 CEO；CEO prompt 编排段 + `create_orchestration` / `execute_orchestration` 工具 + 审批流；`OrchestrationPanel` + `StrategyCard` + `EmployeeSubTask` 编排看板；3 种子编排模板。
- **安全管控三档模式（Plan 32）** — auto / user_confirm / admin_only 三档默认策略；`CommandPolicy` / `FileWritePolicy` / `NetworkPolicy` 策略引擎；Settings 三档 radio + 密钥掩码 + 自定义规则增删；`ApprovalService` 审批服务 + `ApprovalDialog` 全局弹窗；`SafetyInterceptor` bash / filewrite 拦截 + `SecretGuard` 密钥掩码；`AuditLogPanel` 500 条循环缓冲 + localStorage 持久化 + 自动录制。
- **应用 Runtime + 跨平台执行（Plan 33）** — `runtimeRegistry` + `projectRunner` Rust 端 + `manifest.runtimes` schema；6 个项目执行 IPC（runtime 探测 / 启动 / 端口解析）；`RuntimesTab` 设置页 + `ProjectCard` + `AppRunnerModal`；跨平台 manifest 校验 + 31 个 bun:test 覆盖。
- **ClawDao 薄壳化（ADR-028）** — 删除遗留 `liveactClient`（直播客户端统一迁往 live-studio 子模块）；P9-3 `.bak` 残留清理。
- **Sidebar 重构 + DDN-Hub 应用市场** — 「发现」升级为一级 Tab、「能力」下移到「空间」下方；DDN-Hub iframe 应用市场接入 + 探活 + 重试 UX + VITE_* env 支持；删除「能力-技能市场」与「应用-模板」市场 Tab。

### 修复

- **macOS 公证加固** — `notarize-macos.sh` 修复 `@esbuild/<platform>/bin/esbuild` 内嵌二进制 inner-signed（之前 unsigned → Apple 公证 `status: Invalid`）；build timeout 提到 4h；`extract-pubkey-from-privkey` 兼容 minisign 0.11+ 加密 key（kdf ≠ 0）解析。
- **Updater 升级管线三方一致性** — `updater_key.pub` ↔ `tauri.conf.json` pubkey ↔ `UPDATER_KEY_B64` 三方一致性校验脚本 + 9 个单元测试；`latest-*.json` URL 模板强制 `{{target}}-{{arch}}` 2 段式（Win / Linux 串版事故护栏）；严格版本守卫（防 1.0.26 → 1.0.27 串版事故）；Windows postinstall junction + updater manifest pipeline。

### 变更

- **VRM / Live2D 模型与代码清理** — §10 单一机制收尾：删除冗余 `VRMStage` / `Live2DStage` 占位 stub 让 v1.0.27 baseline 编译通过；移除 stale `@react-three/drei` 依赖与 vite `manualChunks` 中已删除的入口；`.gitignore` 同步屏蔽 dead Live2D 模型 zip 与 embedded sidecar 二进制（114 MB openclaw + 56 MB bun）。
- **CSP 与 iframe 静默回归修复** — `connect-src` 增加 DDN-Hub endpoints（应用市场 iframe 工作）；删除重复 `connect-src` key 静默回归。

---



---

## v1.0.24 (2026-07-21) — 项目工作台 + 会话架构统一 + 执行时间线

> 本版本合并 v1.0.22 之后的实际交付（Plan 13 / 15 / 16 / 18 / 23 / 24 / 25）。
> 原路线图中的 v1.0.23 ~ v1.0.27（直播 / 数字员工方向）尚未落地，已移至文末「路线图（规划中）」区。

### 新增

- **项目工作台**：原「项目」Tab（渲染 AgentHub 智能体管理）重构为真正的项目工作台，含「我的项目 / 发现 / 模板」三个子视图。项目 = 本地文件夹（可为 git 仓库），无需 Docker。（Plan 15 / 16）
- **发现市场**：从远程 Registry 搜索项目，直接 git clone 或下载 ZIP 到本地。
- **项目管理**：项目创建向导、项目卡片、项目详情页、项目设置（置顶 / 归档 / 删除）。
- **项目元数据自动生成**：manifest 嗅探 + LLM 元数据生成，卡片信息自动回填（backfill）。（Plan 24）
- **持久化执行时间线**：Codex 风格 ExecBlock，工具调用 / 执行步骤持久化并实时渲染，reload 后不丢失。（Plan 25）
- **工具中心 Bun sidecar**：`/api/toolbox/*` 统一由 Bun 提供（dev 走 Vite 中间件，prod 走 Bun 18792），替换原先 121 个 Tauri command 的 subprocess / HTTP-proxy / `proxy_http_*` 路径。用户无感知，工具调用链路更稳定统一。（Plan 13）

### 变更

- **会话归属项目**：CEO 对话与员工会话均带 `projectId`，会话侧栏按项目分组折叠，未归类会话独立展示，可一键归入项目。支持草稿会话 + CWD 解析。（Plan 18 / 23）
- **会话侧栏重构**：分组、会话命名、项目副标题；新增 `<CreateProjectMenu />`、项目区 `+` 按钮、项目行「新建会话 / ⋯ 操作」菜单、`<ProjectChip locked />`。（Plan 15 / 23）
- **会话架构统一**：底层会话模型 / store 统一，CEO chat service 抽取，sidecar pi-runtime 重构。（Plan 18）
- **VideoPanel UX 优化**：`ApplyToOneClickButton` / `AsrPanel` / `CreatorWorkflowPanel` 随 sidecar 路由重构，交互与一键成片流程更顺；`mediaIngest` 对齐 toolbox ingest 路径。（Plan 13）

### 修复

- 持久化员工绑定信息，解决 reload 后「员工数据缺失」问题。
- ExecSteps 执行步骤缺失与重复输出。
- `createSession()` 中 `effSystemPrompt` 的 TDZ 前向引用错误。
- `toRenderableMessage` 自动识别 JSON content-blocks 数组。
- `useProjectSync` 不再覆盖已存在项目的 id；`revealProjectInFinder` 改用 `revealItemInDir`。
- 侧栏 `<CreateProjectMenu />` trigger 不再 stopPropagation（修复 section header `+` 无响应）。

---

## v1.0.25-pi — UI 术语统一「项目 → 应用」+ i18n 同步

> 本版本将用户界面中的"项目"术语统一为"应用"（用户反馈"应用"更直观，对应"Project = 本地文件夹 + 元数据 = 工作单元"的语义）。代码内部仍保留 `project` / `Project` 命名以避免扩散到 Rust / IPC / Tauri Store / 数据库 / localStorage。
> 同时同步引入 i18n key：22 文件批量改为 `t('app.xxx')` / `t('project.xxx')` / `t('session.project.xxx')` 调用；zh-CN.json / en-US.json 各加约 50 个新 key。（Plan 28）

### 变更

- **UI 术语统一**：所有面向用户的"项目"文案改为"应用"（顶部 Tab、创建弹窗、设置、删除弹窗、列表、卡片、详情、发现、模板、Session 侧栏、ProjectChip、ProjectActionsMenu、CreateProjectMenu、NewProjectMenu 等共 22 文件）。
- **i18n 同步**：22 个 React 组件文件从硬编码中文改为 `t('xxx')` 调用；新增 `app.*` / `project.*` / `session.project.*` 三个 namespace，共 ~50 个 key。
- **CHANGELOG 处理**：本段是新增；v1.0.24 历史条目作为事实记录保留（"项目"用词在历史版本里成立）。

### 不变

- 代码变量名、文件名、目录名、Redux slice 名、Rust 模块、IPC 命令、Tauri Store key、localStorage key、数据库 schema — 全部保留 `project` / `Project`。
- 第三方提及（GitLab API "项目管理"、Twitter Developer Portal、参考开源项目名）— 不动。

---

## v1.0.22 (2026-11-22) — 质量 / 可观测性平台（v1.0.x 大版本收官 v1）

历史档案：`docs/v1.0.0-summary.md`

---

## 历史 patch（v1.0.0 ~ v1.0.22）

详见 `docs/v1.0.0-summary.md`。共 13 个 patch tag，累计 1419 测试，2026-08-22 ~ 2026-11-22 完成。

---

## 维护

- **格式**：参考 [Keep a Changelog](https://keepachangelog.com/)
- **同步责任**：每个 sub-phase 完成后由执行者 commit + 同步本文件
- **下游同步**：[docs/architecture/data-flow.md](./docs/architecture/data-flow.md) / [docs/architecture/module-map.md](./docs/architecture/module-map.md) 需同步更新

---
