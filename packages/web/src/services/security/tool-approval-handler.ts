/**
 * tool-approval-handler.ts — 执行前审批门（sidecar approval-gate）的渲染层决策端
 *
 * 闭环：sidecar `extensions/approval-gate.ts` 在 bash/write/edit 执行前
 * 通过 session bus 推 `approval_required` 事件并挂起工具调用；本模块
 * 在渲染层做出决定并 POST 回 `/api/approval/:id`：
 *
 *   bash        → CommandPolicy 分类（与 safety-interceptor 同一策略源，
 *                 §10 单一机制）：
 *                   allow     → 静默批准
 *                   forbidden → 静默拒绝（策略级危险命令，弹窗也不该放行）
 *                   prompt    → alwaysApprove 时静默批准，否则弹 ApprovalDialog
 *   write/edit  → FileWritePolicy 检查：
 *                   禁止        → 静默拒绝
 *                   需要审批    → alwaysApprove 时静默批准，否则弹 ApprovalDialog
 *                   安全        → 静默批准
 *
 * 每个决定都写 auditLog（与 safety-interceptor 的事后审计同一格式）。
 * 网络失败时不重试——sidecar 端 60s 超时 fail-closed，安全侧正确。
 * ⭐ v1.0.34 / plan 082 W4：口径以 `approval-gate.ts:80-81` 为准（60s，
 *   可用 `CLAWDAO_APPROVAL_TIMEOUT_MS` 覆盖）；旧注释写的超时值是**错的**。
 *
 * @module services/security/tool-approval-handler
 */
import { store } from '../../store';
import type { ApprovalSeverity, SecurityMode, SecurityRule } from '@clawdao/shared-types';
import { CommandPolicy } from './command-policy';
import { FileWritePolicy, withSandboxRoot } from './file-policy';
import { DEFAULT_FILE_POLICY, DEFAULT_POLICIES } from './default-policies';
import { approvalService } from './approval-service';
import { auditLog } from './audit-log';
import { postSidecarJson } from '../http/sidecarPost';

// ponytail: dedupe `approval_required` re-deliveries (SSE ?since= replay /
// 60s-timeout-first / double-component-mount). sidecar is now idempotent,
// but skipping the network round-trip is still cheaper. Cleared on app
// reload; ids are process-local UUIDs anyway.
//
// ⭐ v1.0.34 / plan 084 #13 —— 这个集合以前**只增不减**（长会话里单调增长）。
//   现在**封顶**：超量时淘汰最老的那个（Set 保持插入序 ⇒ 第一个即最老）。
//   ⇒ 去重语义不变（近期的 id 仍命中），内存却有界。
const postedApprovalIds = new Set<string>();

/** 去重集合的容量上限（超量淘汰最老的一个）。 */
export const POSTED_APPROVAL_IDS_CAP = 500;

/** 记住一个已回填的 approvalId（超量时淘汰最老的）。 */
export function rememberPostedApprovalId(approvalId: string): void {
  postedApprovalIds.add(approvalId);
  while (postedApprovalIds.size > POSTED_APPROVAL_IDS_CAP) {
    const oldest = postedApprovalIds.values().next().value;
    if (oldest === undefined) break;
    postedApprovalIds.delete(oldest);
  }
}

/** 当前去重集合的大小（守卫 / 诊断用）。 */
export function postedApprovalIdCount(): number {
  return postedApprovalIds.size;
}

export interface ApprovalRequiredPayload {
  approvalId: string;
  sessionKey: string;
  toolName: string;
  input: Record<string, unknown>;
  /**
   * ⭐ v1.0.34 / plan 085 W3 —— sidecar **真正会等多久**（毫秒）。
   * 弹窗自毁时长直接用它 ⇒ 两端同源（旧实现 FE 写死 135s、sidecar 60s）。
   */
  timeoutMs?: number;
  /**
   * ⭐ v1.0.39 / plan 172 W2-1 —— **MCP 工具**的审批信息。
   *
   * ⚠️ **只读/可写的判定在 sidecar 侧**（`extensions/approval-gate.ts`）
   *   ⇒ 前端**只显示**它下发的结论，不自己再判一次（§10 单一机制）。
   */
  mcp?: {
    serverId: string;
    toolName: string;
    readOnly: boolean;
    basis: string;
    argsSummary: string;
  };
}

export interface ApprovalGateOptions {
  /** 会话级「始终授权」开关（🔓 按钮）。 */
  alwaysApprove?: boolean;
}

/**
 * 渲染进程里 `process.env.HOME` 是 undefined（vite 只 define 了
 * `__APP_WEB_MODE__`），静态策略里所有 `~/...` 模式因此永远不匹配。
 * 用 Tauri 的 homeDir() 拿真实 home，失败则退回 undefined（行为同旧版）。
 * 结果缓存一次 —— 这是每次审批都调的热路径。
 */
