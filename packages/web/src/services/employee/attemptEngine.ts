/**
 * v1.0.24 — A4 attemptState engine TS client.
 *
 * Wraps the 5 Tauri commands exposed by `apps/desktop/src-tauri/src/commands/attempt_state.rs`.
 * The renderer never talks to SQLite directly — all writes go through these
 * commands so the durable-writeback guarantee is preserved across the IPC.
 */

import { invoke } from '../tauri';

export type AttemptKind = 'prompt_update' | 'memory_promote' | 'tool_add' | 'persona_adjust';
export type PromotionTier = 'micro' | 'minor' | 'major';
export type ReviewDecision = 'approve' | 'reject';

export interface CreateAttemptInput {
  session_id: string;
  employee_id: string;
  kind: AttemptKind;
  payload: unknown;
  promotion_tier: PromotionTier;
}

export interface CreateAttemptResult {
  attempt: AttemptRecord;
  promotion: PromotionRecord;
  auto_approved: boolean;
}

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

export interface PromotionRecord {
  id: string;
  attempt_id: string;
  promotion_state: string;
  reviewer_id: string | null;
  reviewed_at: number | null;
  review_note: string;
}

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

export async function createAttempt(input: CreateAttemptInput): Promise<CreateAttemptResult> {
  return invoke<CreateAttemptResult>('attempt_state_create', { input });
}

export async function reviewPromotion(
  promotionId: string,
  reviewerId: string,
  decision: ReviewDecision,
  note?: string,
): Promise<PromotionRecord> {
  return invoke<PromotionRecord>('attempt_state_review', {
    promotionId,
    reviewerId,
    decision,
    note: note ?? null,
  });
}

export async function applyAttempt(attemptId: string): Promise<AttemptRecord> {
  return invoke<AttemptRecord>('attempt_state_apply', { attemptId });
}

export async function listPendingPromotions(limit = 20): Promise<PendingPromotionView[]> {
  return invoke<PendingPromotionView[]>('attempt_state_list_pending', { limit });
}

export async function listPromotionHistory(limit = 20): Promise<PendingPromotionView[]> {
  return invoke<PendingPromotionView[]>('attempt_state_list_history', { limit });
}

export function parsePayload<T = Record<string, unknown>>(view: PendingPromotionView): T {
  try {
    return JSON.parse(view.payload_json) as T;
  } catch {
    return {} as T;
  }
}
