/**
 * EmployeeAdapter — Browser-compatible implementation using HTTP Gateway
 *
 * Wraps the HTTP Gateway as a ClawDao AgentAdapter. Unlike the original
 * in-process SDK, this communicates via HTTP to the Pi Gateway sidecar.
 */
import type { ToolDefinition } from '@clawdao/shared-types';
import type {
  AgentAdapter,
  AgentEvent,
  AgentInstance,
  AgentStatus,
  Task,
  TaskResult,
  EventCallback,
  Unsubscribe,
  Employee,
} from '@clawdao/shared-types';
import { createEmployeeSessionViaAgentServer, type AgentServerSession } from './agent-server';
// ⭐ v1.0.35 / plan 133 —— 执行参数与会话输入框**共用同一份契约**（单一机制）。
import type { ChatRuntimePrefs } from '../chat/types';
import { getAllSkillToolDefinitions } from '../skillRegistry';
import { emitToolCallEvent } from '../agentRouter/toolCallBus';
import { getPlanSnapshot, mirrorUpdatePlanFromToolEvent } from '../plan/planBridge';
import { stringifyToolPayload } from '../plan/planEcho';
import { recordToolCall, takeTurnSteering } from '../plan/planGuard';

/**
 * v1.0.10 — MiniMax-MCP integration: inject the MCP tool catalog into the
 * employee system prompt so non-CEO chats (IM / SessionPanel / Voice) can
 * do implicit MCP calls the same way CEO chat does.
 *
 * The async wrapper calls the sync `buildEmployeeSystemPrompt` first, then
 * appends `buildToolCatalog().prompt` (which performs the live
 * `mcpBridge.listTools()` round-trip). Failures degrade gracefully — the
 * employee keeps the base prompt and just skips the MCP catalog block.
 */
import { buildToolCatalog } from '../../features/mcp/buildToolCatalog';
import { buildPlanUseRules } from '../plan/planSteering';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { legacyEmployeeTopic } from '../session/sessionIdentity';

export type { Employee } from '@clawdao/shared-types';

/**
 * Build the session key Pi uses to identify a session.
 *
 * ⭐ v1.0.32 / plan 070 W3 —— 实现收拢到 `services/session/sessionIdentity`
 *   （前端侧的**唯一** key 构造入口）⇒ 规则不再散落在 4 个文件里。
 */
export function buildEmployeeSessionKey(employeeId: string): string {
  return legacyEmployeeTopic(employeeId);
}

/**
 * ⭐⭐ 2026-11-30 记忆/梦境全链路审计修复 —— **员工工具清单唯一真相源**。
 *
 * 缺陷（与 plan 075 W6 的 memory_add 事故同构，且范围更大）：
 * 旧实现把 `customTools`（FE skillRegistry 的 ~25 个工具）名字原样列进
 * system prompt，但 sidecar 会**丢弃**桌面传来的 customTools
 * （JSON 序列化丢 `execute()`，见 sidecar `pi-runtime.ts` createSession 注释）
 * ⇒ 员工被承诺拥有 kb_search / glob / grep / run_shell / schedule_task …
 *   等一大批**会话里根本不存在**的工具 ⇒ 一调就撞「unknown tool」。
 *
 * ⇒ 清单改为 **sidecar 扩展真实注册的工具**（`pi-runtime.ts`
 *   `extensionFactories`）+ Pi 原生工具。sidecar 新增/移除工具时必须同步这里。
 */
export const SIDECAR_EMPLOYEE_TOOLS: ReadonlyArray<string> = [
  'read',
  'write',
  'edit',
  'bash',
  'web_search',
  'memory_add',
  'memory_search',
  'load_skill',
  'update_plan',
  'ask_user_question',
  'install_app',
];

