/**
 * `attempt_state_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 5 条命令：
 * `attempt_state_create` · `attempt_state_review` · `attempt_state_apply` ·
 * `attempt_state_list_pending` · `attempt_state_list_history`
 *
 * ## 契约逐字对齐 Rust `employee/attempt_state.rs` + `commands/attempt_state.rs`
 *
 * ⭐⭐ **两套命名规则并存**（这是本族最容易踩的坑）：
 *
 * | 位置 | 规则 | 例子 |
 * |---|---|---|
 * | **命令参数名** | camelCase（Tauri v2 的规则） | `promotionId` / `reviewerId` / `attemptId` |
 * | **struct 字段** | 按 struct 自己的 serde 属性 | `AttemptRecord` / `PromotionRecord` / `CreateAttemptInput` **都没有** `rename_all` ⇒ **snake_case** |
 *
 * ⇒ `attempt_state_create` 收的是 `{ input: { session_id, employee_id, kind, payload, promotion_tier } }`
 *   —— **输入 struct 内部是 snake_case**，而**外层参数名 `input` 是 camelCase**。
 *   （前端 `services/employee/attemptEngine.ts` 的类型就是权威，已逐字对上。）
 *
 * ⭐ `ReviewDecision` 是 `rename_all = "snake_case"` ⇒ `'approve' | 'reject'`。
 * ⭐ `AttemptKind` 是 `rename_all = "lowercase"` ⇒
 *   `prompt_update` / `memory_promote` / `tool_add` / `persona_adjust`。
 * ⭐ `PromotionTier` ⇒ `micro` / `minor` / `major`。
 *
 * ## 状态机（逐字照搬 Rust）
 *
 * ```
 * create  → attempt(status='pending') + promotion(pending|approved) + 2 个事件
 * review  → 仅当 promotion 处于 pending；已终态 ⇒ 报错
 * apply   → 仅当最新 promotion 是 approved；把 attempt 置 succeeded + 记 'applied' 事件
 * ```
 *
 * ⭐ tier → approval_mode 是**固定 1:1**（照搬 Rust `tier_to_approval_mode`）：
 *   `micro → auto` / `minor → user_confirm` / `major → admin_only`。
 *   `micro` 时 `auto_approved = true`（创建即批准，调用方可直接 apply）。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';

/* ------------------------------------------------------------------ 类型 */

/** Rust `AttemptKind`（lowercase）。 */
export type AttemptKind = 'prompt_update' | 'memory_promote' | 'tool_add' | 'persona_adjust';

/** Rust `PromotionTier`。 */
export type PromotionTier = 'micro' | 'minor' | 'major';

/** Rust `ApprovalMode`（snake_case）。 */
export type ApprovalMode = 'auto' | 'user_confirm' | 'admin_only';

/** Rust `ReviewDecision`（snake_case）。 */
export type ReviewDecision = 'approve' | 'reject';

/** Rust `AttemptRecord`（snake_case）。 */
export interface AttemptRecord {
  id: string;
  session_id: string;
  employee_id: string;
  kind: string;
  payload_json: string;
  status: string;
  promotion_tier: string;
  required_approval_mode: string;
  created_at: number;
  finished_at: number | null;
  rolled_back_at: number | null;
}

/** Rust `PromotionRecord`（snake_case）。 */
export interface PromotionRecord {
  id: string;
  attempt_id: string;
  promotion_state: string;
  reviewer_id: string | null;
  reviewed_at: number | null;
  review_note: string;
}

/** Rust `CreateAttemptInput`（snake_case）。 */
export interface CreateAttemptInput {
  session_id: string;
  employee_id: string;
  kind: AttemptKind;
  payload: unknown;
  promotion_tier: PromotionTier;
}

/** Rust `CreateAttemptResult`（snake_case）。 */
export interface CreateAttemptResult {
  attempt: AttemptRecord;
  promotion: PromotionRecord;
  auto_approved: boolean;
}

/** Rust `PendingPromotionView`（snake_case）。 */
export interface PendingPromotionView {
  promotion_id: string;
  attempt_id: string;
  employee_id: string;
  session_id: string;
  kind: string;
  promotion_tier: string;
  required_approval_mode: string;
  created_at: number;
  payload_json: string;
}

