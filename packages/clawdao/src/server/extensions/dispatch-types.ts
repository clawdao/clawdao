/**
 * `extensions/dispatch-types.ts` —— 派工的 **wire 形状**（sidecar ↔ pi-runtime）。
 *
 * ⭐ v1.0.33 / fix-52：从 `dispatch-to-employee.ts` 抽出来。
 * 理由：那个文件已经撞 800 行硬门槛，而这些类型与「工具怎么实现」无关，
 * 是**契约**。`dispatch-to-employee.ts` 继续 re-export，保持既有 import 面不破。
 *
 * @module extensions/dispatch-types
 */

import type { ToolTimingSummary } from './tool-timing';

/** 本工具执行时需要的**当前会话**信息（由 pi-runtime 注入，避免循环依赖）。 */
export interface DispatchSessionContext {
  /** 会话 key（bus topic）。 */
  sessionKey: string;
  /** 会话归属（'ceo' | employeeId）——用来判「自派」与「源能否派工」。 */
  ownerId: string | null;
  /** 会话当前 cwd（= 用户选的应用）。 */
  cwd: string | undefined;
  /**
   * ⭐ v1.0.33 / fix-52 —— 会话**当前实际模型**（wire id）。
   *
   * 用途：目标员工设成「跟随 CEO」而 CEO 记录又解析不出来时的兜底；
   * 也让「跟随」在员工→员工转派时仍有一个确定值。
   */
  model?: { provider: string; id: string };
  /**
   * ⭐ v1.0.33 / fix-53 —— 发起会话绑定的**应用**（`session-projects.json`）。
   *
   * 用途：派工给目标员工建的**新任务会话**继承它 ⇒ 侧栏按应用分组
   * （用户 2026-10-31：「该会话应该放在 clawdao 的应用分组之下」）。
   * 未绑定 ⇒ `null` ⇒ 不写绑定（前端还有 cwd 兜底，见 plan fix-53 §2.3）。
   */
  project?: { projectId?: string; projectPath?: string } | null;
}

/** 派工所需的最小 prompt 请求形状（与 pi-runtime 的 EmployeePromptRequest 对齐）。 */
export interface DispatchPromptRequest {
  prompt: string;
  systemPrompt?: string;
  cwd?: string;
  tools?: unknown[];
  modelProvider?: string;
  modelName?: string;
  /**
   * ⭐ plan 166 §4.29（S2）—— 自定义 / 本地 provider 的协议与端点兜底
   * （同 `EmployeePromptRequest.modelApi/modelBaseUrl`：pi-ai 合成模型时用）。
   * 整理面板的模型下拉选中本地条目时随单带上。
   */
  modelApi?: string;
  modelBaseUrl?: string;
  /**
   * ⭐⭐⭐ fix-42 —— **中断信号**（从派工工具的 `signal` 透传下来）。
   *
   * ⚠️⚠️⚠️ **为什么必须传**（真机 2026-10-29）：
   * 旧实现**没有**这个字段 ⇒ 用户按「停止」只杀掉了 CEO 的回合，
   * **员工的回合继续跑**（实测 Lisa 从 10:02 跑到 10:22，整整 20 分钟）
   * ⇒ 目标一直「忙」⇒ 后续每一次派工都撞
   * 「Agent is already processing」⇒ **死循环的物理原因**。
   *
   * ⇒ 现在：CEO 回合被中止 ⇒ 员工回合**一起**被中止 ⇒ 目标立刻变闲。
   */
  signal?: AbortSignal;
  /**
   * ⭐⭐ fix-42 —— **排队语义**。
   *
   * Pi SDK 的 `session.prompt()` 在**目标正在跑**时：
   * - 不传 ⇒ 直接抛 `"Agent is already processing"` ⇒ 派工失败；
   * - 传 `'followUp'` ⇒ **排队**，等当前回合结束后自动执行，
   *   并且 `prompt()` **立即 resolve**（不阻塞 CEO 的回合）。
   *
   * ⇒ 目标忙时不再「失败」，而是「已排队」⇒ CEO 拿到明确回话 ⇒ 不会盲目重试。
   */
  streamingBehavior?: 'steer' | 'followUp';
  /**
   * ⭐ fix-52 —— 派工路的模型 pin 不允许静默失败。
   * 见 `pi-runtime.ts` 的 `strictModelPin`。
   */
  strictModelPin?: boolean;
  /**
   * ⭐⭐⭐ v1.0.33 / fix-53 —— **任务级会话 id**（一单一会话）。
   *
   * 派工每次生成一个新的 uuid ⇒ 目标员工的这次任务落在
   * `clawdao:employee:<employeeId>:<sessionId>` 这个**独立会话**里
   * （独立 JSONL / 独立上下文），不再追加进员工的唯一历史会话。
   *
   * 不传 ⇒ 历史 1:1 行为（员工聊天路径，一字不变）。
   */
  sessionId?: string;
  /**
   * ⭐⭐ v1.0.38 —— **只读整理轮**（用户 2026-12-08 拍板）。
   *
   * `true` ⇒ `pi-runtime` 算活跃工具时只留 `tool-gating.TIDY_TOOLS`
   * （`space_list` / `space_read` / `space_search` / `space_tidy_submit`），
   * 写 / 删 / bash / edit **一律不在场**。
   *
   * ⚠️ 手动路径（`space_ai_prepare`）不传这个字段 —— 用户自己点发送，
   * 改由**会话级标记**收口（见 `commands/space-tidy-session.ts`）。
   */
  tidyMode?: boolean;
}

export interface DispatchPromptResponse {
  success: boolean;
  reply?: string;
  error?: string;
  /**
   * ⭐ fix-42 —— **这次请求是被排队了，而不是立刻执行**。
   *
   * ⭐ 含义：目标员工当时正在跑 ⇒ SDK 把消息排进它的下一轮。
   * ⇒ 派工工具据此给 CEO 一句**明确**的回话（而不是让 CEO 以为派失败了）。
   */
  queued?: boolean;
  /**
   * ⭐⭐ v1.0.39 / plan 190 ④ —— **本回合的工具耗时归因**（时间花在哪个工具上）。
   *
   * ⚠️ 真机派工 `b66a95b4` 跑了 83 分钟、powershell 占 4290 秒 ⇒
   *   只报「用了 83 分钟」对 CEO 与用户**没有决策价值** ⇒ 必须带上归因。
   */
  timing?: ToolTimingSummary;
}