/** Build the system prompt that Pi sees when running an Employee. */
export function buildEmployeeSystemPrompt(
  employee: Pick<Employee, 'roleTitle' | 'roleGoal' | 'roleBackstory' | 'personality' | 'systemPrompt'>,
  // ⚠️ 参数保留（兼容既有调用方签名），但清单**不再取自它** —— 见
  // SIDECAR_EMPLOYEE_TOOLS 注释。
  _customTools: ToolDefinition[] = [],
): string {
  const parts: string[] = [];

  const roleTitle = employee.roleTitle?.trim();
  const roleGoal = employee.roleGoal?.trim();
  const roleBackstory = employee.roleBackstory?.trim();
  const personality = employee.personality?.trim();
  const customPrompt = employee.systemPrompt?.trim();

  if (customPrompt) parts.push(customPrompt);
  if (roleTitle) parts.push(`# 角色\n你是 ${roleTitle}。`);
  if (roleGoal) parts.push(`# 目标\n${roleGoal}`);
  if (roleBackstory) parts.push(`# 背景\n${roleBackstory}`);
  if (personality) parts.push(`# 性格\n${personality}`);

  if (parts.length === 0) {
    parts.push('你是一个乐于助人的数字员工。');
  }

  parts.push(
    `# 工具\n你具备以下工具能力：${SIDECAR_EMPLOYEE_TOOLS.join(', ')}` +
    '（另有 MCP 服务器提供的 mcp__* 工具，以实际会话为准）。',
  );

  parts.push(`# 工具使用规则（必读）
1. 需要读写文件的请求，**优先使用 Pi 原生工具**：「read」读文件，「write」写文件，「edit」修改文件，「bash」执行命令。它们在项目目录内安全可靠。
2. 凡是涉及"实时 / 联网 / 当前 / 最新 / 查询外部信息 / 不知道 / 不确定"的用户请求，**第一步必须先调用相关工具**（如 web_search），不要直接回答。
3. 需要回忆过去的事实、偏好、配置、配方时，用「memory_search」检索长期记忆；用户说「记住 / 记一下」时用「memory_add」写入。
4. 如果工具调用失败，**不要在文本中编造结果**，如实说明失败原因。
5. 调用工具后，**用工具返回的真实数据回答用户**。不要绕开工具结果自己编。
6. 工具列表里没有的能力 → 告诉用户当前不具备此能力，不要假装自己有。`);

  // Plan 044 (W2) — plan-first discipline for multi-step tasks (shared text).
  parts.push(buildPlanUseRules());

  return parts.join('\n\n');
}

/**
 * v1.0.10 — async variant that also injects the MCP tool catalog.
 *
 * Use this from any non-CEO entry point (IM session, SessionPanel,
 * scheduled task) so the employee LLM has the same MCP awareness that
 * `buildCeoSystemPrompt` already gives the CEO chat.
 */
export async function buildEmployeeSystemPromptWithMcp(
  employee: Parameters<typeof buildEmployeeSystemPrompt>[0],
  customTools: ToolDefinition[] = [],
): Promise<string> {
  const base = buildEmployeeSystemPrompt(employee, customTools);
  try {
    const { prompt, failed } = await buildToolCatalog({ onlyEnabled: true });
    if (failed.length > 0) {
      console.warn('[buildEmployeeSystemPromptWithMcp] some MCP tool list failed:', failed);
    }
    if (prompt) return `${base}\n\n${prompt}`;
  } catch (e) {
    console.warn('[buildEmployeeSystemPromptWithMcp] tool catalog build failed (non-fatal):', e);
  }
  return base;
}

/** Minimal shape of the AgentSession API we depend on. */
export interface PiSessionLike {
  subscribe(listener: (event: AgentEvent) => void): () => void;
  prompt(text: string, options?: { expandPromptTemplates?: boolean }): Promise<string>;
  abort(): Promise<void>;
  dispose(): void;
}

