/**
 * `voice_clone_history_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/voice.rs` + `database/voice_repo.rs`
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `voice_clone_history_list` | 全部记录（`created_at DESC`） |
 * | `voice_clone_history_add` | 插入/覆盖一条 |
 * | `voice_clone_history_remove` | 删一条 |
 *
 * ⭐ 字段名是 **camelCase**（Rust 的 `VoiceCloneRecord` 带 `rename_all = "camelCase"`）。
 * ⭐ `created_at` 是 **i64（epoch 毫秒）**，不是 RFC3339 字符串 ⇒ 照搬。
 *
 * ⚠️ 同族的**唤醒词**命令（`voice_set_wake_word_text` 等）依赖 **Tauri 原生的
 *   唤醒词服务**（`state.wake_word`）⇒ 浏览器形态**设计上**不可用 ⇒ 不在本模块。
 */

import { getMainDb } from '../db';

type Row = Record<string, string | number | null>;

/** Rust `VoiceCloneRecord`（camelCase）。 */
export interface VoiceCloneRecord {
  id: string;
  name: string;
  refAudioPath: string;
  outputPath: string;
  language: string;
  similarity: number;
  mos: number;
  snr: number;
  recommendation: string;
  createdAt: number;
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function toRecord(r: Row): VoiceCloneRecord {
  return {
    id: str(r.id),
    name: str(r.name),
    refAudioPath: str(r.ref_audio_path),
    outputPath: str(r.output_path),
    language: str(r.language),
    similarity: num(r.similarity),
    mos: num(r.mos),
    snr: num(r.snr),
    recommendation: str(r.recommendation),
    createdAt: num(r.created_at),
  };
}

/** `voice_clone_history_list` —— 全部记录（`created_at DESC`）。 */
export function voiceCloneHistoryList(): VoiceCloneRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM voice_clone_history ORDER BY created_at DESC')
    .all() as Row[];
  return rows.map(toRecord);
}

/** `voice_clone_history_add` —— 插入/覆盖一条。 */
export function voiceCloneHistoryAdd(args: Record<string, unknown>): void {
  const record = args.record;
  if (!record || typeof record !== 'object') throw new Error('missing field record');
  const r = record as Record<string, unknown>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO voice_clone_history
         (id, name, ref_audio_path, output_path, language, similarity, mos, snr,
          recommendation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(r.id),
      str(r.name),
      str(r.refAudioPath ?? r.ref_audio_path),
      str(r.outputPath ?? r.output_path),
      str(r.language),
      num(r.similarity),
      num(r.mos),
      num(r.snr),
      str(r.recommendation),
      num(r.createdAt ?? r.created_at),
    );
}

/** `voice_clone_history_remove` —— 删一条。 */
export function voiceCloneHistoryRemove(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM voice_clone_history WHERE id = ?').run(str(args.id));
}