/* ------------------------------------------------------------ 枚举工具 */

/** tier → approval_mode（照搬 Rust `tier_to_approval_mode`，固定 1:1）。 */
export function tierToApprovalMode(tier: PromotionTier): ApprovalMode {
  switch (tier) {
    case 'micro':
      return 'auto';
    case 'minor':
      return 'user_confirm';
    case 'major':
      return 'admin_only';
    default:
      // ⭐ Rust 的 `from_str` 失败时兜底 `user_confirm`（安全默认）
      return 'user_confirm';
  }
}

/* ------------------------------------------------------------ 命令实现 */

/**
 * `attempt_state_create` —— 建一条 attempt + 它的 promotion（单事务）。
 *
 * ⭐ `micro` tier ⇒ 自动批准（`auto_approved=true`）。
 */
export function attemptStateCreate(args: Record<string, unknown>): CreateAttemptResult {
  const input = (args.input ?? {}) as CreateAttemptInput;
  const sessionId = String(input.session_id ?? '');
  const employeeId = String(input.employee_id ?? '');
  if (sessionId.length === 0) {
    throw new Error('session_id 不能为空');
  }
  if (employeeId.length === 0) {
    throw new Error('employee_id 不能为空');
  }
  const kind = String(input.kind ?? '');
  const tier = (input.promotion_tier ?? 'minor') as PromotionTier;
  const approvalMode = tierToApprovalMode(tier);
  const autoApproved = approvalMode === 'auto';

  const now = Math.floor(Date.now() / 1000);
  const attemptId = randomUUID();
  const promotionId = randomUUID();
  const payloadJson = JSON.stringify(input.payload ?? {});
  const promotionState = autoApproved ? 'approved' : 'pending';
  const reviewerId = autoApproved ? 'system:auto' : null;
  const reviewedAt = autoApproved ? now : null;
  const reviewNote = autoApproved ? 'auto-approved (micro tier)' : '';

  const db = getMainDb();
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO attempt_states
         (id, session_id, employee_id, kind, payload_json, status,
          promotion_tier, required_approval_mode, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ).run(
      attemptId,
      sessionId,
      employeeId,
      kind,
      payloadJson,
      tier,
      approvalMode,
      now,
    );

    db.prepare(
      `INSERT INTO promotion_records
         (id, attempt_id, promotion_state, reviewer_id, reviewed_at, review_note)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(promotionId, attemptId, promotionState, reviewerId, reviewedAt, reviewNote);

    // 事件 1：created（seq 固定从 1 开始）
    db.prepare(
      `INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
       VALUES (?, 1, 'created', ?, ?)`,
    ).run(attemptId, JSON.stringify({ kind, tier }), now);

    // 事件 2：checkpoint
    db.prepare(
      `INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
       VALUES (?, 2, 'checkpoint', ?, ?)`,
    ).run(attemptId, JSON.stringify({ approval_mode: approvalMode }), now);

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }

  return {
    attempt: {
      id: attemptId,
      session_id: sessionId,
      employee_id: employeeId,
      kind,
      payload_json: payloadJson,
      status: 'pending',
      promotion_tier: tier,
      required_approval_mode: approvalMode,
      created_at: now,
      finished_at: null,
      rolled_back_at: null,
    },
    promotion: {
      id: promotionId,
      attempt_id: attemptId,
      promotion_state: promotionState,
      reviewer_id: reviewerId,
      reviewed_at: reviewedAt,
      review_note: reviewNote,
    },
    auto_approved: autoApproved,
  };
}

/**
 * `attempt_state_review` —— 审批一条 promotion。
 *
 * ⭐ 只在 promotion 处于 `pending` 时成功；已是终态 ⇒ 报错
 *   （照搬 Rust：`promotion already in terminal state: <state>`）。
 */
export function attemptStateReview(args: Record<string, unknown>): PromotionRecord {
  const promotionId = String(args.promotionId ?? '');
  const reviewerId = String(args.reviewerId ?? '');
  const decision = String(args.decision ?? '') as ReviewDecision;
  const note = args.note === undefined || args.note === null ? null : String(args.note);

  if (decision !== 'approve' && decision !== 'reject') {
    throw new Error(`未知审批决定：${decision}`);
  }
  const newState = decision === 'approve' ? 'approved' : 'rejected';
  const now = Math.floor(Date.now() / 1000);

  const db = getMainDb();
  db.exec('BEGIN');
  try {
    const existing = db
      .prepare('SELECT promotion_state FROM promotion_records WHERE id = ?')
      .get(promotionId) as unknown as { promotion_state: string } | undefined;
    if (!existing) {
      throw new Error('promotion 不存在');
    }
    if (existing.promotion_state !== 'pending') {
      throw new Error(`promotion already in terminal state: ${existing.promotion_state}`);
    }
    const attemptId = (
      db
        .prepare('SELECT attempt_id FROM promotion_records WHERE id = ?')
        .get(promotionId) as unknown as { attempt_id: string }
    ).attempt_id;

    db.prepare(
      `UPDATE promotion_records
          SET promotion_state = ?, reviewer_id = ?, reviewed_at = ?, review_note = ?
        WHERE id = ?`,
    ).run(newState, reviewerId, now, note ?? '', promotionId);

    const nextSeq = nextEventSeq(db, attemptId);
    db.prepare(
      `INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      attemptId,
      nextSeq,
      decision === 'approve' ? 'approved' : 'rejected',
      JSON.stringify({ reviewer_id: reviewerId, note: 'reviewer' }),
      now,
    );
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }

  return readPromotion(promotionId);
}

