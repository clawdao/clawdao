/**
 * v1.0.26 — 安全管控（Security Control）共享类型（plan 32 §4.1 / Stage A A-1）。
 *
 * 5 层纵深防御：SecurityMode（全局模式）→ CommandPolicy（命令策略）→
 * FileWritePolicy（文件写入保护）→ Approval（审批流程）→ SecretGuard
 * （密钥掩码）+ AuditLog（审计）。
 */

// ── Layer 1 全局模式 ────────────────────────────────────────────────

/** 三档安全模式（plan 32 §4.2） */
export type SecurityMode = 'trusted' | 'review' | 'restricted';

// ── Layer 2/3 策略规则 ─────────────────────────────────────────────

export type RuleDecision = 'allow' | 'prompt' | 'forbidden';

export type RuleTarget = 'command' | 'file_write' | 'file_read' | 'network';

export interface SecurityRule {
  id: string;
  target: RuleTarget;
  /** glob 或前缀模式（`*` 通配 / `?` 单字符） */
  pattern: string;
  decision: RuleDecision;
  /** 人可读的解释（命中时展示给用户） */
  justification: string;
  enabled: boolean;
  /** 仅 network 规则：按 HTTP method 匹配（与 pattern 二选一） */
  method?: string;
}

/** 策略评估结果（plan 32 §5.1 PolicyVerdict） */
export interface PolicyVerdict {
  decision: RuleDecision;
  matchedRules: SecurityRule[];
  justification: string;
  /** 被评估的对象（命令 / 路径 / URL） */
  subject: string;
}

// ── Layer 3 文件写入保护 ───────────────────────────────────────────

export interface FilePolicyConfig {
  /** 允许写入的路径（glob） */
  allowedPaths: string[];
  /** 禁止写入的路径（glob，优先级最高） */
  forbiddenPaths: string[];
  /** 需要审批的路径（glob） */
  needsApproval: string[];
}

/** 文件写入检查结果（plan 32 §7.2） */
export interface FileWriteCheck {
  allowed: boolean;
  needsApproval: boolean;
  reason?: string;
}

// ── Layer 4 审批流程 ───────────────────────────────────────────────

export type ApprovalSeverity = 'safe' | 'sensitive' | 'dangerous';

export type ApprovalRequest =
  | CommandApproval
  | FileWriteApproval
  | FileReadApproval
  | NetworkApproval;

export interface CommandApproval {
  type: 'command';
  command: string;
  severity: ApprovalSeverity;
  justification: string;
  matchedRules: SecurityRule[];
}

export interface FileWriteApproval {
  type: 'file_write';
  path: string;
  /** 写入内容摘要（前 200 字符） */
  content?: string;
  severity: ApprovalSeverity;
  justification: string;
}

export interface FileReadApproval {
  type: 'file_read';
  path: string;
  severity: ApprovalSeverity;
  justification: string;
}

export interface NetworkApproval {
  type: 'network';
  url: string;
  method: string;
  severity: ApprovalSeverity;
  justification: string;
}

export type ApprovalDecision = 'approved' | 'approved_session' | 'denied';

export interface ApprovalResult {
  approved: boolean;
  /** 命中 session 级缓存 */
  cached?: boolean;
  /** 本次决策被缓存（approved_session） */
  sessionCached?: boolean;
  reason?: string;
}

// ── Layer 6 审计日志 ───────────────────────────────────────────────

export type AuditEventType =
  | 'command'
  | 'file_write'
  | 'file_read'
  | 'network'
  | 'approval'
  | 'mode_change'
  | 'secret_masked';

export interface AuditEvent {
  id: string;
  type: AuditEventType;
  /** 操作主体（命令 / 路径 / URL / 模式名） */
  subject: string;
  decision: RuleDecision | ApprovalDecision | 'masked' | 'changed';
  /** 审批类事件：用户是否批准 */
  approved?: boolean;
  justification?: string;
  timestamp: number;
}

// ── 全局配置 ───────────────────────────────────────────────────────

export interface SecurityConfig {
  /** 全局安全模式 */
  mode: SecurityMode;
  /** 用户自定义规则（叠加在默认策略之上） */
  customRules: SecurityRule[];
  /** 密钥掩码开关（三档模式都默认开） */
  secretMaskEnabled: boolean;
}