let _homeDirPromise: Promise<string | undefined> | null = null;
export function resolveHomeDir(): Promise<string | undefined> {
  if (!_homeDirPromise) {
    _homeDirPromise = (async () => {
      try {
        const { homeDir } = await import('@tauri-apps/api/path');
        return await homeDir();
      } catch {
        return typeof process !== 'undefined' && process.env ? process.env['HOME'] : undefined;
      }
    })();
  }
  return _homeDirPromise;
}

function getMode(): SecurityMode {
  const state = store.getState() as { security?: { mode?: SecurityMode } };
  return state.security?.mode ?? 'review';
}

function severityFromRules(rules: SecurityRule[]): ApprovalSeverity {
  if (rules.some((r) => r.decision === 'forbidden')) return 'dangerous';
  if (rules.length > 0) return 'sensitive';
  return 'safe';
}

async function postDecision(
  approvalId: string,
  approved: boolean,
  reason?: string,
): Promise<void> {
  if (postedApprovalIds.has(approvalId)) return;
  rememberPostedApprovalId(approvalId);
  // v1.0.33 — 走 IPC 通道。sidecar 此刻**正阻塞在这条请求上**：送不到
  // 就是 60s 后 fail-closed（用户看到「审批超时」，工具被拦）。
  // 直连 fetch 会被 SSE 长连接占满连接池后无限排队，所以这条不能走直连。
  const res = await postSidecarJson(
    `/api/approval/${encodeURIComponent(approvalId)}`,
    { approved, ...(reason ? { reason } : {}) },
  );
  if (!res.ok && res.status !== 404) {
    console.warn('[tool-approval] decision POST failed:', res);
  }
}

/** bash：返回分类结果，不弹窗不执行（classify-only，供审批门复用）。 */
export function classifyBashCommand(command: string) {
  const mode = getMode();
  const policy = new CommandPolicy(DEFAULT_POLICIES[mode]);
  return policy.evaluate(command);
}

async function decideBash(
  payload: ApprovalRequiredPayload,
  options: ApprovalGateOptions,
): Promise<{ approved: boolean; reason?: string }> {
  const command = String(payload.input?.command ?? '');
  const verdict = classifyBashCommand(command);
  const sessionId = payload.sessionKey;

  if (verdict.decision === 'forbidden') {
    auditLog.record({
      type: 'command',
      subject: command,
      decision: 'forbidden',
      approved: false,
      justification: verdict.justification,
      sessionId,
    } as any);
    return { approved: false, reason: `危险命令被策略禁止：${verdict.justification}` };
  }
  if (verdict.decision === 'prompt' && options.alwaysApprove !== true) {
    const approval = await approvalService.requestApproval(
      {
        type: 'command',
        command,
        severity: severityFromRules(verdict.matchedRules),
        justification: verdict.justification,
        matchedRules: verdict.matchedRules,
      },
      // ⭐ v1.0.34 / plan 085 W3 —— 自毁时长用 sidecar 下发的那个。
      { timeoutMs: payload.timeoutMs },
    );
    auditLog.record({
      type: 'command',
      subject: command,
      decision: approval.approved ? 'allow' : 'denied',
      approved: approval.approved,
      justification: verdict.justification,
      sessionId,
    } as any);
    return approval.approved
      ? { approved: true }
      : { approved: false, reason: approval.reason ?? '用户拒绝' };
  }
  // allow 或 alwaysApprove 下的 prompt —— 静默放行
  auditLog.record({
    type: 'command',
    subject: command,
    decision: 'allow',
    approved: true,
    justification: verdict.justification,
    sessionId,
  } as any);
  return { approved: true };
}

async function decideFileWrite(
  payload: ApprovalRequiredPayload,
  options: ApprovalGateOptions,
): Promise<{ approved: boolean; reason?: string }> {
  const filePath = String(payload.input?.path ?? '');
  const mode = getMode();
  const homeDir = await resolveHomeDir();
  // 沙箱语义（用户要求）：只要在当前应用目录里就放行。沙箱根 = 该会话的
  // cwd（会话绑定的应用目录；未绑定则回落当前应用 / 默认工作区）。
  const { resolveSessionCwd } = await import('../project/resolveSessionCwd');
  const sandboxSessionId = payload.sessionKey?.replace(/^clawdao:(ceo|employee):/, '');
  const sandboxRoot = await resolveSessionCwd({ sessionId: sandboxSessionId }).catch(() => undefined);
  const policy = new FileWritePolicy(
    withSandboxRoot(DEFAULT_FILE_POLICY[mode], sandboxRoot),
    homeDir,
  );
  const check = policy.check(filePath);
  const sessionId = payload.sessionKey;

  if (!check.allowed) {
    auditLog.record({
      type: 'file_write',
      subject: filePath,
      decision: 'forbidden',
      approved: false,
      justification: check.reason,
      sessionId,
    } as any);
    return { approved: false, reason: `写入被策略禁止：${check.reason}` };
  }
  if (check.needsApproval && options.alwaysApprove !== true) {
    const content = typeof payload.input?.content === 'string' ? payload.input.content : undefined;
    const approval = await approvalService.requestApproval(
      {
        type: 'file_write',
        path: filePath,
        content: content?.slice(0, 200),
        severity: 'sensitive',
        justification: check.reason ?? '需要审批',
      },
      // ⭐ v1.0.34 / plan 085 W3 —— 自毁时长用 sidecar 下发的那个。
      { timeoutMs: payload.timeoutMs },
    );
    auditLog.record({
      type: 'file_write',
      subject: filePath,
      decision: approval.approved ? 'allow' : 'denied',
      approved: approval.approved,
      justification: check.reason,
      sessionId,
    } as any);
    return approval.approved
      ? { approved: true }
      : { approved: false, reason: approval.reason ?? '用户拒绝' };
  }
  auditLog.record({
    type: 'file_write',
    subject: filePath,
    decision: 'allow',
    approved: true,
    sessionId,
  } as any);
  return { approved: true };
}

