/**
 * v1.0.26 — 安全拦截器（plan 32 §5.2 / Stage D D-1）。
 *
 * 把策略引擎 + 审批服务串成「拦截 → 评估 → 审批（或拒绝）→ 执行」链路，
 * 供 agent-server / CEO 调度 / 编辑器 / 写文件等拦截点调用。
 *
 * 实现要点（与 plan 差异）：
 *   * execute 函数注入（生产环境接 tauri shell；测试注入 mock）
 *   * mode 实时从 store 读取（用户在设置面板切换即时生效）
 *   * ApprovalService.requestApproval 复用 Stage C 的实现，审批走 Redux
 *     弹窗，不再二次开发
 *   * 不阻塞主流程：prompt 拒绝时不抛错，返回 allowed=false + reason
 *
 * @module services/security/safety-interceptor
 */
import { store } from '../../store';
import type {
  ApprovalSeverity,
  SecurityMode,
  SecurityRule,
} from '@clawdao/shared-types';
import { CommandPolicy } from './command-policy';
import { FileWritePolicy } from './file-policy';
import { DEFAULT_FILE_POLICY, DEFAULT_POLICIES } from './default-policies';
import { approvalService } from './approval-service';
import { auditLog } from './audit-log';

export interface InterceptResult {
  allowed: boolean;
  decision: 'allow' | 'prompt' | 'forbidden';
  reason?: string;
  stdout?: string;
  stderr?: string;
}

export interface BashExecutor {
  (command: string): Promise<{ stdout: string; stderr: string }>;
}

export class SafetyInterceptor {
  constructor(
    private readonly execute: BashExecutor = () =>
      Promise.resolve({ stdout: '', stderr: '[safety-interceptor] no executor configured' }),
  ) {}

  private getMode(): SecurityMode {
    const state = store.getState() as { security?: { mode?: SecurityMode } };
    return state.security?.mode ?? 'review';
  }

  private getHomeDir(): string | undefined {
    if (typeof process !== 'undefined' && process.env) return process.env['HOME'];
    return undefined;
  }

  /**
   * v1.0.27-pi follow-up — third arg carries the renderer's per-session
   * 「始终授权」flag. When true, commands that would otherwise pop the
   * approval dialog are auto-allowed (audit still records the allow).
   * `forbidden` (dangerous) commands stay blocked regardless.
   */
  async checkBash(
    command: string,
    sessionId?: string,
    options?: { alwaysApprove?: boolean },
  ): Promise<InterceptResult> {
    const mode = this.getMode();
    const policy = new CommandPolicy(DEFAULT_POLICIES[mode]);
    const verdict = policy.evaluate(command);

    if (verdict.decision === 'forbidden') {
      auditLog.record({
        type: 'command',
        subject: command,
        decision: 'forbidden',
        approved: false,
        justification: verdict.justification,
        // v1.0.27 — sessionId 让 SessionBottomSheet 按本 session 过滤审计
        ...(sessionId ? { sessionId } : {}),
      } as any);
      return { allowed: false, decision: 'forbidden', reason: verdict.justification };
    }
    if (verdict.decision === 'prompt' && options?.alwaysApprove !== true) {
      const approval = await approvalService.requestApproval({
        type: 'command',
        command,
        severity: severityFromRules(verdict.matchedRules),
        justification: verdict.justification,
        matchedRules: verdict.matchedRules,
      });
      if (!approval.approved) {
        auditLog.record({
          type: 'command',
          subject: command,
          decision: 'denied',
          approved: false,
          justification: verdict.justification,
          ...(sessionId ? { sessionId } : {}),
        } as any);
        return { allowed: false, decision: 'prompt', reason: approval.reason ?? 'denied' };
      }
    }
    const exec = await this.execute(command);
    auditLog.record({
      type: 'command',
      subject: command,
      decision: 'allow',
      approved: true,
      justification: verdict.justification,
      ...(sessionId ? { sessionId } : {}),
    } as any);
    return {
      allowed: true,
      decision: verdict.decision,
      stdout: exec.stdout,
      stderr: exec.stderr,
    };
  }

  async checkFileWrite(filePath: string, content?: string): Promise<InterceptResult> {
    const mode = this.getMode();
    // 与 tool-approval-handler 同源：沙箱根（会话 cwd）运行时注入 —— 只要在
    // 当前应用目录里就放行；`~` 也要真实 home 才能展开（渲染进程没有
    // process.env.HOME，静态策略里的 `~/...` 全是死规则）。
    const { withSandboxRoot } = await import('./file-policy');
    const { resolveHomeDir } = await import('./tool-approval-handler');
    const { resolveSessionCwd } = await import('../project/resolveSessionCwd');
    const sandboxRoot = await resolveSessionCwd({}).catch(() => undefined);
    const policy = new FileWritePolicy(
      withSandboxRoot(DEFAULT_FILE_POLICY[mode], sandboxRoot),
      await resolveHomeDir(),
    );
    const check = policy.check(filePath);
    if (!check.allowed) {
      auditLog.record({
        type: 'file_write',
        subject: filePath,
        decision: 'forbidden',
        approved: false,
        justification: check.reason,
      });
      return { allowed: false, decision: 'forbidden', reason: check.reason };
    }
    if (check.needsApproval) {
      const approval = await approvalService.requestApproval({
        type: 'file_write',
        path: filePath,
        content: content?.slice(0, 200),
        severity: 'sensitive',
        justification: check.reason ?? '需要审批',
      });
      if (!approval.approved) {
        auditLog.record({
          type: 'file_write',
          subject: filePath,
          decision: 'denied',
          approved: false,
          justification: check.reason,
        });
        return { allowed: false, decision: 'prompt', reason: approval.reason ?? 'denied' };
      }
    }
    auditLog.record({
      type: 'file_write',
      subject: filePath,
      decision: 'allow',
      approved: true,
    });
    return { allowed: true, decision: 'allow' };
  }

  async rawExecute(command: string): Promise<{ stdout: string; stderr: string }> {
    return this.execute(command);
  }
}

function severityFromRules(rules: SecurityRule[]): ApprovalSeverity {
  if (rules.some((r) => r.decision === 'forbidden')) return 'dangerous';
  if (rules.length > 0) return 'sensitive';
  return 'safe';
}

export const safetyInterceptor = new SafetyInterceptor();