/**
 * `attempt_state_apply` —— 生效一条**已批准**的 attempt。
 *
 * ⭐ 只在最新 promotion 是 `approved` 时成功（照搬 Rust）。
 * ⚠️ 本函数**只记账**（改 attempt 状态 + 记 'applied' 事件），
 *   真正改 `employees` 表是调用方的事（照搬 Rust 的注释）。
 */
export function attemptStateApply(args: Record<string, unknown>): AttemptRecord {
  const attemptId = String(args.attemptId ?? '');
  const now = Math.floor(Date.now() / 1000);

  const db = getMainDb();
  db.exec('BEGIN');
  try {
    const promotionState = db
      .prepare(
        `SELECT promotion_state FROM promotion_records
          WHERE attempt_id = ? ORDER BY reviewed_at DESC LIMIT 1`,
      )
      .get(attemptId) as unknown as { promotion_state: string } | undefined;
    if (!promotionState) {
      throw new Error(`attempt ${attemptId} 没有对应的 promotion`);
    }
    if (promotionState.promotion_state !== 'approved') {
      throw new Error(
        `attempt ${attemptId} cannot be applied: promotion state is ${promotionState.promotion_state}`,
      );
    }
    db.prepare(
      `UPDATE attempt_states SET status = 'succeeded', finished_at = ? WHERE id = ?`,
    ).run(now, attemptId);

    const nextSeq = nextEventSeq(db, attemptId);
    db.prepare(
      `INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
       VALUES (?, ?, 'applied', '{}', ?)`,
    ).run(attemptId, nextSeq, now);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }

  const row = db
    .prepare('SELECT * FROM attempt_states WHERE id = ?')
    .get(attemptId) as unknown as AttemptRow | undefined;
  if (!row) {
    throw new Error(`attempt 不存在：${attemptId}`);
  }
  return toAttempt(row);
}

/**
 * `attempt_state_list_pending` —— 待审的 promotion（默认 limit 20）。
 *
 * ⭐ 排序照搬 Rust：`ORDER BY a.created_at DESC`。
 */
export function attemptStateListPending(args: Record<string, unknown>): PendingPromotionView[] {
  const limit = normalizeLimit(args.limit);
  const rows = getMainDb()
    .prepare(
      `SELECT
         pr.id AS promotion_id, pr.attempt_id AS attempt_id,
         a.employee_id AS employee_id, a.session_id AS session_id,
         a.kind AS kind, a.promotion_tier AS promotion_tier,
         a.required_approval_mode AS required_approval_mode,
         a.created_at AS created_at, a.payload_json AS payload_json
       FROM promotion_records pr
       JOIN attempt_states a ON a.id = pr.attempt_id
       WHERE pr.promotion_state = 'pending'
       ORDER BY a.created_at DESC LIMIT ?`,
    )
    .all(limit) as unknown as PendingPromotionRow[];
  return rows.map(toView);
}

