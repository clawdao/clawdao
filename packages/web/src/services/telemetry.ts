/**
 * services/telemetry.ts —— **本机诊断遥测**（wire 格式 = Rust 的 snake_case）。
 *
 * ⚠️⚠️ **别和「产品遥测」搞混**（plan 164 收口）：
 *   | | 本文件（`telemetry`） | 产品遥测 |
 *   |---|---|---|
 *   | 去向 | sidecar **本机 SQLite**（`TelemetryRecord` 表） | ddn-hub 平台 |
 *   | 读者 | 设置面板「服务监控」页（`ServiceMonitorTab`） | 运营 / 平台后台 |
 *   | 触发 | sidecar 的 `CLAWDAO_TELEMETRY_ENABLED` 闸门 + 用户同意位 |
 *
 *   ⇒ **本文件这一套「只落本地、永不上行」是有意为之**（本机诊断 / 性能分析），
 *     **不是**「该上线却没上」的半成品 ⇒ 不删、不改名，只在注释里讲清楚。
 *   ⇒ 真正的产品遥测通道在 `packages/clawdao/src/server/telemetry/uploader.ts`
 *     （sidecar ⇒ ddn-hub `/api/v1/public/client/telemetry`）。
 *
 * ## ⭐⭐ 为什么这里要做一次「snake_case ⇄ camelCase」转换
 *
 * Tauri v2 只把**命令参数名**改成 camelCase；**结构体字段**仍按那个结构体
 * 自己的 `#[serde(rename_all = ...)]` 走 ⇒ **两套规则并存、互不相关**。
 *
 * | 结构体 | Rust 位置 | `rename_all` | 线上的 JSON 名 |
 * |---|---|---|---|
 * | `TelemetryRecord` | `database/schema.rs:53` | **无** | **snake_case** |
 *
 * ⇒ 命令参数是 camelCase（`eventType` / `windowHours` / `limit` / `record`），
 *   而 `record` **里面**的字段是 snake_case（`event_type` / `entity_id` …）。
 *
 * ⭐⭐ 迁移前这里**传的是 camelCase**（`eventType` / `entityId` …）
 *   ⇒ Rust 的 serde 直接报 `missing field \`event_type\``
 *   ⇒ **桌面端的遥测写入其实一直是坏的**（错误被 `catch` 吞成一行 warn）。
 *   ⇒ 现在按 Rust 的 serde 名发 ⇒ 桌面端与浏览器端**同时**修好。
 *
 * ## ⭐ 应用层类型**不变**
 *
 * `@clawdao/shared-types` 的 `TelemetryRecord` 是 **camelCase**（应用内到处在用
 * `r.createdAt` / `r.eventType` / `r.entityId`）⇒ **不动**它，只在**服务边界**
 * 做一次转换（与 `services/memory/storage/converters.ts` 同一套路）。
 */

import { invoke } from './tauri';
import type { TelemetryRecord } from '@clawdao/shared-types';

/**
 * 线上的（snake_case）遥测记录 —— Rust `TelemetryRecord` 的逐字镜像。
 *
 * ⚠️ `duration_ms` / `error` 是 `Option<T>` ⇒ 线上是 `number | null` / `string | null`。
 */
interface TelemetryRecordWire {
  id: string;
  event_type: string;
  entity_id: string;
  entity_type: string;
  success: boolean;
  duration_ms: number | null;
  error: string | null;
  metadata_json: string;
  created_at: string;
}

/** 应用层（camelCase）⇒ 线上（snake_case）。 */
function toWire(record: TelemetryRecord): TelemetryRecordWire {
  return {
    id: record.id,
    event_type: record.eventType,
    entity_id: record.entityId,
    entity_type: record.entityType,
    success: record.success,
    duration_ms: record.durationMs ?? null,
    error: record.error ?? null,
    metadata_json: record.metadataJson,
    created_at: record.createdAt,
  };
}

/** 线上（snake_case）⇒ 应用层（camelCase）。 */
function fromWire(record: TelemetryRecordWire): TelemetryRecord {
  return {
    id: record.id,
    eventType: record.event_type,
    entityId: record.entity_id,
    entityType: record.entity_type,
    success: record.success,
    durationMs: record.duration_ms ?? undefined,
    error: record.error ?? undefined,
    metadataJson: record.metadata_json,
    createdAt: record.created_at,
  };
}

class TelemetryService {
  async record(
    eventType: string,
    entityId: string,
    entityType: string,
    success: boolean,
    durationMs?: number,
    error?: string,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    const record: TelemetryRecord = {
      id: crypto.randomUUID(),
      eventType,
      entityId,
      entityType,
      success,
      durationMs,
      error,
      metadataJson: JSON.stringify(metadata || {}),
      createdAt: new Date().toISOString(),
    };
    try {
      // ⭐ 线上必须是 **snake_case**（Rust 的 serde 名）⇒ 这里做转换。
      await invoke('record_telemetry', { record: toWire(record) });
    } catch (e) {
      console.warn('[Telemetry] Failed to record:', e);
    }
  }

  async getRecent(eventType?: string, limit: number = 100): Promise<TelemetryRecord[]> {
    // ⭐ 命令参数是 camelCase（Tauri v2 的规则）⇒ `eventType` / `limit` 不变。
    const rows = await invoke<TelemetryRecordWire[]>('get_telemetry', {
      eventType: eventType || null,
      limit,
    });
    return rows.map(fromWire);
  }

  async getStats(
    eventType: string,
    windowHours: number = 24
  ): Promise<{ total: number; successCount: number; avgDuration?: number }> {
    // ⭐ Rust 返回 `(i64, i64, Option<f64>)` ⇒ serde 序列化成 **JSON 数组**。
    const [total, successCount, avgDuration] = await invoke<[number, number, number | null]>(
      'get_telemetry_stats',
      { eventType, windowHours }
    );
    return { total, successCount, avgDuration: avgDuration ?? undefined };
  }
}

export const telemetry = new TelemetryService();
