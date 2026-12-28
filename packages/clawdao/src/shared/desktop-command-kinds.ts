/**
 * desktop-command-kinds.ts — sidecar ↔ 桌面**总线事件名**的唯一真相源
 *
 * ⭐⭐ v1.0.34 / plan 092 W1 —— 为什么这件事需要一份**共享**常量
 *
 * 现场（真机 2026-11-05）：模型说「请在弹窗里确认同意一次」，
 * 而**弹窗根本不存在** —— 因为「提案确认」这条事件**压根没有**：
 * 老实现只有「落库」那一条事件，弹窗是塞在落库流程里的。
 *
 * ⇒ 教训：**总线事件名是跨进程契约**，两侧各写一个字面量 ⇒
 *   拼错一个字母 ⇒ 事件发出去**没人收** ⇒ 而且**没有任何报错**
 *   （发布端只管 publish，订阅端只是没听见）。
 *   ⇒ 这类「拼错即静默失效」的东西必须**只有一份**。
 *
 * ⭐ 与 plan 077 的 `shared/exec-summary.ts` 同一套路：
 *   纯 TS / 零 DOM / 零 Bun API ⇒ web 与 sidecar **共用同一份**。
 *
 * @module shared/desktop-command-kinds
 */

/**
 * 「建员工**提案确认**」事件 —— ⛔ **只问人，什么都不写**。
 *
 * ⚠️ 与 {@link CREATE_EMPLOYEE_REQUEST_KIND} **必须分开**：
 *   合并成一个事件 ⇒ 「弹窗」与「写库」变成同一个动作
 *   ⇒ 无法做到「**人点头之前一个字节都不写**」。
 */
export const CREATE_EMPLOYEE_PROPOSAL_KIND = 'create-employee-proposal';

/**
 * 「建员工**落库**」事件 —— 真正写 `employees` 表。
 */
export const CREATE_EMPLOYEE_REQUEST_KIND = 'create-employee-request';

/**
 * 提案确认的等待时长（毫秒）—— **两端同源**。
 *
 * ⚠️ 为什么不是 30s（普通桌面命令的默认值）：30s 是给「桌面执行一条命令」
 *   的，而提案确认要**等人读完人格描述再点按钮** ⇒ 30s 一到就报
 *   「桌面端未响应」⇒ 模型以为失败 ⇒ 重新提案 ⇒ 而用户其实点了
 *   ⇒ **建出两个同名员工**（真机 2026-11-05 的库里有两条 Zuckerberg）。
 *
 * ⇒ 3 分钟：够读完一段人格描述，又不至于让用户干等太久。
 *   桌面弹窗的自毁时长**由这个值下发**（plan 085 G3：两端不许各猜一个数）。
 */
export const PROPOSAL_CONFIRM_TIMEOUT_MS = 180_000;

/**
 * 「选择目标组织（租户）」事件 —— plan 159。
 *
 * sidecar 发此事件 → web 用服务端组织列表渲染可搜索弹窗 → 用户选一张
 * → 回传 daoId。选项只来自服务端（防 AI 编造），sidecar 全程不碰凭证。
 * 两侧共用此名，拼错即静默失效（见文件头教训）。
 */
export const SELECT_ORG_REQUEST_KIND = 'ask:select-org';

/**
 * 「记忆检索」事件 —— 2026-11-30 记忆/梦境全链路审计修复。
 *
 * sidecar 会话此前**只有** `memory_add`（plan 075 W6），没有 `memory_search`
 * ⇒ 员工/CEO 无法主动查记忆库（memories_v2 只能经桌面端 Tauri 命令访问，
 * 与写入同构只能走 bus 往返）。桌面端桥接执行 FTS 检索 + 梦境日记候选
 * 匹配后回填 `data`（JSON 字符串，见 `DesktopCommandResult.data`）。
 */
export const MEMORY_SEARCH_REQUEST_KIND = 'memory-search-request';

/**
 * 「computer-use 桌面操作」事件 —— plan 197 §19 B 线。
 *
 * sidecar 的 `computer_use_*` 工具**不能自己操作桌面**（截屏 / 控件树 / 输入注入
 * 都在 Rust 侧，且要 macOS 授权）⇒ 与 `create-employee-request` 同构走 bus 往返：
 *   1. sidecar `requestDesktopCommand(sessionKey, COMPUTER_USE_REQUEST_KIND, { op, … })`
 *   2. 桌面桥接收到 → `invoke('computer_use_*')` → 回填
 *   3. 桌面 `POST /api/desktop-command/result` → resolve sidecar 的 Promise
 *
 * ⚠️ 结果走 `DesktopCommandResult.data`（JSON 字符串）—— 截图 / 控件树这类
 *   结构化载荷都塞在里面（白名单只放行已声明字段，见 desktop-command.ts）。
 */
export const COMPUTER_USE_REQUEST_KIND = 'computer-use-request';
