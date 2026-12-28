/**
 * telemetry/map.ts —— 审计行 → 遥测事件（plan 099 / Phase 1）
 *
 * ⭐ 白名单映射：只认崩溃/行为几类；未知 kind 与所有敏感字段丢弃。
 * ⭐ E6/E7 的 `session_key`、rust_panic 的绝对路径**不得**进入上传包。
 *
 * @module server/telemetry/map
 */
export interface AuditLine {
  ts?: string;
  actor?: string;
  kind?: string;
  target?: string;
  status?: string;
  payload?: unknown;
}

export interface TelemetryAppInfo {
  version: string;
  platform: string;
  arch: string;
  isDev: boolean;
  gatewayPort: number;
}

export interface TelemetryEvent {
  type: 'crash' | 'activity' | 'heartbeat';
  occurredAt: string;
  payload: Record<string, unknown>;
}

const MAX_TITLE = 500;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown, max = MAX_TITLE): string {
  const s = String(value == null ? '' : value);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 稳定指纹（djb2 ⇒ base36）；不含时间/变量内容。 */
export function stableFingerprint(prefix: string, raw: string): string {
  let hash = 5381;
  const input = `${prefix}|${raw}`;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return `${prefix}-${hash.toString(36)}`;
}

/** 只保留 basename:line:col，丢掉用户路径（隐私红线）。 */
function safeLocation(value: unknown): string {
  const raw = text(value, 300);
  const match = raw.match(/([^/\\:]+:\d+:\d+)\s*$/);
  return match ? match[1] : '';
}

function appOf(payload: Record<string, unknown>, fallback: TelemetryAppInfo): TelemetryAppInfo {
  const app = asRecord(payload.app);
  return {
    version: text(app.version || fallback.version, 32),
    platform: text(app.platform || fallback.platform, 40),
    arch: text(app.arch || fallback.arch, 40),
    isDev: app.isDev === undefined ? fallback.isDev : Boolean(app.isDev),
    gatewayPort: Number(app.gatewayPort ?? fallback.gatewayPort) || 0,
  };
}

/** 崩溃行（client_error / rust_panic / server_error）⇒ crash 事件。 */
function mapCrash(line: AuditLine, app: TelemetryAppInfo): TelemetryEvent | null {
  const kind = String(line.kind || '');
  const raw = asRecord(line.payload);
  let signal = text(raw.signal || line.target || '', 8).toUpperCase();
  let fingerprint = text(raw.fingerprint || '', 64);
  let error: Record<string, unknown> | undefined;

  if (kind === 'rust_panic') {
    signal = 'E4';
    const panic = text(raw.panic || 'rust panic', 2000);
    const location = text(raw.location || '', 300);
    fingerprint = stableFingerprint('E4', `${panic}|${location}`);
    error = { name: 'RustPanic', message: panic, stackTop: safeLocation(location) };
  } else if (kind === 'server_error') {
    if (signal !== 'E6' && signal !== 'E7') return null;
    const status = text(line.status || 'error', 32);
    fingerprint = stableFingerprint(signal, `${status}|${text(raw.tool_name || raw.alert_count || '')}`);
    error = { name: 'ServerError', message: `${signal} ${status}` };
  } else if (kind === 'client_error') {
    if (!signal || !fingerprint) return null;
    error = {
      name: text(asRecord(raw.error).name || 'Error', 80),
      message: text(asRecord(raw.error).message || '', 500),
      stackTop: text(asRecord(raw.error).stackTop || '', 4000),
    };
  } else {
    return null;
  }

  return {
    type: 'crash',
    occurredAt: text(line.ts || new Date().toISOString(), 40),
    payload: {
      schemaVersion: 1,
      signal,
      fingerprint,
      occurredAt: text(line.ts || new Date().toISOString(), 40),
      app: appOf(raw, app),
      ...(error ? { error } : {}),
    },
  };
}

/** 行为行 ⇒ activity 事件（后续会合并成一条）。 */
function mapActivity(line: AuditLine, app: TelemetryAppInfo): TelemetryEvent | null {
  const raw = asRecord(line.payload);
  const occurredAt = text(line.ts || new Date().toISOString(), 40);
  let payload: Record<string, unknown> | null = null;

  switch (line.kind) {
    case 'page_view':
      payload = { pageViews: { [text(raw.page || 'unknown', 64)]: 1 } };
      break;
    case 'page_leave':
      payload = { activeMs: Math.max(0, Number(raw.duration_ms) || 0) };
      break;
    case 'session_start':
      payload = { sessions: 1 };
      break;
    case 'app_switch':
      payload = { appSwitches: 1 };
      break;
    // ⚠️ `feature_used` / `interaction` 的分支**已删**（plan 164 死代码收口）：
    //   客户端 `BehaviorEventType` 里这两个类型**零发射点**
    //   （`packages/web/src/services/telemetry/behavior.ts` 已把它们从联合里删掉）
    //   ⇒ 这个分支**永远走不到** ⇒ 留着就是「看起来支持、实际不生效」的假能力。
    //   ⇒ 将来真要采集「功能使用」⇒ 先在客户端**接上发射点**，再把分支加回来。
    default:
      return null;
  }

  return {
    type: 'activity',
    occurredAt,
    payload: {
      ...payload,
      appVersion: app.version,
      platform: app.platform,
    },
  };
}

export function mapAuditLine(line: AuditLine, app: TelemetryAppInfo): TelemetryEvent | null {
  if (!line || typeof line !== 'object') return null;
  const kind = String(line.kind || '');
  if (kind === 'client_error' || kind === 'rust_panic' || kind === 'server_error') {
    return mapCrash(line, app);
  }
  return mapActivity(line, app);
}

/** 把一批 activity 合并成一条；崩溃保持独立。 */
export function aggregateEvents(events: TelemetryEvent[]): TelemetryEvent[] {
  const crashes: TelemetryEvent[] = [];
  let sessions = 0;
  let activeMs = 0;
  let appSwitches = 0;
  let errors = 0;
  const pageViews: Record<string, number> = {};
  const featureCounts: Record<string, number> = {};
  let latest = '';
  let appVersion = '';
  let platform = '';

  for (const event of events) {
    if (event.type === 'crash') {
      crashes.push(event);
      continue;
    }
    if (event.type !== 'activity') continue;
    const p = event.payload || {};
    sessions += Number(p.sessions) || 0;
    activeMs += Number(p.activeMs) || 0;
    appSwitches += Number(p.appSwitches) || 0;
    errors += Number(p.errors) || 0;
    for (const [ key, value ] of Object.entries(asRecord(p.pageViews))) {
      pageViews[text(key, 64)] = (pageViews[text(key, 64)] || 0) + (Number(value) || 0);
    }
    for (const [ key, value ] of Object.entries(asRecord(p.featureCounts))) {
      featureCounts[text(key, 64)] = (featureCounts[text(key, 64)] || 0) + (Number(value) || 0);
    }
    if (event.occurredAt > latest) latest = event.occurredAt;
    if (p.appVersion) appVersion = text(p.appVersion, 32);
    if (p.platform) platform = text(p.platform, 40);
  }

  const out: TelemetryEvent[] = [];
  if (sessions || activeMs || appSwitches || errors || Object.keys(pageViews).length || Object.keys(featureCounts).length) {
    out.push({
      type: 'activity',
      occurredAt: latest || new Date().toISOString(),
      payload: {
        sessions,
        activeMs,
        appSwitches,
        errors,
        pageViews,
        featureCounts,
        ...(appVersion ? { appVersion } : {}),
        ...(platform ? { platform } : {}),
      },
    });
  }
  return [ ...crashes, ...out ];
}
