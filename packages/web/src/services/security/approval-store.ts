/**
 * v1.0.26 — 审批 session 缓存（plan 32 §6.1 / Stage C C-1）。
 *
 * ApprovalStore 只记 session 级 approved（`approved_session`）决策，
 * 单次（`approved`）不进缓存，避免重复审批同一命令。
 *
 * §10 单一机制：模块级单例 + 显式 `clearSession()`（plan 12.1 紧急中止用）。
 *
 * @module services/security/approval-store
 */
import {
  approvalSubject,
  type AnyApprovalRequest,
} from './install-approval-request';

class ApprovalStore {
  private cache = new Map<string, boolean>();

  private makeKey(req: AnyApprovalRequest): string {
    // ⭐ v1.0.33 / fix-46 —— 安装类请求的缓存键**必须带上目标目录**：
    //   否则「同一 URL 装到另一个目录」会被这次批准顺带放行
    //   ⇒ 等于让一次点头变成无限授权。
    const subject =
      req.type === 'app_install'
        ? `${req.url}::${req.targetDir}`
        : approvalSubject(req);
    return `${req.type}:${req.severity}:${subject}`;
  }

  isApprovedForSession(req: AnyApprovalRequest): boolean {
    return this.cache.get(this.makeKey(req)) === true;
  }

  approveForSession(req: AnyApprovalRequest): void {
    this.cache.set(this.makeKey(req), true);
  }

  clearSession(): void {
    this.cache.clear();
  }

  _snapshotForTest(): Record<string, boolean> {
    return Object.fromEntries(this.cache.entries());
  }
}

export const approvalStore = new ApprovalStore();