/**
 * `attempt_state_list_history` —— promotion 历史（默认 limit 20）。
 *
 * ⭐ 排序照搬 Rust：`ORDER BY COALESCE(pr.reviewed_at, a.created_at) DESC`。
 */
export function attemptStateListHistory(args: Record<string, unknown>): PendingPromotionView[] {
  const limit = normalizeLimit(args.limit);
  const rows = getMainDb()
    .prepare(
      `SELECT
         pr.id AS promotion_id, pr.attempt_id AS attempt_id,
         a.employee_id AS employee_id, a.session_id AS session_id,
         a.kind AS kind, a.promotion_tier AS promotion_tier,
         a.required_approval_mode AS required_approval_mode,
         a.created_at AS created_at, a.payload_json AS payload_json
       FROM promotion_records pr
       JOIN attempt_states a ON a.id = pr.attempt_id
       ORDER BY COALESCE(pr.reviewed_at, a.created_at) DESC LIMIT ?`,
    )
    .all(limit) as unknown as PendingPromotionRow[];
  return rows.map(toView);
}

/* -------------------------------------------------------------- 内部工具 */

/** limit 归一（照搬 Rust 的 `limit.unwrap_or(20)`）。 */
function normalizeLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 20;
  return Math.floor(n);
}

/** 下一个事件序号（照搬 Rust 的 `COALESCE(MAX(seq), 0) + 1`）。 */
function nextEventSeq(db: ReturnType<typeof getMainDb>, attemptId: string): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM attempt_events WHERE attempt_id = ?')
    .get(attemptId) as unknown as { next: number };
  return row.next;
}

/** 读一条 promotion。 */
function readPromotion(id: string): PromotionRecord {
  const row = getMainDb()
    .prepare(
      `SELECT id, attempt_id, promotion_state, reviewer_id, reviewed_at, review_note
         FROM promotion_records WHERE id = ?`,
    )
    .get(id) as unknown as PromotionRow | undefined;
  if (!row) {
    throw new Error(`promotion 不存在：${id}`);
  }
  return {
    id: row.id,
    attempt_id: row.attempt_id,
    promotion_state: row.promotion_state,
    reviewer_id: row.reviewer_id,
    reviewed_at: row.reviewed_at,
    review_note: row.review_note,
  };
}

interface AttemptRow {
  id: string;
  session_id: string;
  employee_id: string;
  kind: string;
  payload_json: string;
  status: string;
  promotion_tier: string;
  required_approval_mode: string;
  created_at: number;
  finished_at: number | null;
  rolled_back_at: number | null;
}

interface PromotionRow {
  id: string;
  attempt_id: string;
  promotion_state: string;
  reviewer_id: string | null;
  reviewed_at: number | null;
  review_note: string;
}

interface PendingPromotionRow {
  promotion_id: string;
  attempt_id: string;
  employee_id: string;
  session_id: string;
  kind: string;
  promotion_tier: string;
  required_approval_mode: string;
  created_at: number;
  payload_json: string;
}

function toAttempt(row: AttemptRow): AttemptRecord {
  return {
    id: row.id,
    session_id: row.session_id,
    employee_id: row.employee_id,
    kind: row.kind,
    payload_json: row.payload_json,
    status: row.status,
    promotion_tier: row.promotion_tier,
    required_approval_mode: row.required_approval_mode,
    created_at: row.created_at,
    finished_at: row.finished_at,
    rolled_back_at: row.rolled_back_at,
  };
}

function toView(row: PendingPromotionRow): PendingPromotionView {
  return {
    promotion_id: row.promotion_id,
    attempt_id: row.attempt_id,
    employee_id: row.employee_id,
    session_id: row.session_id,
    kind: row.kind,
    promotion_tier: row.promotion_tier,
    required_approval_mode: row.required_approval_mode,
    created_at: row.created_at,
    payload_json: row.payload_json,
  };
}
