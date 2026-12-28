/**
 * src/extensions/approval-gate.ts — pre-execution approval gate
 *
 * Closes the 「授权」toggle's broken loop. Previously `alwaysApprove` was
 * POSTed to the sidecar but never consumed (pi-runtime declared it
 * "informational"); the only effect was a POST-execution dialog in the
 * renderer that could not block anything, because tool execution lives
 * inside the sidecar's Pi SDK session.
 *
 * Pi (≥0.80) extensions can intercept `tool_call` events BEFORE execution
 * and return `{ block: true, reason }` — no SDK upgrade required. This
 * extension gates the mutating built-ins (bash / write / edit):
 *
 *   1. `alwaysApprove === true`            → allow (user opted in via 🔓)
 *   2. no interactive SSE subscriber        → allow + log (cron / headless
 *      sessions keep the pre-gate behavior; blocking them would deadlock
 *      background work with nobody able to approve)
 *   3. otherwise                            → publish `approval_required`
 *      on the session bus topic and await the renderer's decision via
 *      `POST /api/approval/:id`; timeout fails CLOSED (block).
 *
 * Set `CLAWDAO_APPROVAL_GATE=0` to disable the gate entirely (rollback
 * path; the renderer then falls back to its legacy post-hoc dialog).
 *
 * ## ⭐⭐⭐ v1.0.33 — 为什么是 **per-session 工厂**
 *
 * Pi 的 `ToolCallEvent`（`@earendil-works/pi-coding-agent` 的
 * `ToolCallEventBase`）**只有** `toolCallId` / `parentToolCallId` ——
 * **不带任何 session 标识**。
 *
 * ⇒ 扩展实例必须**自己知道**它属于哪个 session ⇒
 *   `extensionFactories` 里的工厂函数**每个 session 各调一次**
 *   （`ExtensionFactory = (pi: ExtensionAPI) => void`）⇒
 *   **在工厂里闭包捕获 sessionKey** 即可拿到。
 *
 * 之前这里是「模块级单槽」（`approval-state.ts` 里一个全局变量）⇒
 *   并发回合（per-session CEO + CEO 真并行编排）会互相覆盖 ⇒
 *   一个会话开了授权，另一个会话的 gate 读到 false（反之亦然）。
 * 用户实测症状：授权是亮的，CEO 却还在被审批门拦。
 *
 * ⇒ 现在：状态按 sessionKey 索引（`approval-state.ts`），
 *   gate 用**自己的** sessionKey 去查 ⇒ 并发互不串台。
 */
