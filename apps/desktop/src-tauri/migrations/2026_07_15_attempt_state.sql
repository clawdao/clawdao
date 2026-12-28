-- v1.0.24 — A4 attemptState engine (durable writeback)
-- AGENTS.md "Stateful Auto-Evolution Guardrails":
--   * single session-centered runtime
--   * durable attemptState writeback (this file)
--   * promotion 三档对齐 requiredApprovalMode

CREATE TABLE IF NOT EXISTS attempt_states (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  kind TEXT NOT NULL,                    -- 'prompt_update' | 'memory_promote' | 'tool_add' | 'persona_adjust'
  payload_json TEXT NOT NULL,            -- attempt 内容（旧值/新值/触发原因等）
  status TEXT NOT NULL,                  -- 'pending' | 'succeeded' | 'failed' | 'rolled_back'
  promotion_tier TEXT NOT NULL,          -- 'micro' | 'minor' | 'major'
  required_approval_mode TEXT NOT NULL,  -- 'auto' | 'user_confirm' | 'admin_only'
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  rolled_back_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_attempt_states_session ON attempt_states(session_id);
CREATE INDEX IF NOT EXISTS idx_attempt_states_employee ON attempt_states(employee_id);
CREATE INDEX IF NOT EXISTS idx_attempt_states_status ON attempt_states(status, created_at DESC);

CREATE TABLE IF NOT EXISTS promotion_records (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  promotion_state TEXT NOT NULL,         -- 'pending' | 'approved' | 'rejected' | 'rolled_back'
  reviewer_id TEXT,
  reviewed_at INTEGER,
  review_note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (attempt_id) REFERENCES attempt_states(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_promotion_records_attempt ON promotion_records(attempt_id);
CREATE INDEX IF NOT EXISTS idx_promotion_records_state ON promotion_records(promotion_state, reviewed_at DESC);

CREATE TABLE IF NOT EXISTS attempt_events (
  attempt_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,              -- 'created' | 'checkpoint' | 'review_started' | 'approved' | 'rejected' | 'rolled_back' | 'applied'
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (attempt_id, seq),
  FOREIGN KEY (attempt_id) REFERENCES attempt_states(id) ON DELETE CASCADE
);