/** Session creation options */
export interface CreateSessionDeps {
  employeeId: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  /** Project workspace path for Pi native file tools (read/write/edit/bash) */
  cwd?: string;
  /**
   * ⭐ v1.0.33 / fix-37 —— 模型 pin（wire provider id + 模型名）。
   *
   * 派工路（`taskQueue.slice.ts`）会把「员工实际用哪个模型」的解析结果
   * 传下来 ⇒ 员工的显式选择**第一次真的生效**（此前这两个字段只被当成
   * 「有没有配模型」的闸门，**从不**下发给 sidecar ⇒ 员工实际跑的是
   * sidecar 的默认模型）。
   */
  modelProvider?: string;
  modelName?: string;
  /**
   * ⭐ v1.0.36 —— resolvePinnedModel 的兜底协议/端点（与 CEO 路
   * `CreateCeoSessionOptions` 同名）。只做透传，不在这里做默认值推断。
   */
  modelApi?: string;
  modelBaseUrl?: string;
  /**
   * ⭐ v1.0.35 / plan 133 —— **任务级会话 id**（定时任务一任务一会话）。
   *
   * 为什么定时任务要单独一个会话：
   *   ① **授权要能说了算** —— 会话的「始终授权」实时覆盖值（用户在交互会话里点开关）
   *      会**盖过**请求里带的值 ⇒ 定时任务在同一个会话 key 上跑时，
   *      用户一次「关掉授权」就能让无人值守任务重新卡死 ⇒ 独立会话 key ⇒
   *      没有覆盖值 ⇒ **任务自己的授权策略说了算**。
   *   ② **上下文不互相污染** —— 定时任务的对话不该塞进用户正在聊的员工会话。
   *
   * ⚠️ 传了它 ⇒ 会话 key 变成 `clawdao:employee:<id>:<sessionId>`
   *   （侧写 `employeeSessionKeyOf` 与前端 `employeeTopicFor` 逐字同源，见 fix-53）。
   */
  sessionId?: string;
}

/**
 * Create a Pi session using HTTP Gateway (browser-compatible)
 */
export async function createEmployeeSession({
  employeeId,
  systemPrompt,
  tools,
  cwd,
  modelProvider,
  modelName,
  modelApi,
  modelBaseUrl,
  sessionId,
}: CreateSessionDeps): Promise<AgentServerSession> {
  return createEmployeeSessionViaAgentServer({
    employeeId,
    systemPrompt,
    tools,
    cwd,
    modelProvider,
    modelName,
    modelApi,
    modelBaseUrl,
    // ⭐ v1.0.35 / plan 133 —— 任务级会话 id（定时任务一任务一会话）。
    sessionId,
  });
}

/** Minimal employee shape carried through task payloads (v2.16 — self-evolution fix). */
interface PiEmployeeShape {
  id: string;
  name?: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  personality?: string;
  systemPrompt?: string;
  /**
   * ⭐ 2026-11-30 记忆/梦境审计修复 —— 员工绑定的知识库。
   * 派工路径此前从未消费该字段 ⇒ 统一检索的 KB 路恒空（第五路外的
   * KB 召回对派工员工完全失效）。taskQueue 现随 payload 下发。
   */
  knowledgeBaseIds?: string[];
}

/** Pi adapter configuration */
const employeeAdapterConfig = {
  id: 'pi',
  name: 'Pi Agent',
  displayName: 'Pi',
  description: 'Pi AI Agent via HTTP Gateway',
  version: '1.0.0',
  author: 'ClawDao',
  tags: ['ai', 'agent', 'pi'],
};

/** Active sessions map */
const activeSessions = new Map<string, AgentServerSession>();

// v1.0.25-pi Stage 4 — removed the write-only `sessionSubscribers` Map.
// employeeAdapter's actual event flow goes through `agentRouter` + the
// BroadcastChannel bus, NOT through the AgentAdapter.subscribe() hook.
// `piRuntimeManager.subscribe('pi', cb)` short-circuits to `() => {}`
// because pi is intentionally NOT in its adapters list. The only
// callers of employeeAdapter.subscribe were the adapter-contract test kit,
// which only checks that subscribe returns an unsubscribe function.

/**
 * v2.16 — per-instance tool-event subscriptions. The Pi adapter subscribes
 * to its own gateway session and forwards `tool_event` items to the bus
 * so the SessionPanel can render them as tool-call chips. Kept separate
 * from `sessionSubscribers` (which feeds the legacy `agentRuntime.subscribe`
 * logging path used by the task queue) to avoid double-routing.
 */
const _toolUnsubs = new Map<string, () => void>();