import type { ExtensionAPI, ExtensionFactory, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent';
import { randomUUID } from 'node:crypto';
import { busPublish, busGetSubscriberCount } from '../ws-bus';
import { createPendingApproval, getApprovalContext } from '../approval-state';
import { appendCrashSignal } from '../crash-signals';
// ⭐ v1.0.39 / plan 172 W2-1 —— MCP 工具的只读/可写标注（闸门判定的数据源）。
import { getMcpToolAccess, isMcpToolName } from './mcp-tool-access';
// ⭐ plan 197 §19 B 线 —— computer-use 写工具**一律**过闸门，且高危动作不可自动放行。
import {
  computerUseNeedsHand,
  isComputerUseWriteTool,
} from '../../shared/computer-use-contract';

/**
 * Mutating built-in tools that require approval when the gate is on.
 *
 * ⚠️ v1.0.33 / fix-09：必须包含 `powershell` ——
 *   Windows 上没装 Git 时，我们把 shell 换成了 Pi 自带的 `powershell` 工具
 *   （见 shell-tool.ts）。它和 bash 一样能执行任意命令，
 *   **不进这个集合 = 用户的「授权」开关对它失效 = 安全回归**。
 *   ⇒ 任何新增的执行类工具，都必须先进这个集合。
 */
export const GATED_TOOLS = new Set(['bash', 'powershell', 'write', 'edit']);

/**
 * ⭐ v1.0.39 / plan 172 W2-1 —— **闸门判定的唯一实现点**。
 *
 * 判据（M5 + M7，167 D1/D2 = A/A）：
 *
 * | 工具 | 判定 |
 * |---|---|
 * | `bash` / `powershell` / `write` / `edit` | **拦**（既有行为） |
 * | `mcp__*` 且声明了 `annotations.readOnlyHint=true` | **放行**（只读） |
 * | `mcp__*` 且**没声明**（或声明 false） | **拦**（按可写 ⇒ fail-closed） |
 * | 其它 | 放行 |
 *
 * ⚠️ **判定只写这一处** —— 渲染侧**不许**再判一次「这个 MCP 工具能不能写」
 *   （它只显示 sidecar 下发的结论 ⇒ 两端不会漂）。
 */
export interface GateDecision {
  /** 是否需要审批。 */
  gated: boolean;
  /** 判定依据（人话 ⇒ 进审批弹窗）。 */
  basis: string;
  /** MCP 工具的额外信息（不是 MCP 工具 ⇒ undefined）。 */
  mcp?: {
    serverId: string;
    toolName: string;
    readOnly: boolean;
    basis: string;
  };
  /**
   * ⭐ plan 197 §19 B5 —— computer-use 写工具的额外信息。
   *
   * `needsHand = true` ⇒ **即使开了「始终授权」🔓 也必须人工点**
   *   （付款 / 删除 / 运行 / 发送 / 同意 / 无名点击 —— opensky `cost.js needsHand()`）。
   */
  computerUse?: {
    needsHand: boolean;
  };
}

/**
 * 这个工具要不要审批（**唯一判定点**）。
 *
 * ⭐ MCP 工具**没登记标注**时（例：server 还没握手成功 / 工具名对不上）
 *   ⇒ 按**可写**处理 ⇒ 拦下来（fail-closed，167 D2=A）。
 *
 * ⭐ plan 197 B5：computer-use 写工具（`computer_use_act` /
 *   `computer_use_local_command`）**一律**拦；入参解析不出来也按高危处理。
 */
export function resolveGateDecision(toolName: string, input?: unknown): GateDecision {
  if (isComputerUseWriteTool(toolName)) {
    const needsHand = computerUseNeedsHand(input);
    return {
      gated: true,
      basis: needsHand
        ? '桌面操作：包含付款 / 删除 / 运行 / 发送 / 同意类动作，或无法判定的点击 —— 必须人工确认'
        : '桌面操作（会改动用户屏幕）',
      computerUse: { needsHand },
    };
  }
  if (GATED_TOOLS.has(toolName)) {
    return { gated: true, basis: `内置的会改动系统的工具（${toolName}）` };
  }
  if (isMcpToolName(toolName)) {
    const access = getMcpToolAccess(toolName);
    if (!access) {
      return {
        gated: true,
        basis: 'MCP 工具没有登记只读标注 ⇒ 按可写处理（fail-closed）',
        mcp: {
          serverId: toolName.split('__')[1] ?? '',
          toolName: toolName.split('__').slice(2).join('__') || toolName,
          readOnly: false,
          basis: 'MCP 工具没有登记只读标注 ⇒ 按可写处理（fail-closed）',
        },
      };
    }
    return {
      gated: !access.readOnly,
      basis: access.basis,
      mcp: {
        serverId: access.serverId,
        toolName: access.toolName,
        readOnly: access.readOnly,
        basis: access.basis,
      },
    };
  }
  return { gated: false, basis: '不在闸门范围' };
}

/**
 * How long the gate waits for the renderer before failing closed.
 *
 * ⭐ v1.0.33 / fix-26：120s → **60s**。
 *
 * 2026-10-24 用户实测：用户离开工位后，**每一次** bash/write/edit 都要
 * 等满 120 秒才被拒 ⇒ 8 次连拒 = **16 分钟墙钟**；而每次被拒之后模型都会
 * **再调一次同一个工具** ⇒ 每一次重试 = 120 秒 + **一次全量上下文的 LLM
 * 调用**（实测上下文 ~100k token）⇒ 光这一段就烧掉约 **80 万 token**，
 * 而且**用户在气泡里只看到一句「审批超时」，不知道任务卡在等他授权**。
 *
 * ⇒ 60s 仍然够一个人看到弹窗并点一下；而「用户根本不在」的情形由下面的
 *   **熔断**兜底（不再无限重试）。
 */
/**
 * 审批等待上限（毫秒）。
 *
 * ⭐ **运行时读取**（不是模块加载时）⇒ 单测可以在用例里改 env。
 */
function approvalTimeoutMs(): number {
  const raw = Number.parseInt(process.env.CLAWDAO_APPROVAL_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 60_000;
}

/**
 * ⭐ v1.0.33 / fix-26 —— 连续授权超时的**熔断**阈值。
 *
 * 连续这么多次等不到授权 ⇒ 判定「无人值守」⇒ 不再让模型无脑重试，
 * 而是**明确告诉模型收尾**（给出阶段性结论）⇒ 回合优雅结束。
 */
const APPROVAL_TIMEOUT_FUSE = 3;

/**
 * 每个会话的「连续授权超时」计数。
 *
 * ⭐ 成功批准 / 用户明确拒绝 ⇒ 计数清零（用户还在，只是拒绝了这一次）。
 */
const _consecutiveTimeouts = new Map<string, number>();

/** 供上层查询：这个会话是不是因为「连续授权超时」被熔断的。 */
export function getApprovalTimeoutStreak(sessionKey: string): number {
  return _consecutiveTimeouts.get(sessionKey) ?? 0;
}

/**
 * ⭐ fix-26：新回合开始 ⇒ 清零连续超时计数。
 *
 * 「用户发了一条新消息」= 用户回来了 ⇒ 给他一次新的机会
 * ⇒ 否则他回来后第一次审批若又超时，会直接撞上熔断线。
 */
export function resetApprovalTimeoutStreak(sessionKey: string): void {
  _consecutiveTimeouts.delete(sessionKey);
}

/**
 * ⭐ v1.0.33 — **per-session 工厂**（见文件头「为什么是 per-session 工厂」）。
 *
 * 用法（pi-runtime.ts）：
 * ```ts
 * extensionFactories: [
 *   // ...
 *   createApprovalGateExtension(sessionKey),
 * ]
 * ```
 *
 * `sessionKey` 必须是**这个 Pi session 自己的** key（= `entry.key`）。
 */
export function createApprovalGateExtension(sessionKey: string): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    registerGate(pi, () => getApprovalContext(sessionKey), sessionKey);
  };
}

