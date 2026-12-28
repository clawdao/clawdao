/**
 * install-approval-request —— 「安装应用」审批请求的类型。
 *
 * v1.0.33 / fix-46
 *
 * ## 为什么不在 shared-types 里加
 *
 * `ApprovalRequest`（`@clawdao/shared-types`）是**跨包共享**的安全类型，
 * 而「安装」是**本产品特有**的动作 ⇒ 把它塞进共享包会让 Rust / 侧写
 * 也要跟着认识一个它们用不上的变体。
 *
 * ⇒ 定义在**web 包内**，但**复用同一套审批机制**
 *   （`approvalService` / `approvalSlice` / `ApprovalDialog`）
 *   ⇒ §10 单一机制仍然成立（**一个弹窗、一次决策、一条审计**）。
 *
 * ## 与其它审批类型的差别
 *
 * · `command` —— 执行一条命令；
 * · `file_write` —— 写一个文件；
 * · `app_install` —— **从远端拉一份代码到本地并让它变成可执行资产**
 *   （技能会被 SDK 自动加载 ⇒ 可执行）⇒ 风险等级等同 `file_write`+`command`。
 *
 * @module services/security/install-approval-request
 */
import type { ApprovalRequest, ApprovalSeverity } from '@clawdao/shared-types';

export interface InstallApprovalRequest {
  type: 'app_install';
  /** 源码地址（https）。 */
  url: string;
  /** 目标目录（绝对路径）。 */
  targetDir: string;
  severity: ApprovalSeverity;
  /** 给用户看的一句话理由（弹窗里显示）。 */
  justification: string;
}

/**
 * ⭐ v1.0.39 / plan 172 W2-1 —— **MCP 工具**的审批请求。
 *
 * 为什么单独一种类型（而不是塞进 `ApprovalRequest`）：
 *   · `ApprovalRequest` 是**跨包共享**的安全类型（Rust / 侧写也要认识）；
 *     「外部 MCP 工具要不要批」是**本产品特有**的 ⇒ 跟「安装应用」同理，
 *     定义在 web 包内、复用同一套审批机制（§10 单一机制仍然成立）。
 *
 * ⚠️ **判定不在前端做**：只读 / 可写由 sidecar 判完（`extensions/approval-gate.ts`）
 *   一并下发（`readOnly` + `basis`）⇒ 前端只负责**如实显示**（两端不会漂）。
 */
export interface McpToolApprovalRequest {
  type: 'mcp_tool';
  /** MCP server id（清单里的那条）。 */
  serverId: string;
  /** server 侧的工具名。 */
  toolName: string;
  /** 参数摘要（前 200 字，给用户看这次到底要干什么）。 */
  argsSummary: string;
  /** 只读徽标：true ⇒ 只读；false ⇒ 可写（所以才要审批）。 */
  readOnly: boolean;
  /** 判定依据（为什么被拦下来）。 */
  basis: string;
  severity: ApprovalSeverity;
  justification: string;
}

/** web 侧所有可进审批弹窗的请求。 */
export type AnyApprovalRequest = ApprovalRequest | InstallApprovalRequest | McpToolApprovalRequest;

/** 是不是「安装」类请求（判别式，避免各处再写一遍字段判断）。 */
export function isInstallApproval(
  req: AnyApprovalRequest,
): req is InstallApprovalRequest {
  return req.type === 'app_install';
}

/** 是不是「MCP 工具」类请求。 */
export function isMcpToolApproval(
  req: AnyApprovalRequest,
): req is McpToolApprovalRequest {
  return req.type === 'mcp_tool';
}

/** 审计日志 / 缓存键用的「主体」描述。 */
export function approvalSubject(req: AnyApprovalRequest): string {
  switch (req.type) {
    case 'command':
      return req.command;
    case 'file_write':
    case 'file_read':
      return req.path;
    case 'network':
      return `${req.method} ${req.url}`;
    case 'app_install':
      return `安装 ${req.url} → ${req.targetDir}`;
    case 'mcp_tool':
      return `MCP ${req.serverId} · ${req.toolName}`;
  }
}