/**
 * ⭐ v1.0.39 / plan 172 W2-1 —— **MCP 工具**的审批决策。
 *
 * · 可写（`readOnly === false`）⇒ 弹审批（外部 MCP 能改外部系统）；
 * · 只读 ⇒ sidecar 根本不会发这个事件（它自己放行了）⇒ 这里只是兼容处理；
 * · `alwaysApprove`（用户开了「始终授权」🔓）⇒ 静默放行。
 */
async function decideMcpTool(
  payload: ApprovalRequiredPayload,
  options: ApprovalGateOptions,
): Promise<{ approved: boolean; reason?: string }> {
  const mcp = payload.mcp;
  if (!mcp) {
    // 理论上到不了这里（sidecar 一定带 mcp 字段）⇒ 保守起见按「可写」拦下来。
    return { approved: false, reason: 'MCP 审批载荷不完整（缺 server / 工具信息）' };
  }
  const sessionId = payload.sessionKey;

  if (options.alwaysApprove !== true) {
    const approval = await approvalService.requestApproval(
      {
        type: 'mcp_tool',
        serverId: mcp.serverId,
        toolName: mcp.toolName,
        argsSummary: mcp.argsSummary,
        readOnly: mcp.readOnly,
        basis: mcp.basis,
        severity: mcp.readOnly ? 'sensitive' : 'dangerous',
        justification: mcp.basis,
      },
      // ⭐ v1.0.34 / plan 085 W3 —— 自毁时长用 sidecar 下发的那个。
      { timeoutMs: payload.timeoutMs },
    );
    auditLog.record({
      type: 'approval',
      subject: `MCP ${mcp.serverId} · ${mcp.toolName}`,
      decision: approval.approved ? 'allow' : 'denied',
      approved: approval.approved,
      justification: mcp.basis,
      sessionId,
    } as any);
    return approval.approved
      ? { approved: true }
      : { approved: false, reason: approval.reason ?? '用户拒绝' };
  }

  auditLog.record({
    type: 'approval',
    subject: `MCP ${mcp.serverId} · ${mcp.toolName}`,
    decision: 'allow',
    approved: true,
    justification: mcp.basis,
    sessionId,
  } as any);
  return { approved: true };
}

/**
 * 处理 sidecar 推来的 `approval_required` 事件：分类 → （必要时）弹窗 →
 * POST 决定回 sidecar。调用方用 `void` fire-and-forget；sidecar 端
 * Promise 挂起等待，60s 无响应则 fail-closed。
 */
export async function handleApprovalRequired(
  payload: ApprovalRequiredPayload,
  options: ApprovalGateOptions = {},
): Promise<void> {
  try {
    const decision =
      // ⚠️ v1.0.33 / fix-09：`powershell` 必须走**命令**审批链路。
      //   Windows 上没有 Git 时 shell 换成了 Pi 的 powershell 工具（shell-tool.ts），
      //   它的入参同样是 `{ command }`。若落到 decideFileWrite，
      //   弹窗会去显示「文件路径」而不是命令 —— 审批界面就废了。
      // ⭐ v1.0.39 / plan 172 W2-1 —— **MCP 工具**走自己的分支
      //   （载荷里带 `mcp` ⇒ sidecar 判定它是可写 MCP 工具）。
      payload.mcp
        ? await decideMcpTool(payload, options)
        : payload.toolName === 'bash' || payload.toolName === 'powershell'
          ? await decideBash(payload, options)
          : await decideFileWrite(payload, options);
    await postDecision(payload.approvalId, decision.approved, decision.reason);
  } catch (err) {
    // 决定链路出错时不盲目放行——sidecar 超时后会 fail-closed，这里只留日志。
    console.warn('[tool-approval] decision pipeline failed:', err);
  }
}
