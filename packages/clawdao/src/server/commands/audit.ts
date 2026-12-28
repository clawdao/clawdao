/**
 * `audit_list` / `audit_record_csp_violation` / `audit_record` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约
 *
 * 审计日志是**按天分文件**的 JSONL：`<config home>/audit/YYYY-MM-DD.jsonl`，
 * 每行一个事件。`audit_list` 把最近 N 天的文件读出来 ⇒ 解析 ⇒ **按 ts 倒序**
 * ⇒ 截断到 limit；`audit_record*` 往当天文件**追加**一行。
 *
 * ⭐⭐ **v1.0.33（plan 061 W1 / plan 051 A-5）**：写路径与读路径都搬到了
 *   [`../audit-store`](../audit-store.ts) —— 那是审计日志的**唯一存储实现**
 *   （含**轮转 / 单文件上限 / 保留期**）。本文件只做「命令层」：
 *   参数解析 + 事件构造。
 *
 * ## ⭐ 三处语义要保持
 *
 * 1. ⭐ **按文件名的日期过滤**：文件头 `YYYY-MM-DD` 解析不出来 ⇒ **跳过整个文件**；
 *    比 cutoff 早 ⇒ 跳过。
 * 2. ⭐ **坏行跳过、整体不失败**。
 * 3. ⭐ **按 `ts` 字符串倒序**（不是按时间解析后排序）。
 *
 * ⭐ `AuditEvent` **没有** `rename_all` ⇒ 字段是 `ts` / `actor` / `kind` /
 *   `target` / `status` / `payload`（都是单词 ⇒ 形状与驼峰相同）。
 * ⭐ `AuditKind` / `AuditStatus` 带 `rename_all = "snake_case"`
 *   ⇒ 枚举值是 `csp_violation` / `blocked`（**不是**驼峰）。
 */

import {
  auditAppend,
  auditRead,
  rfc3339UtcNow,
  type AuditEvent,
} from '../audit-store';
import { auditDir as auditStoreDir } from '../audit-store';

export type { AuditEvent } from '../audit-store';

/**
 * ⭐ 审计目录 —— 命令层的薄门面（**实现仍只有一处**：存储层）。
 *
 * 为什么要保留这个导出：`auditDir` 是命令层**历史上就有**的 helper
 * （既有测试与「允许不注册」白名单都指着它）⇒ 搬走实现时顺手保留导出形状，
 * 避免「把实现搬走 ⇒ 改了别人的 import」这种**与本次无关的破坏**。
 *
 * ⚠️ 注意这里**必须写成 `export function`**：注册表完整性守卫
 *   （`command-registry-integrity.test.ts`）是靠正则扫 `export function` /
 *   `export const` 来发现导出的 ⇒ 写成 `export { x } from '...'` 会被漏掉
 *   ⇒ 白名单里那条就会变成「僵尸条目」⇒ 守卫变红。
 */
export function auditDir(): string {
  return auditStoreDir();
}

/**
 * ⭐ Rust `AuditRecorder::recent` 的逐字镜像。
 *
 * @param days  看最近多少天（默认 30）
 * @param limit 最多返回多少条（默认 500）
 */
export function auditRecent(days = 30, limit = 500): AuditEvent[] {
  return auditRead(days, limit);
}

/** `audit_list` —— 列出最近的审计事件。 */
export function auditList(args: Record<string, unknown>): AuditEvent[] {
  const days = args.days === undefined || args.days === null ? 30 : Number(args.days);
  const limit = args.limit === undefined || args.limit === null ? 500 : Number(args.limit);
  return auditRecent(days, limit);
}

/* ------------------------------------------------------------ 写路径 */

