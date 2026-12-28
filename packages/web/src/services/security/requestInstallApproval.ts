/**
 * requestInstallApproval —— 发起一次「允许安装？」的审批。
 *
 * v1.0.33 / fix-46
 *
 * ⭐⭐ 为什么单独一个文件（而不是放进 `install-approval-request.ts`）：
 *   那个文件被 `approval-service.ts` **import**（取 `approvalSubject`）
 *   ⇒ 这里再 import `approvalService` 会**成环**。
 *
 * @module services/security/requestInstallApproval
 */
import { approvalService } from './approval-service';

export interface InstallApprovalInput {
  /** 源码地址（https）。 */
  url: string;
  /** 目标目录（绝对路径，已归一化）。 */
  targetDir: string;
  /** 给用户看的一句话理由。 */
  justification?: string;
  /**
   * ⭐ v1.0.34 / plan 085 W3 —— sidecar 愿意等多久（毫秒）。
   * 缺省由 `approvalService` 的兜底值决定（不再写死 135s）。
   */
  timeoutMs?: number;
}

export interface InstallApprovalOutcome {
  approved: boolean;
  /** 未批准时的原因（拒绝 / 超时 / 策略）。 */
  reason?: string;
}

/**
 * 弹一次「允许安装」确认，等用户决定。
 *
 * ⭐ 走的是**既有**审批机制（`approvalService` ⇒ `ApprovalDialog`）
 *   ⇒ 一个弹窗、一次决策、一条审计记录 —— 与 `bash`/`write` 同一套。
 */
export async function requestInstallApproval(
  input: InstallApprovalInput,
): Promise<InstallApprovalOutcome> {
  const result = await approvalService.requestApproval(
    {
      type: 'app_install',
      url: input.url,
      targetDir: input.targetDir,
      // ⭐ 敏感级（不是危险级）：装进受管目录是**正常用法**；
      //   真正危险的是「装到受管目录之外」—— 那条由**路径策略**直接拒绝，
      //   不进弹窗（弹窗里点「允许」也不该放行越界写入）。
      severity: 'sensitive',
      justification:
        input.justification ??
        '安装远端代码到本机。装成技能后它会被自动加载，并允许其中的脚本被执行。',
    },
    // ⭐ v1.0.34 / plan 085 W3 —— 自毁时长由 sidecar 下发（不再自己猜）。
    { timeoutMs: input.timeoutMs },
  );
  return { approved: result.approved, reason: result.reason };
}
