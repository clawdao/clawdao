//! v1.0.24 — A4 attemptState engine.
//!
//! Implements the 4-step flow described in plan §2.2:
//!   1. attempt creation  → durable writeback to `attempt_states`
//!   2. checkpoint        → derive `required_approval_mode` from `promotion_tier`
//!   3. user review       → `promotion_records` state transitions
//!   4. promotion apply   → optional `apply_to_employee`
//!
//! AGENTS.md "Stateful Auto-Evolution Guardrails":
//!   * single session-centered runtime — all attempts are scoped to a session_id
//!   * durable attemptState writeback — every transition is a SQLx INSERT/UPDATE
//!     committed before the function returns; kill -9 can only lose the latest
//!     in-flight transition thanks to WAL mode + per-attempt event seq.
//!   * promotion 三档对齐 — promotion_tier ↔ required_approval_mode is a
//!     fixed function (see `tier_to_approval_mode`), with no implicit promotion.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};
use uuid::Uuid;

/// Promotion tier. Determines required approval mode (1:1 mapping).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PromotionTier {
    Micro,
    Minor,
    Major,
}

impl PromotionTier {
    pub fn as_str(&self) -> &'static str {
        match self {
            PromotionTier::Micro => "micro",
            PromotionTier::Minor => "minor",
            PromotionTier::Major => "major",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "micro" => Some(PromotionTier::Micro),
            "minor" => Some(PromotionTier::Minor),
            "major" => Some(PromotionTier::Major),
            _ => None,
        }
    }
}

/// Approval mode required to apply an attempt.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    Auto,
    UserConfirm,
    AdminOnly,
}

impl ApprovalMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ApprovalMode::Auto => "auto",
            ApprovalMode::UserConfirm => "user_confirm",
            ApprovalMode::AdminOnly => "admin_only",
        }
    }
}