/**
 * ⭐ v1.0.35 / plan 134 —— **释放一次性的会话**（定时任务每次执行新建的那个）。
 *
 * ## 为什么需要
 *
 * plan 134 把定时任务改成「**每次执行一个会话**」⇒ 缓存键带 `runId`
 * ⇒ `activeSessions` 每跑一次就多一条 ⇒ 不释放的话：
 *   · 内存条目逐次增长；
 *   · 每条都还挂着 SSE 订阅（`unsubAgentEvents`）⇒ **订阅也泄漏**。
 * ⇒ 定时任务每天跑一次 ⇒ 一年 365 条僵尸条目 + 365 个死订阅。
 *
 * ## 语义
 *
 * - `dispose()` 只做「取消订阅 + 清 listeners」⇒ **不删会话文件**
 *   ⇒ 落盘的 JSONL 仍在 ⇒ 执行历史点「查看会话」仍能打开（这是**要**的）。
 * - 只释放**指定 key** ⇒ 不影响别人的会话。
 * - 释放不存在的 key ⇒ no-op（幂等）。
 *
 * @param instanceId 会话缓存键（= `employeeAdapter.execute` 的第一个参数）
 */
export function releaseEmployeeSession(instanceId: string): void {
  const session = activeSessions.get(instanceId);
  if (!session) return;
  try {
    session.dispose();
  } catch (err) {
    console.warn('[employeeAdapter] releaseEmployeeSession: dispose 失败（忽略）:', err);
  }
  activeSessions.delete(instanceId);
  const unsub = _toolUnsubs.get(instanceId);
  if (unsub) {
    try { unsub(); } catch { /* best effort */ }
    _toolUnsubs.delete(instanceId);
  }
}

/**
 * Cached gateway detection result.
 *
 * Set by `detect()` (checks HTTP health endpoint) and read by `getInstance()`.
 * This bridges the gap between the gateway service (managed via Tauri sidecar /
 * Service Monitor) and the Agent Hub / Redux agent runtime state.
 *
 * Without this cache, `getInstance()` would return `undefined` when no active
 * session exists — even though the gateway is healthy and ready to serve.
 * That would prevent the AgentHub sync effect from populating the Redux store,
 * blocking chat with the "Pi 未启动" error.
 */
let _gatewayDetected = false;