/**
 * `audit_record_csp_violation` —— 记一条 **CSP 违规**事件。
 *
 * ⭐ Rust 权威实现：`apps/desktop/src-tauri/src/audit/mod.rs:337`
 *   （`AuditEvent::new("webview", AuditKind::CspViolation, directive,
 *   AuditStatus::Blocked, {...})`）。
 *
 * ## ⭐ 三处语义要照搬
 *
 * 1. ⭐ **失败不抛、只记日志**（Rust：`let _ = recorder.record(event);`，
 *    写失败只在 stderr 打一行）⇒ `auditAppend` 内部吞掉错误，
 *    绝不因为「记审计」把调用方（浏览器的 CSP 监听器）搞挂。
 * 2. ⭐ **枚举值是 snake_case**（`AuditKind` / `AuditStatus` 都带
 *    `#[serde(rename_all = "snake_case")]`）⇒ `csp_violation` / `blocked`。
 * 3. ⭐ **payload 里的键是 snake_case**（`blocked_uri` / `source_file`）——
 *    payload 是手工拼的 blob，**不受**任何 rename 规则影响。
 *
 * ## 参数键
 *
 * ⭐ Tauri v2 的命令参数在 JS 侧是 **camelCase**（Rust 的 `blocked_uri`
 *   ⇒ JS 侧传 `blockedUri`；已在 `tauri-macros` 的 `ArgumentCase::Camel`
 *   默认值处确认）⇒ 这里 camelCase 为主、snake_case 兜底。
 */
export function auditRecordCspViolation(args: Record<string, unknown>): null {
  const directive = typeof args.directive === 'string' ? args.directive : '';
  const blockedUri = firstString(args, 'blockedUri', 'blocked_uri');
  const sourceFile = firstString(args, 'sourceFile', 'source_file');
  const line = numberOrNull(args.line);
  const column = numberOrNull(args.column);

  const event: AuditEvent = {
    ts: rfc3339UtcNow(),
    actor: 'webview',
    kind: 'csp_violation',
    target: directive,
    status: 'blocked',
    payload: {
      directive,
      blocked_uri: blockedUri,
      source_file: sourceFile,
      line,
      column,
    },
  };

  auditAppend(event);
  return null;
}

/**
 * `audit_record` —— **通用**审计事件写入（v1.0.33 plan 061 W1 新增）。
 *
 * ## 为什么要有它
 *
 * 改造前 sidecar 只有 `audit_record_csp_violation` 一条写命令（Rust 的通用
 * `audit_record` 随 `audit/` 模块一起在 plan 076 W4/W6 退役了）
 * ⇒ **行为事件（PageView / SessionStart / AppSwitch …）没有地方可写**。
 *
 * ⭐ 这条命令是 061 W1「行为埋点」的**唯一出口** ⇒ 前端不直接写文件，
 * 一律走它 ⇒ 单一机制。
 *
 * ## 参数（camelCase 优先，snake_case 兜底 —— 与 Tauri v2 的规则一致）
 *
 * | 参数 | 必填 | 说明 |
 * |---|---|---|
 * | `kind` | ✅ | 事件种类（snake_case，见 plan 061 §3.2） |
 * | `target` | — | 事件对象（页面名 / 应用 id …），默认空串 |
 * | `status` | — | 事件状态，默认 `ok` |
 * | `actor` | — | 事件来源，默认 `webview` |
 * | `payload` | — | 任意 JSON，默认 `null` |
 *
 * ## 语义
 *
 * - **写失败不抛**（与 csp 那条同款）⇒ 埋点不该搞挂业务。
 * - `kind` 为空 ⇒ **直接忽略**（不写脏数据）⇒ 返回 `null`。
 */
export function auditRecord(args: Record<string, unknown>): null {
  const kind = typeof args.kind === 'string' ? args.kind.trim() : '';
  if (!kind) {
    // ⭐ 没有 kind 的事件没法归类 ⇒ 不写（而不是写一条 kind="" 的脏数据）。
    console.warn('[audit] audit_record without kind ⇒ ignored');
    return null;
  }
  const target = typeof args.target === 'string' ? args.target : '';
  const status = typeof args.status === 'string' && args.status ? args.status : 'ok';
  const actor = typeof args.actor === 'string' && args.actor ? args.actor : 'webview';
  const payload = args.payload === undefined ? null : args.payload;

  const event: AuditEvent = {
    ts: rfc3339UtcNow(),
    actor,
    kind,
    target,
    status,
    payload,
  };

  auditAppend(event);
  return null;
}

/** 取第一个**有值**的字符串键（camelCase 优先，snake_case 兜底）。 */
function firstString(args: Record<string, unknown>, camel: string, snake: string): string {
  const a = args[camel];
  if (typeof a === 'string') return a;
  const b = args[snake];
  if (typeof b === 'string') return b;
  return '';
}

/** 取数字键（缺省 / 非法 ⇒ `null`）。 */
function numberOrNull(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