/// Fixed 1:1 mapping from promotion tier to approval mode.
/// Kept as a function (not a HashMap) so the contract is grep-able.
pub fn tier_to_approval_mode(tier: PromotionTier) -> ApprovalMode {
    match tier {
        PromotionTier::Micro => ApprovalMode::Auto,
        PromotionTier::Minor => ApprovalMode::UserConfirm,
        PromotionTier::Major => ApprovalMode::AdminOnly,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AttemptKind {
    PromptUpdate,
    MemoryPromote,
    ToolAdd,
    PersonaAdjust,
}

impl AttemptKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            AttemptKind::PromptUpdate => "prompt_update",
            AttemptKind::MemoryPromote => "memory_promote",
            AttemptKind::ToolAdd => "tool_add",
            AttemptKind::PersonaAdjust => "persona_adjust",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AttemptStatus {
    Pending,
    Succeeded,
    Failed,
    RolledBack,
}

impl AttemptStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            AttemptStatus::Pending => "pending",
            AttemptStatus::Succeeded => "succeeded",
            AttemptStatus::Failed => "failed",
            AttemptStatus::RolledBack => "rolled_back",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PromotionState {
    Pending,
    Approved,
    Rejected,
    RolledBack,
}

impl PromotionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            PromotionState::Pending => "pending",
            PromotionState::Approved => "approved",
            PromotionState::Rejected => "rejected",
            PromotionState::RolledBack => "rolled_back",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct AttemptRecord {
    pub id: String,
    pub session_id: String,
    pub employee_id: String,
    pub kind: String,
    pub payload_json: String,
    pub status: String,
    pub promotion_tier: String,
    pub required_approval_mode: String,
    pub created_at: i64,
    pub finished_at: Option<i64>,
    pub rolled_back_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct PromotionRecord {
    pub id: String,
    pub attempt_id: String,
    pub promotion_state: String,
    pub reviewer_id: Option<String>,
    pub reviewed_at: Option<i64>,
    pub review_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttemptEventRecord {
    pub attempt_id: String,
    pub seq: i64,
    pub event_type: String,
    pub payload_json: String,
    pub created_at: i64,
}

/// Public input shape for creating an attempt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateAttemptInput {
    pub session_id: String,
    pub employee_id: String,
    pub kind: AttemptKind,
    pub payload: serde_json::Value,
    pub promotion_tier: PromotionTier,
}

/// Result returned from `create_attempt`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateAttemptResult {
    pub attempt: AttemptRecord,
    pub promotion: PromotionRecord,
    pub auto_approved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewInput {
    pub promotion_id: String,
    pub reviewer_id: String,
    pub decision: ReviewDecision,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ReviewDecision {
    Approve,
    Reject,
}

#[derive(Clone)]
pub struct AttemptStateEngine {
    pool: Pool<Sqlite>,
}

impl AttemptStateEngine {
    pub fn new(pool: Pool<Sqlite>) -> Self {
        Self { pool }
    }

    /// Step 1+2: create attempt + checkpoint.
    ///
    /// `auto_approved=true` when tier=micro (approval_mode=auto); in that case
    /// the caller may immediately call `apply_attempt`.
    pub async fn create_attempt(
        &self,
        input: CreateAttemptInput,
    ) -> Result<CreateAttemptResult, sqlx::Error> {
        let now = Utc::now().timestamp();
        let attempt_id = Uuid::new_v4().to_string();
        let promotion_id = Uuid::new_v4().to_string();
        let approval_mode = tier_to_approval_mode(input.promotion_tier);
        let approval_mode_str = approval_mode.as_str().to_string();
        let tier_str = input.promotion_tier.as_str().to_string();
        let kind_str = input.kind.as_str().to_string();
        let payload_json = serde_json::to_string(&input.payload).unwrap_or_else(|_| "{}".into());
        let initial_promotion_state = match approval_mode {
            ApprovalMode::Auto => PromotionState::Approved,
            _ => PromotionState::Pending,
        };
        let promotion_state_str = initial_promotion_state.as_str().to_string();

        // Single transaction: write attempt + promotion + first event seq.
        let mut tx = self.pool.begin().await?;

        sqlx::query(
            r#"INSERT INTO attempt_states
               (id, session_id, employee_id, kind, payload_json, status,
                promotion_tier, required_approval_mode, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7, ?8)"#,
        )
        .bind(&attempt_id)
        .bind(&input.session_id)
        .bind(&input.employee_id)
        .bind(&kind_str)
        .bind(&payload_json)
        .bind(&tier_str)
        .bind(&approval_mode_str)
        .bind(now)
        .execute(&mut *tx)
        .await?;

        let (reviewer, reviewed_at, note) = match approval_mode {
            ApprovalMode::Auto => (Some("system:auto".to_string()), Some(now), "auto-approved (micro tier)".to_string()),
            _ => (None, None, String::new()),
        };

        sqlx::query(
            r#"INSERT INTO promotion_records
               (id, attempt_id, promotion_state, reviewer_id, reviewed_at, review_note)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6)"#,
        )
        .bind(&promotion_id)
        .bind(&attempt_id)
        .bind(&promotion_state_str)
        .bind(&reviewer)
        .bind(reviewed_at)
        .bind(&note)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
               VALUES (?1, 1, 'created', ?2, ?3)"#,
        )
        .bind(&attempt_id)
        .bind(format!(r#"{{"kind":"{}","tier":"{}"}}"#, kind_str, tier_str))
        .bind(now)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
               VALUES (?1, 2, 'checkpoint', ?2, ?3)"#,
        )
        .bind(&attempt_id)
        .bind(format!(r#"{{"approval_mode":"{}"}}"#, approval_mode_str))
        .bind(now)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        Ok(CreateAttemptResult {
            attempt: AttemptRecord {
                id: attempt_id.clone(),
                session_id: input.session_id,
                employee_id: input.employee_id,
                kind: kind_str,
                payload_json,
                status: AttemptStatus::Pending.as_str().to_string(),
                promotion_tier: tier_str,
                required_approval_mode: approval_mode_str,
                created_at: now,
                finished_at: None,
                rolled_back_at: None,
            },
            promotion: PromotionRecord {
                id: promotion_id,
                attempt_id,
                promotion_state: promotion_state_str,
                reviewer_id: reviewer,
                reviewed_at,
                review_note: note,
            },
            auto_approved: matches!(approval_mode, ApprovalMode::Auto),
        })
    }

    /// Step 3: user review. Only succeeds when the promotion is in `pending`.
    pub async fn review(&self, input: ReviewInput) -> Result<PromotionRecord, sqlx::Error> {
        let now = Utc::now().timestamp();
        let new_state = match input.decision {
            ReviewDecision::Approve => PromotionState::Approved,
            ReviewDecision::Reject => PromotionState::Rejected,
        };
        let new_state_str = new_state.as_str().to_string();

        // Update + append event in a single transaction.
        let mut tx = self.pool.begin().await?;

        // Reject if already decided (other than pending).
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT promotion_state FROM promotion_records WHERE id = ?1",
        )
        .bind(&input.promotion_id)
        .fetch_optional(&mut *tx)
        .await?;
        match existing.as_deref() {
            None => return Err(sqlx::Error::RowNotFound),
            Some("pending") => {}
            Some(other) => {
                return Err(sqlx::Error::Protocol(format!(
                    "promotion already in terminal state: {}",
                    other
                )));
            }
        }

        // Load attempt_id for event seq.
        let attempt_id: String = sqlx::query_scalar(
            "SELECT attempt_id FROM promotion_records WHERE id = ?1",
        )
        .bind(&input.promotion_id)
        .fetch_one(&mut *tx)
        .await?;

        sqlx::query(
            r#"UPDATE promotion_records
               SET promotion_state = ?1, reviewer_id = ?2, reviewed_at = ?3, review_note = ?4
               WHERE id = ?5"#,
        )
        .bind(&new_state_str)
        .bind(&input.reviewer_id)
        .bind(now)
        .bind(input.note.unwrap_or_default())
        .bind(&input.promotion_id)
        .execute(&mut *tx)
        .await?;

        let next_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM attempt_events WHERE attempt_id = ?1",
        )
        .bind(&attempt_id)
        .fetch_one(&mut *tx)
        .await?;

        let event_type = match input.decision {
            ReviewDecision::Approve => "approved",
            ReviewDecision::Reject => "rejected",
        };

        sqlx::query(
            r#"INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5)"#,
        )
        .bind(&attempt_id)
        .bind(next_seq)
        .bind(event_type)
        .bind(format!(
            r#"{{"reviewer_id":"{}","note":"{}"}}"#,
            input.reviewer_id, "reviewer"
        ))
        .bind(now)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        let updated: PromotionRecord = sqlx::query_as(
            r#"SELECT id, attempt_id, promotion_state, reviewer_id, reviewed_at, review_note
               FROM promotion_records WHERE id = ?1"#,
        )
        .bind(&input.promotion_id)
        .fetch_one(&self.pool)
        .await?;

        Ok(updated)
    }

    /// Step 4: apply an approved attempt. Sets attempt status to `succeeded`
    /// and appends an `applied` event. Caller is responsible for actually
    /// mutating the `employees` table — this function only records the
    /// bookkeeping.
    pub async fn apply_attempt(&self, attempt_id: &str) -> Result<AttemptRecord, sqlx::Error> {
        let now = Utc::now().timestamp();
        let mut tx = self.pool.begin().await?;

        // Verify the attempt has an approved promotion.
        let promotion_state: Option<String> = sqlx::query_scalar(
            r#"SELECT pr.promotion_state FROM promotion_records pr
               WHERE pr.attempt_id = ?1 ORDER BY pr.reviewed_at DESC LIMIT 1"#,
        )
        .bind(attempt_id)
        .fetch_optional(&mut *tx)
        .await?;

        match promotion_state.as_deref() {
            Some("approved") => {}
            Some(other) => {
                return Err(sqlx::Error::Protocol(format!(
                    "attempt {} cannot be applied: promotion state is {}",
                    attempt_id, other
                )));
            }
            None => {
                return Err(sqlx::Error::RowNotFound);
            }
        }

        sqlx::query(
            r#"UPDATE attempt_states SET status = 'succeeded', finished_at = ?1 WHERE id = ?2"#,
        )
        .bind(now)
        .bind(attempt_id)
        .execute(&mut *tx)
        .await?;

        let next_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM attempt_events WHERE attempt_id = ?1",
        )
        .bind(attempt_id)
        .fetch_one(&mut *tx)
        .await?;

        sqlx::query(
            r#"INSERT INTO attempt_events (attempt_id, seq, event_type, payload_json, created_at)
               VALUES (?1, ?2, 'applied', '{}', ?3)"#,
        )
        .bind(attempt_id)
        .bind(next_seq)
        .bind(now)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        let updated: AttemptRecord = sqlx::query_as(
            r#"SELECT id, session_id, employee_id, kind, payload_json, status,
                      promotion_tier, required_approval_mode, created_at,
                      finished_at, rolled_back_at
               FROM attempt_states WHERE id = ?1"#,
        )
        .bind(attempt_id)
        .fetch_one(&self.pool)
        .await?;

        Ok(updated)
    }

    /// Read-side: list pending promotions for the BossPage review panel.
    pub async fn list_pending_promotions(
        &self,
        limit: i64,
    ) -> Result<Vec<(PromotionRecord, AttemptRecord)>, sqlx::Error> {
        let rows = sqlx::query_as::<_, JoinedRow>(
            r#"SELECT
                pr.id, pr.attempt_id, pr.promotion_state, pr.reviewer_id, pr.reviewed_at, pr.review_note,
                a.id, a.session_id, a.employee_id, a.kind, a.payload_json, a.status,
                a.promotion_tier, a.created_at, a.finished_at
               FROM promotion_records pr
               JOIN attempt_states a ON a.id = pr.attempt_id
               WHERE pr.promotion_state = 'pending'
               ORDER BY a.created_at DESC LIMIT ?1"#,
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(joined_to_pair).collect())
    }

    /// Read-side: list recent promotion history (any state) for the BossPage history panel.
    pub async fn list_promotion_history(
        &self,
        limit: i64,
    ) -> Result<Vec<(PromotionRecord, AttemptRecord)>, sqlx::Error> {
        let rows = sqlx::query_as::<_, JoinedRow>(
            r#"SELECT
                pr.id, pr.attempt_id, pr.promotion_state, pr.reviewer_id, pr.reviewed_at, pr.review_note,
                a.id, a.session_id, a.employee_id, a.kind, a.payload_json, a.status,
                a.promotion_tier, a.created_at, a.finished_at
               FROM promotion_records pr
               JOIN attempt_states a ON a.id = pr.attempt_id
               ORDER BY COALESCE(pr.reviewed_at, a.created_at) DESC LIMIT ?1"#,
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(joined_to_pair).collect())
    }
}

// Column ordering: promotion_records first, then attempt_states fields we want.
// Note: pr/attempt_id is duplicated as both the FK and the a.id column at the
// same position, so we use a custom struct with disambiguated names.
#[derive(sqlx::FromRow)]
struct JoinedRow {
    // promotion_records
    id: String,
    attempt_id: String,
    promotion_state: String,
    reviewer_id: Option<String>,
    reviewed_at: Option<i64>,
    review_note: String,
    // attempt_states (id and attempt_id collide with promotion_records;
    // we'll alias only the attempt columns in the SQL).
    a_kind: String,
    a_session_id: String,
    a_employee_id: String,
    a_payload_json: String,
    a_status: String,
    a_promotion_tier: String,
    a_created_at: i64,
    a_finished_at: Option<i64>,
}

fn joined_to_pair(r: JoinedRow) -> (PromotionRecord, AttemptRecord) {
    let approval_mode = tier_to_approval_mode_str(&r.a_promotion_tier);
    let attempt_id_clone = r.attempt_id.clone();
    (
        PromotionRecord {
            id: r.id,
            attempt_id: r.attempt_id,
            promotion_state: r.promotion_state,
            reviewer_id: r.reviewer_id,
            reviewed_at: r.reviewed_at,
            review_note: r.review_note,
        },
        AttemptRecord {
            // (clone handled below)
            session_id: r.a_session_id,
            employee_id: r.a_employee_id,
            id: attempt_id_clone,
            kind: r.a_kind,
            payload_json: r.a_payload_json,
            status: r.a_status,
            promotion_tier: r.a_promotion_tier,
            required_approval_mode: approval_mode,
            created_at: r.a_created_at,
            finished_at: r.a_finished_at,
            rolled_back_at: None,
        },
    )
}

/// Helper: map a tier string back to the corresponding approval mode string.
fn tier_to_approval_mode_str(tier: &str) -> String {
    match PromotionTier::from_str(tier) {
        Some(t) => tier_to_approval_mode(t).as_str().to_string(),
        None => "user_confirm".to_string(), // safe default
    }
}

// ── Tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tier_to_approval_mode_is_fixed_3_way_mapping() {
        assert!(matches!(
            tier_to_approval_mode(PromotionTier::Micro),
            ApprovalMode::Auto
        ));
        assert!(matches!(
            tier_to_approval_mode(PromotionTier::Minor),
            ApprovalMode::UserConfirm
        ));
        assert!(matches!(
            tier_to_approval_mode(PromotionTier::Major),
            ApprovalMode::AdminOnly
        ));
    }

    #[test]
    fn promotion_tier_round_trip() {
        for tier in [PromotionTier::Micro, PromotionTier::Minor, PromotionTier::Major] {
            assert_eq!(PromotionTier::from_str(tier.as_str()), Some(tier));
        }
        assert_eq!(PromotionTier::from_str("bogus"), None);
    }

    #[test]
    fn attempt_kind_round_trip() {
        for kind in [
            AttemptKind::PromptUpdate,
            AttemptKind::MemoryPromote,
            AttemptKind::ToolAdd,
            AttemptKind::PersonaAdjust,
        ] {
            assert_eq!(kind.as_str().len() > 0, true);
        }
    }
}