/**
 * 兼容入口：**不带 session 绑定**的注册（旧的全局单槽语义）。
 *
 * ⚠️ 只在「当前只有一个交互回合」时等价于 per-session 版本；
 *   新代码一律用 {@link createApprovalGateExtension}。
 */
export default function approvalGateExtension(pi: ExtensionAPI): void {
  registerGate(pi, () => getApprovalContext(), undefined);
}

/**
 * 注册 gate 的 `tool_call` 处理器。
 *
 * @param resolveCtx 取本扩展所属会话的审批 context。
 * @param boundKey 本扩展绑定的 sessionKey（决定超时计数与 publish 的 topic）；
 *   `undefined` ⇒ 回落到 context 里的 key（旧行为）。
 */
function registerGate(
  pi: ExtensionAPI,
  resolveCtx: () => { sessionKey: string; alwaysApprove: boolean } | null,
  boundKey: string | undefined,
): void {
  pi.on('tool_call', async (event: ToolCallEvent): Promise<ToolCallEventResult | void> => {
    if (process.env.CLAWDAO_APPROVAL_GATE === '0') return;
    // ⭐ v1.0.39 / plan 172 W2-1 —— **判定走唯一实现点**（含可写 MCP 工具）。
    // ⭐ plan 197 B5 —— computer-use 的判定要看**入参**（有没有高危动作）。
    const gate = resolveGateDecision(event.toolName, event.input);
    if (!gate.gated) return;

    const ctx = resolveCtx();
    // No active interactive prompt turn (e.g. session restored, internal
    // tooling) — nothing to gate against; preserve prior behavior.
    //
    // ⭐ plan 197 B5 —— **computer-use 是例外**：没有交互回合 = 没有人能确认
    //   ⇒ 直接拦下（绝不因为「没人看着」就替用户点鼠标）。
    if (!ctx) {
      if (gate.computerUse) {
        return {
          block: true,
          reason:
            '桌面操作需要有人在桌面端确认，而当前回合没有可交互的会话。' +
            '请等用户在会话里发起请求后再操作桌面。',
        };
      }
      return;
    }
    // ⭐ plan 197 B5 —— 「始终授权」🔓 只能放行**非高危**的桌面动作。
    if (ctx.alwaysApprove && !gate.computerUse?.needsHand) return;

    // ⭐ v1.0.33 — 本次 gate 真正服务的会话：
    //   绑定优先 ⇒ 没有绑定才用 context 的 key。
    //   （per-session 工厂下二者必然相同；保留 fallback 兼容旧入口。）
    const sessionKey = boundKey ?? ctx.sessionKey;

    if (busGetSubscriberCount(sessionKey) === 0) {
      // Headless session (cron / scheduled task): no renderer attached to
      // answer an approval prompt. Allowing preserves the pre-gate
      // behavior; blocking here would deadlock background work.
      //
      // ⭐ plan 197 B5 —— computer-use 再次例外：**无人值守时不允许动桌面**。
      if (gate.computerUse) {
        return {
          block: true,
          reason:
            '当前没有桌面端在监听这个会话（无人值守）—— 桌面操作不会在没人看着的时候执行。',
        };
      }
      console.log(
        `[approval-gate] ${event.toolName} on ${sessionKey}: no interactive subscriber — allowing (headless)`,
      );
      return;
    }

    const approvalId = randomUUID();
    busPublish(sessionKey, {
      type: 'approval_required',
      timestamp: new Date().toISOString(),
      payload: {
        approvalId,
        sessionKey,
        toolName: event.toolName,
        input: event.input,
        // ⭐ v1.0.39 / plan 172 W2-1 —— MCP 工具的**审批信息**
        //   （server / 工具名 / 只读徽标 / 判定依据 / 参数摘要）。
        //   ⚠️ 渲染侧**只显示**这些字段，不自己再判一次（§10 单一机制）。
        mcp: gate.mcp
          ? {
              serverId: gate.mcp.serverId,
              toolName: gate.mcp.toolName,
              readOnly: gate.mcp.readOnly,
              basis: gate.mcp.basis,
              argsSummary: summarizeApprovalArgs(event.input),
            }
          : undefined,
        // ⭐ plan 197 B5 —— computer-use 的审批信息（渲染侧**只显示**，不自己再判）。
        computerUse: gate.computerUse
          ? {
              needsHand: gate.computerUse.needsHand,
              basis: gate.basis,
              argsSummary: summarizeApprovalArgs(event.input),
            }
          : undefined,
        // ⭐⭐ v1.0.34 / plan 085 W3 —— **自毁时长由等待方下发**。
        //
        // ⚠️ 以前 FE 自己拍了个 135s（比当时的 sidecar 120s 稍长），而 fix-26
        //   把这里改成 60s 之后 FE 没跟着改 ⇒ 60s~135s 是一个「点了也没用」
        //   的僵尸弹窗（084 §3 #2 的真实窗口 = 75 秒）。
        // ⇒ 现在把**真正要等的时长**随事件发下去，两端同一个数，谁也不猜。
        timeoutMs: approvalTimeoutMs(),
      },
    });
    console.log(
      `[approval-gate] ${event.toolName} on ${sessionKey}: waiting for approval ${approvalId}`,
    );

    const decision = await createPendingApproval(
      approvalId,
      sessionKey,
      event.toolName,
      approvalTimeoutMs(),
    );
    if (decision.approved) {
      _consecutiveTimeouts.delete(sessionKey);
      return;
    }

    // ── 未获批准 ────────────────────────────────────────────────────
    //
    // ⭐ fix-26：区分「用户明确拒绝」与「用户没响应（超时）」——
    //   前者说明用户在场 ⇒ 计数清零（他可能只是不想让你改这个文件）；
    //   后者说明**用户不在** ⇒ 计数累加 ⇒ 达到熔断线就让模型收尾。
    const timedOut = /超时|无响应|timeout/i.test(decision.reason ?? '');
    if (!timedOut) {
      _consecutiveTimeouts.delete(sessionKey);
      return { block: true, reason: decision.reason ?? '用户拒绝了本次操作' };
    }

    const streak = (_consecutiveTimeouts.get(sessionKey) ?? 0) + 1;
    _consecutiveTimeouts.set(sessionKey, streak);
    console.warn(
      `[approval-gate] ${sessionKey}: approval timeout #${streak} ` +
        `(${event.toolName}, ${approvalTimeoutMs()}ms) — ${decision.reason}`,
    );

    if (streak >= APPROVAL_TIMEOUT_FUSE) {
      // ⭐⭐ v1.0.34 / plan 083 W6-1 —— **E6 落盘**（连续审批超时熔断）。
      //
      // ⚠️ 以前这条熔断**只打一行日志** ⇒ 事后没人知道「用户不在」这件事
      //   发生过 ⇒ 排障时完全靠猜。
      // ⇒ 现在写进**同一条审计 JSONL**（`audit_record` 的同一个存储）
      //   ⇒ AuditLogTab 已经能看 ⇒ **零新增存储**。
      //
      // ⚠️ `kind` 用 `server_error`（谁崩了），`payload.signal` 细分（E6）
      //   —— plan 083 §2 W4 的 kind 收敛口径；字段形状由 `crash-signals.ts`
      //   统一（**唯一**写入口）。
      appendCrashSignal({
        signal: 'E6',
        status: 'timeout',
        payload: {
          streak,
          tool_name: event.toolName,
          timeout_ms: approvalTimeoutMs(),
          session_key: sessionKey,
        },
      });
      // 熔断：明确要求收尾，别再重试了。
      //
      // ⭐ v1.0.33：措辞从「开启「始终授权」🔓」改成「确认「始终授权」🔓 已开启」
      //   —— 原措辞在**用户已经开了开关**的情况下是误导（用户实测：
      //   按钮是亮的，CEO 却说「请开启始终授权」）。
      return {
        block: true,
        reason:
          `⛔ 连续 ${streak} 次等待用户授权都没有响应（每次等 ${Math.round(approvalTimeoutMs() / 1000)} 秒），` +
          `判定为**当前无人值守**。请**立刻停止调用工具**，直接给出阶段性结论：` +
          `已完成什么、还差什么、以及需要用户做什么才能继续（` +
          `例如确认「始终授权」🔓**已开启**、或先手动批准当前操作）。`,
      };
    }

    return {
      block: true,
      reason:
        `${decision.reason ?? '授权超时'}（第 ${streak} 次）。` +
        `若用户当前不在，请**换一个不需要执行权限的推进方式**（例如先输出结论与建议）；` +
        `连续 ${APPROVAL_TIMEOUT_FUSE} 次无响应后会自动要求收尾。`,
    };
  });
}

/**
 * 把工具入参压成一行摘要（进审批弹窗）。
 *
 * ⚠️ 参数可能很长（甚至含大段内容）⇒ 只留前 200 字。
 */
export function summarizeApprovalArgs(input: unknown): string {
  if (input === undefined || input === null) return '';
  let text: string;
  try {
    text = typeof input === 'string' ? input : JSON.stringify(input);
  } catch {
    text = String(input);
  }
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
