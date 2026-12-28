/**
 * agent-server-bus-events.ts —— **kind 型**总线事件的分发（v1.0.34 / plan 092 W3）
 *
 * ## 为什么要拆出来
 *
 * `agent-server.ts` 是本仓最长的适配器文件之一（硬门槛 800 行）。它里面
 * 混着两类东西：**会话生命周期**（订阅 / 取消 / 回合事件）与
 * **sidecar → 桌面 的总线事件分发**（`kind` 字段那一族）。
 *
 * ⇒ 后者是一个**内聚**的单元（每个 `kind` 对应一个桥接模块），
 *   拆出来既让主文件瘦身，也让「这条事件有没有人接」变得**一眼可见**。
 *
 * ⭐ 为什么事件名**从共享真相源取**而不是写字面量：
 *   总线事件名是**跨进程契约** —— 两侧各写一个字面量 ⇒ 拼错一个字母
 *   ⇒ 事件发出去**没人收**且**没有任何报错** ⇒ 弹窗永不出现
 *   （真机 2026-11-05 的根因就是这一族事件**压根没对齐**）。
 *   真相源 = `packages/clawdao/src/shared/desktop-command-kinds.ts`。
 *
 * @module services/adapters/agent-server-bus-events
 */
import { handleAskUserQuestionEvent } from '../bus/askUserQuestionBridge';
import { handleSelectOrgEvent } from '../bus/selectOrgBridge';
import {
  handleCreateEmployeeProposalEvent,
  handleCreateEmployeeRequestEvent,
} from '../bus/createEmployeeBridge';
import { handleInstallAppRequestEvent } from '../bus/installAppBridge';
import { handleMemoryAddRequest } from '../bus/memoryAddBridge';
import { handleMemorySearchRequest } from '../bus/memorySearchBridge';
// ⭐ plan 197 §19 B 线 —— computer-use（截屏 / 控件树 / 输入注入）走同构往返。
import { handleComputerUseEvent } from '../bus/computerUseBridge';
import {
  COMPUTER_USE_REQUEST_KIND,
  CREATE_EMPLOYEE_PROPOSAL_KIND,
  CREATE_EMPLOYEE_REQUEST_KIND,
  MEMORY_SEARCH_REQUEST_KIND,
  SELECT_ORG_REQUEST_KIND,
} from '@clawdao/clawdao/shared/desktop-command-kinds';

/**
 * 分发一条 **kind 型**总线事件。
 *
 * ⚠️ 各桥接都**自带幂等**（按 callId 去重）：bus 的每一帧都可能是
 *   SSE `?since=` 重放的 ⇒ 重复投递必须被吸收（否则会重复建人）。
 *   载荷不合法时各桥接**静默丢弃并 warn**（不抛给上层）。
 */
export function dispatchBusKindEvent(data: unknown): void {
  // ponytail: ask_user_question extension 用 `kind` 字段（不是 type），
  // payload 里塞 callId/sessionKey/question/options/multiSelect。
  if ((data as { kind?: string }).kind === 'ask:user-question') {
    handleAskUserQuestionEvent((data as { payload?: unknown }).payload);
  }
  // plan 159 — select_tenant 请求选组织（web 从服务端取列表后弹窗）。
  if ((data as { kind?: string }).kind === SELECT_ORG_REQUEST_KIND) {
    void handleSelectOrgEvent((data as { payload?: unknown }).payload);
  }
  // v1.0.33 / plan 052 §0.2.5：create_employee extension 请求桌面建人。
  // ⚠️ 与 ask 同构的 bus 往返 —— sidecar **无法直接调 Rust**
  // （5292 是 toolbox，Rust 侧无 /tauri 路由），只能请桌面办事。
  //
  // ⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认**与**落库**是**两条**事件：
  //   · `create-employee-proposal` ⇒ 桌面弹窗问人（**不写任何东西**）
  //   · `create-employee-request` ⇒ 桌面落库
  // （以前只有后者，而弹窗是在后者里弹的 ⇒ 模型说「弹窗确认」时弹窗不存在）。
  if ((data as { kind?: string }).kind === CREATE_EMPLOYEE_PROPOSAL_KIND) {
    void handleCreateEmployeeProposalEvent((data as { payload?: unknown }).payload);
  }
  if ((data as { kind?: string }).kind === CREATE_EMPLOYEE_REQUEST_KIND) {
    void handleCreateEmployeeRequestEvent((data as { payload?: unknown }).payload);
  }
  // v1.0.33 / fix-09：install_app extension 请求桌面执行安装。
  // ⚠️ 与 create-employee 同构的 bus 往返 —— sidecar 不能直接调 Rust，
  //   只能请桌面办事；桌面侧会校验「这次安装用户确认过」再执行。
  if ((data as { kind?: string }).kind === 'install-app-request') {
    void handleInstallAppRequestEvent((data as { payload?: unknown }).payload);
  }
  // v1.0.33 / plan 075 W6 —— 记忆写入请求（sidecar 的 memory_add 工具
  // → 桌面端 memoryManager.add → 回填）。
  if ((data as { kind?: string }).kind === 'memory-add-request') {
    void handleMemoryAddRequest((data as { payload?: unknown }).payload as never);
  }
  // ⭐ 2026-11-30 记忆/梦境审计修复 —— 记忆检索请求（sidecar 的
  //   memory_search 工具 → 桌面端 FTS + 梦境候选 → 回填）。
  if ((data as { kind?: string }).kind === MEMORY_SEARCH_REQUEST_KIND) {
    void handleMemorySearchRequest((data as { payload?: unknown }).payload as never);
  }
  // ⭐ plan 197 §19 B 线 —— computer-use 请求（sidecar 的 computer_use_* 工具
  //   不能自己操作桌面 ⇒ 请桌面代为 invoke Rust 命令）。
  if ((data as { kind?: string }).kind === COMPUTER_USE_REQUEST_KIND) {
    void handleComputerUseEvent((data as { payload?: unknown }).payload);
  }
}