/** Pi adapter that uses HTTP Gateway */
export const employeeAdapter: AgentAdapter = {
  type: 'pi',
  config: employeeAdapterConfig,

  async detect(): Promise<boolean> {
    try {
      const { getGatewayStatus } = await import('../http/gatewayService');
      const status = await getGatewayStatus();
      _gatewayDetected = status.status === 'running';
      return _gatewayDetected;
    } catch {
      _gatewayDetected = false;
      return false;
    }
  },

  async install(): Promise<{ success: boolean; output: string }> {
    return { success: true, output: 'Agent服务 adapter (no install needed)' };
  },

  async start(_config: Record<string, unknown>): Promise<AgentInstance> {
    const instanceId = (_config.instanceId as string) || 'pi-default';

    // Ensure the gateway is actually running before reporting as "started".
    // This handles the case where "Start" is clicked in Agent Hub but the
    // gateway sidecar was never launched (or crashed). The error surfaces
    // through AgentHub's existing error handler.
    const { ensureGateway } = await import('../http/gatewayService');
    try {
      await ensureGateway();
      _gatewayDetected = true;
    } catch (err) {
      // Throw so AgentHub can display the error and not create a phantom
      // "running" entry in Redux that would let the user attempt a chat
      // and get a silent transport failure.
      throw new Error(`Gateway 启动失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    return {
      id: instanceId,
      agentType: 'pi',
      status: 'running' as AgentStatus,
      config: _config,
      startedAt: new Date().toISOString(),
    };
  },

  async stop(instanceId: string): Promise<void> {
    const session = activeSessions.get(instanceId);
    if (session) {
      await session.abort();
      session.dispose();
      activeSessions.delete(instanceId);
    }
  },

  async execute(instanceId: string, task: Task): Promise<TaskResult> {
    let session = activeSessions.get(instanceId);

    // ⭐ v1.0.33 / fix-37 —— 本轮的模型 pin（派工路解析出来的）。
    //   取在 `if (!session)` **之外** ⇒ 会话已缓存时也能按轮换模型
    //   （sidecar 每轮 re-pin，不需要重建会话）。
    const payload = (task.payload ?? {}) as {
      employeeId?: string;
      systemPrompt?: string;
      tools?: ToolDefinition[];
      employee?: PiEmployeeShape;
      modelProvider?: string;
      modelName?: string;
      modelApi?: string;
      modelBaseUrl?: string;
      /**
       * ⭐ v1.0.35 / plan 133 —— **本轮的执行参数**（能力 / 思考 / 浏览器 / 授权）。
       * 定时任务带着它跑 ⇒ 无人值守任务不再卡在「等一个没人能点的审批弹窗」。
       */
      runtimePrefs?: ChatRuntimePrefs;
      /**
       * ⭐ v1.0.35 / plan 133 —— **任务级会话 id**（定时任务一任务一会话）。
       * 见 {@link CreateSessionDeps.sessionId} 的理由（授权说了算 + 上下文隔离）。
       */
      sessionId?: string;
    };
    const modelProvider =
      typeof payload.modelProvider === 'string' && payload.modelProvider
        ? payload.modelProvider
        : undefined;
    const modelName =
      typeof payload.modelName === 'string' && payload.modelName
        ? payload.modelName
        : undefined;
    // ⭐ v1.0.36 —— 与上面 provider/name 逐字同构的窄化（不引入 any）。
    const modelApi =
      typeof payload.modelApi === 'string' && payload.modelApi
        ? payload.modelApi
        : undefined;
    const modelBaseUrl =
      typeof payload.modelBaseUrl === 'string' && payload.modelBaseUrl
        ? payload.modelBaseUrl
        : undefined;
    // ⭐ v1.0.35 / plan 133 —— 执行参数取在 `if (!session)` **之外**
    //   （与模型 pin 同一套理由：会话是按员工缓存的 ⇒ 参数必须**按轮**走，
    //    否则任务 A 的「始终授权」会漏给任务 B）。
    const runtimePrefs = payload.runtimePrefs;

    // Lazy-create session if not found (the Gateway sidecar creates sessions on first request)
    if (!session) {
      const employeeId = payload.employeeId || instanceId;

      // Self-evolution fix (v2.16): if the caller didn't pass a system prompt or tools
      // (e.g. scheduled task path, ad-hoc prompt), fall back to the registered skill
      // tool set + a minimal-but-honest system prompt that tells the LLM it has tools
      // and instructs it to use them. Previously the fallback was the bare
      // "You are employee X." with no tools — which is why the LLM couldn't even try
      // web_search or suggest_capability for things like "查询北京的天气".
      let systemPrompt = payload.systemPrompt;
      let tools = payload.tools;
      if (!systemPrompt || !tools || tools.length === 0) {
        const registeredTools = getAllSkillToolDefinitions();
        tools = tools && tools.length > 0 ? tools : registeredTools;
        // v1.0.25-pi Stage 4 (plan 2.O) — the fallback previously
        // hardcoded a Chinese-language prompt that mirrored (and drifted
        // from) `buildEmployeeSystemPrompt`. Now we delegate to that
        // single source of truth, passing a synthetic employee stub so
        // the rules + tool catalog stay consistent. Two prompts in two
        // places was the bug.
        systemPrompt = buildEmployeeSystemPrompt(
          {
            roleTitle: `ClawDao 数字员工 ${employeeId}`,
            roleGoal: '请使用你的工具尽可能完成任务。',
          },
          tools,
        );

        // v1.0.10 — MiniMax-MCP: also inject the MCP tool catalog so the
        // employee LLM can emit `<<tool:server.tool args={...}>>` tags
        // against MCP servers (the SessionPanel → bus → adapter path has
        // no caller-supplied systemPrompt, so we must add the catalog
        // here). Failures degrade gracefully — the base prompt stays.
        try {
          const { prompt: mcpPrompt, failed } = await buildToolCatalog({ onlyEnabled: true });
          if (failed.length > 0) {
            console.warn(`[agent-adapter:fallback] some MCP tool list failed for ${employeeId}:`, failed);
          }
          if (mcpPrompt) systemPrompt = `${systemPrompt}\n\n${mcpPrompt}`;
        } catch (e) {
          console.warn('[agent-adapter:fallback] MCP tool catalog build failed (non-fatal):', e);
        }
      }

      try {
        session = await createEmployeeSession({
          employeeId,
          systemPrompt,
          tools,
          // ⭐ v1.0.33 / fix-37 —— 首轮就把模型钉住（别让 sidecar 自己去猜）。
          modelProvider,
          modelName,
          // ⭐ v1.0.36 —— 协议/端点兜底随会话下发，之后每轮由 agent-server 带进 POST body。
          modelApi,
          modelBaseUrl,
          // ⭐ v1.0.35 / plan 133 —— 任务级会话 id（定时任务一任务一会话）。
          sessionId: payload.sessionId,
          // Resolve the project cwd via the single shared resolver
          // (session-bound project → active project → knowledge-base
          // workspace). Legacy `projectCwd` is no longer consulted.
          cwd: await (async () => {
            const { resolveSessionCwd } = await import('../project/resolveSessionCwd');
            return resolveSessionCwd();
          })(),
        });
        activeSessions.set(instanceId, session);

        // v2.16 — self-evolution: forward gateway `tool_event` events to the bus
        // so the SessionPanel can render tool-call chips inline. The previous
        // implementation only forwarded final `task_output` text — which is
        // why DSML / tool calls in the LLM's text stream showed up as garbage
        // in the chat.
        if (!_toolUnsubs.has(instanceId)) {
          const unsub = session.subscribe((event: AgentEvent) => {
            if (event.type !== 'tool_event') return;
            const data = (event.payload as { data?: any })?.data;
            if (!data?.toolName && !data?.name) return;
            // v1.0.25-pi Stage 4 — DSML branch removed (DSML is gone
            // from the server-side data path; only native SDK
            // tool_call / tool_result events arrive here).
            const name = String(data.toolName || data.name || 'unknown_tool');
            const params = data.input || data.parameters || data.args;
            // ⭐⭐ v1.0.34 / plan 110 —— **载荷不能 `String()`**（同 SessionPanel）：
            // 真机工具 result 是**对象** ⇒ `String(obj)` = `"[object Object]"`
            // ⇒ 计划回执解析不出来 ⇒ 胶囊永远是「计划 -」。
            const result = stringifyToolPayload(
              data.output !== undefined ? data.output : data.result,
            );
            const isError = data.isError === true;
            console.log('[agent:diag] emitToolCallEvent', { instanceId, name });
            // Plan 044 (W1/W2) — 员工/IM Pi 会话的 update_plan 结果镜像进
            // planSlice；其余工具调用计入「无 plan 连跑」护栏（结果落地后由
            // emitPlanUpdated 自动重置计数）。
            if (name === 'update_plan') {
              // ⭐⭐ plan 110 —— 规则本体在 `mirrorUpdatePlanFromToolEvent`
              // （**唯一实现**，SessionPanel 那条路径也走它）：两帧互补，
              // `tool_call` 带 args、`tool_result` 带 result。
              //
              // ⚠️ 写入用的 key 必须是**会话 key**（`clawdao:employee:<id>`），
              //   不是 `instanceId`（裸员工 id）⇒ 否则胶囊按 `activeSessionId`
              //   读时**读不到**（用户 2026-11-12 报的现象之一）。
              const planKey = buildEmployeeSessionKey(employeeId);
              if (!mirrorUpdatePlanFromToolEvent(planKey, data)) {
                console.warn('[employeeAdapter] update_plan payload not mirrored into planSlice', {
                  instanceId,
                  planKey,
                  hasResult: data.output !== undefined || data.result !== undefined,
                  hasArgs: params !== undefined,
                });
              }
            } else if (params !== undefined) {
              recordToolCall(instanceId);
            }
            // ADR-034 Stage 3a — emitToolCallEvent now dispatches directly
            // via Redux (was: module bus round-trip, which never reached
            // ceoChat because Rust has no `dao:bus:event` bridge).
            emitToolCallEvent({
              // v1.0.25-pi Stage 4 (plan 2.M) — `sessionId:'default'`
              // collided across every employee instance (tool-call chips
              // from different employees landed in the same session).
              // Use the actual instance id (which equals the employee
              // id for Pi) so ceoChat groups tool calls per session.
              sessionId: instanceId,
              timestamp: new Date().toISOString(),
              sourceModule: `pi-${instanceId}`,
              agentType: 'pi',
              toolCall: {
                name,
                parameters: params !== undefined
                  ? (typeof params === 'string' ? params : JSON.stringify(params))
                  : undefined,
                result,
                success: isError ? false : (result !== undefined ? true : undefined),
              },
            });
          });
          _toolUnsubs.set(instanceId, unsub);
        }
      } catch (err) {
        return {
          taskId: task.id,
          success: false,
          error: `Failed to create session: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const msgPayload = task.payload as { content?: string; message?: string; rootContext?: string };
    const text = msgPayload.content || msgPayload.message || '';
    if (!text) {
      return { taskId: task.id, success: false, error: 'Task payload is empty' };
    }

    // ── Memory v2 injection (Phase 2 M2.3) ────────────────────────────────
    // Pi sessions reuse the session-level systemPrompt for every turn; the
    // memory context is per-turn (depends on what the user just asked), so
    // we layer it on via systemPromptOverride. The override is additive in
    // agent-server (composed on top of the persistent prompt).
    let memoryFragment = '';
    try {
      const { getMemoryContext } = await import('../memory/contextInjection');
      // ⭐ 2026-11-30 审计修复 —— 传入员工绑定的知识库（此前恒 [] ⇒
      //   派工员工的 KB 召回路从未开启）。检索失败静默降级，不影响任务。
      const employeeKbIds = Array.isArray(payload.employee?.knowledgeBaseIds)
        ? payload.employee!.knowledgeBaseIds!.filter((s) => typeof s === 'string')
        : [];
      memoryFragment = await getMemoryContext(text, {
        agentId: instanceId,
        sessionId: instanceId, // Pi sessions are 1:1 with employee instance
        knowledgeBaseIds: employeeKbIds,
        source: 'pi',
      });
    } catch (e) {
      console.warn('[Agent] memory retrieval failed (non-fatal):', e);
    }

    try {
      // v1.0.10 round 6 — sessionPromptWithToolLoop deleted. Pi's native
      // multi-turn tool-calling loop drives `<<tool:...>>` and structured
      // tool_calls in the session. The renderer just calls session.prompt().
      // Plan 044 (W2) — per-turn steering：多步骤作业进行中注入共享 plan
      // 进度锚点；无 plan 且上一轮连跑 ≥3 次工具调用时注入一次幂等提醒。
      const planSteerNote = takeTurnSteering(instanceId, getPlanSnapshot(instanceId));
      const override = [planSteerNote, msgPayload.rootContext, memoryFragment]
        .filter(Boolean)
        .join('\n\n');
      const promptResult = await session.prompt(
        override ? `${override}\n\n${text}` : text,
        {
          // ⭐ v1.0.33 / fix-37 —— 按轮下发模型 pin：sidecar 每轮 re-pin，
          //   所以模型改了不必重建会话就能生效。
          ...(modelProvider && modelName ? { modelProvider, modelName } : {}),
          // ⭐ v1.0.35 / plan 133 —— 按轮下发**执行参数**（同理由）：
          //   会话按员工缓存 ⇒ 建会话时给的值会漏给下一轮 / 下一个任务。
          ...(runtimePrefs ? { runtimePrefs } : {}),
        },
      );
      const finalText = promptResult.reply;
      return { taskId: task.id, success: true, data: { text: typeof finalText === 'string' ? finalText : String(finalText ?? '') } };
    } catch (err) {
      return {
        taskId: task.id,
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },

  subscribe(_instanceId: string, _callback: EventCallback): Unsubscribe {
    // v1.0.25-pi Stage 4 — no-op. pi's event flow uses agentRouter +
    // the bus, and piRuntimeManager.subscribe never reaches here for
    // the pi adapter (pi is intentionally not in its adapters list).
    // The AgentAdapter interface requires a function so this satisfies
    // the contract test without keeping a write-only subscriber Map.
    return () => {};
  },

  getInstance(instanceId: string): AgentInstance | undefined {
    // Two paths to consider this instance "running":
    //   1. Active session exists — someone is actively chatting with Pi
    //   2. Gateway is detected via health check — the service is available
    //
    // Case 2 is critical for the AgentHub sync effect: without it,
    // `getInstance()` would return `undefined` for a healthy-but-idle
    // gateway, so Redux would never get a "pi" entry and the chat
    // SessionPanel would block messages with "Pi 未启动".
    const session = activeSessions.get(instanceId);
    if (!session && !_gatewayDetected) return undefined;
    return {
      id: instanceId,
      agentType: 'pi',
      status: 'running',
      config: {},
      startedAt: new Date().toISOString(),
    };
  },
};
