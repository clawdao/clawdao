/**
 * `services/adapters/agent-server-issue.ts` —— **issue 回合（老板页）的接线**
 * （v1.0.35 / plan 126 W4）。
 *
 * ## 为什么要单独一个文件
 *
 * `agent-server.ts` 本来就贴着 **800 行硬阻断**（coding-standards §1）⇒
 * 本次新增**不许**再往里塞（仓库里早有这条规矩：「本包的新增代码不再往里加」）。
 * ⇒ issue 回合的**类型 + 请求体字段**抽到这里，主文件只留一行调用。
 *
 * ## ⚠️ G6 红线（本模块存在的全部意义）
 *
 * 渲染进程**只带编号**，**绝不带租约令牌**：
 *
 * - `issueToolContext`（含明文 `leaseToken`）由 **sidecar 收到请求后自己**查租约
 *   登记表注入 ⇒ 令牌**永远不经过渲染进程**（守卫 S2 / ADR-045）；
 * - 这里只带「开关 + 公开编号」⇒ sidecar 查得到租约才放行 `issue_*` 工具，
 *   查不到 ⇒ 这次回合就是**普通会话**（守卫 S3：普通会话永不见 issue 工具）。
 *
 * @module services/adapters/agent-server-issue
 */

/** issue 回合的**入参**（老板页 → agent-server 适配层）。 */
export interface IssueTurnOptions {
  /**
   * ⭐ issue 回合开关 —— **只能显式、一次回合地带上**。
   * sidecar 自己查租约登记表，命中才放行 `issue_*` 工具；查不到 ⇒ 普通会话。
   */
  issueMode?: boolean;
  /** issue 公开编号（如 `CL-1234`）—— **只有编号**。 */
  issuePublicNo?: string;
}

/**
 * 请求体里的 issue 回合字段。
 *
 * ⚠️ **只带开关 + 编号**：`issueToolContext`（明文租约令牌）绝不由渲染进程出发
 * —— 它由 sidecar 查租约表后**自己**注入（守卫 S2）。
 *
 * @param options 本回合的 issue 选项
 * @return 可直接展开进请求体的字段（空 ⇒ 空对象）
 */
export function issueTurnFields(options: IssueTurnOptions): Record<string, unknown> {
  return {
    ...(options.issueMode ? { issueMode: true } : {}),
    ...(options.issuePublicNo ? { publicNo: options.issuePublicNo } : {}),
  };
}
