/**
 * telemetry/uploader.ts —— 客户端遥测上报器（plan 099 / Phase 1）
 *
 * 节奏：匿名 30 分钟 / 登录 10 分钟；崩溃行**即时**（最多 60s 扫描一次）。
 * 幂等：batchId 由「游标 + 行数」确定性生成 ⇒ 网络重试不会重复计数。
 *
 * ⚠️ 失败**不推进游标** ⇒ 下一轮重读同一段；不会静默丢事件。
 * ⚠️ 关闭「体验改进计划」⇒ 直接返回，不清游标也不上传。
 *
 * @module server/telemetry/uploader
 */
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

import { AuditTailer } from './tailer';
import { loadIdentity, saveIdentity, type TelemetryIdentity } from './identity';
import { TELEMETRY_CONSENT_VERSION, hasTelemetryConsent, loadTelemetrySettings } from './settings';
import {
  aggregateEvents,
  mapAuditLine,
  type AuditLine,
  type TelemetryAppInfo,
  type TelemetryEvent,
} from './map';

const DEFAULT_BASE_URL = 'https://limschain.com';
const SCAN_INTERVAL_MS = 60_000;
const ANON_INTERVAL_MS = 30 * 60_000;
const LINKED_INTERVAL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_BATCH_EVENTS = 200;

export interface UploaderOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  tailer?: AuditTailer;
  now?: () => number;
}

export interface FlushResult {
  sent: number;
  skipped?: 'opt_out' | 'not_due' | 'empty';
  duplicate?: boolean;
}

export function telemetryBaseUrl(): string {
  const fromEnv = String(process.env.CLAWDAO_HUB_URL || '').trim();
  return (fromEnv || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

/**
 * 客户端版本号。
 *
 * ⭐ v1.0.37 / plan 164 —— **不许再静默变成 `'unknown'`**。
 *
 * ⚠️ **为什么这是数据正确性问题，不只是「好看」**：
 *   服务端（ddn-hub `server/app/service/analytics/client.js` 的 K1/K2 口径）
 *   靠 `app_version` **反查产品归属**：`app_version` 不在 `product_versions`
 *   的版本集合里 ⇒ 该行**既不进分母也不进活跃** ⇒ 平台页面查出来就是 0。
 *   ⇒ 客户端报 `'unknown'` ⇒ 数据**上报了但查不到**（最坏的一种坏：
 *   看不出「没上报」还是「上报了但归属不到」）。
 *
 * 取值顺序：
 * 1. `CLAWDAO_APP_VERSION` —— 桌面端 spawn 点注入（**权威值**）；
 * 2. sidecar 自身 `package.json` 的 version —— CLI 形态的兜底；
 * 3. 都没有 ⇒ 抛错（**不静默**）：上报一个归属不到任何产品的版本号没有意义。
 */
function resolveAppVersion(): string {
  const fromEnv = String(process.env.CLAWDAO_APP_VERSION || '').trim();
  if (fromEnv) return fromEnv.slice(0, 32);

  try {
    // sidecar 包的 package.json 在 packages/clawdao/package.json。
    // `import.meta.url` ⇒ <pkg>/src/server/telemetry/uploader.ts ⇒ 上溯 3 层到包根。
    const pkgUrl = new URL('../../../package.json', import.meta.url);
    const raw = readFileSync(fileURLToPath(pkgUrl), 'utf-8');
    const version = String((JSON.parse(raw) as { version?: string }).version || '').trim();
    if (version) return version.slice(0, 32);
  } catch {
    // 读不到就往下走。
  }

  throw new Error(
    '[telemetry] 无法确定客户端版本号（CLAWDAO_APP_VERSION 未注入，且 package.json 不可读）'
    + ' —— 上报的遥测将无法归属到任何产品，等于白报。',
  );
}

function appInfo(): TelemetryAppInfo {
  return {
    version: resolveAppVersion(),
    platform: process.platform,
    arch: process.arch,
    isDev: process.env.NODE_ENV !== 'production',
    gatewayPort: Number(process.env.PORT || 0) || 0,
  };
}

/** 确定性 batchId：同一游标 + 同一行数 ⇒ 同一个 UUID（重试幂等）。 */
export function deterministicBatchId(cursorFile: string, offset: number, count: number): string {
  const hex = createHash('sha256')
    .update(`${cursorFile}:${offset}:${count}`)
    .digest('hex');
  const third = `4${hex.slice(13, 16)}`;
  const fourth = `8${hex.slice(17, 20)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${third}-${fourth}-${hex.slice(20, 32)}`;
}

function hasCrash(lines: AuditLine[]): boolean {
  return lines.some(line => {
    const kind = String(line.kind || '');
    return kind === 'client_error' || kind === 'rust_panic' || kind === 'server_error';
  });
}

export class TelemetryUploader {
  private timer: ReturnType<typeof setInterval> | null = null;
  private tailer: AuditTailer;
  private fetchImpl: typeof fetch;
  private baseUrl: string;
  private now: () => number;
  private lastFlushAt = 0;
  private flushing = false;
  private lastError: string | null = null;

  constructor(options: UploaderOptions = {}) {
    this.tailer = options.tailer || new AuditTailer();
    this.fetchImpl = options.fetchImpl || fetch;
    this.baseUrl = (options.baseUrl || telemetryBaseUrl()).replace(/\/+$/, '');
    this.now = options.now || (() => Date.now());
  }

  start(): void {
    if (this.timer) return;
    // 启动后 5s 再第一次扫，避开 sidecar 启动争抢
    const kick = setTimeout(() => { void this.flushNow().catch(() => {}); }, 5_000) as unknown as { unref?: () => void };
    if (typeof kick.unref === 'function') kick.unref();
    this.timer = setInterval(() => {
      void this.flushNow().catch(() => {});
    }, SCAN_INTERVAL_MS) as unknown as ReturnType<typeof setInterval>;
    const timer = this.timer as unknown as { unref?: () => void };
    if (typeof timer.unref === 'function') timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async status() {
    const identity = loadIdentity();
    const settings = loadTelemetrySettings();
    return {
      clientId: identity.clientId,
      alias: identity.alias,
      hasToken: Boolean(identity.ingestToken),
      uxOptIn: settings.uxOptIn,
      crashOptIn: settings.crashOptIn,
      linked: settings.linked,
      intervalMs: settings.linked ? LINKED_INTERVAL_MS : ANON_INTERVAL_MS,
      // ⭐ v1.0.39 / P0-3 —— 同意状态必须出现在 status 里（首启弹窗靠它判要不要弹）。
      consentVersion: settings.consentVersion,
      consentDecidedAt: settings.consentDecidedAt,
      consentVersionRequired: TELEMETRY_CONSENT_VERSION,
      hasConsent: hasTelemetryConsent(settings),
      consentRequired: settings.consentDecidedAt === null
        || settings.consentVersion < TELEMETRY_CONSENT_VERSION,
      lastFlushAt: this.lastFlushAt ? new Date(this.lastFlushAt).toISOString() : null,
      lastError: this.lastError,
    };
  }

  /** 手动/定时 flush。`force` 跳过节奏判断。 */
  async flushNow(force = false): Promise<FlushResult> {
    if (this.flushing) return { sent: 0, skipped: 'empty' };
    const settings = loadTelemetrySettings();
    // ⭐ v1.0.39 / P0-3 —— 门禁是「**有效同意** 且 开关打开」。
    //   只看 `uxOptIn` 会漏掉两类人：① 老版本默认开启、但从未被真正询问过的用户；
    //   ② 政策改版后尚未重新同意的用户（`consentVersion` 落后）。
    if (!hasTelemetryConsent(settings) || !settings.uxOptIn) {
      // 关闭期间本地审计仍在写；**推进游标丢弃**，避免重新开启后补传「关闭期间」的数据。
      const discarded = this.tailer.readNewLines(1000);
      this.tailer.commit(discarded.nextCursor);
      this.lastFlushAt = this.now();
      return { sent: 0, skipped: 'opt_out' };
    }

    const due = this.now() - this.lastFlushAt >= (settings.linked ? LINKED_INTERVAL_MS : ANON_INTERVAL_MS);
    const { lines, nextCursor } = this.tailer.readNewLines(MAX_BATCH_EVENTS);

    if (lines.length === 0) {
      if (!force && !due) return { sent: 0, skipped: 'empty' };
      await this.sendHeartbeat();
      this.lastFlushAt = this.now();
      return { sent: 1 };
    }

    // 未到节奏且这批没有崩溃 ⇒ 先不传（游标不动，下次重读）
    if (!force && !due && !hasCrash(lines)) return { sent: 0, skipped: 'not_due' };

    this.flushing = true;
    try {
      const app = appInfo();
      const mapped: TelemetryEvent[] = [];
      for (const line of lines) {
        const event = mapAuditLine(line, app);
        if (event) mapped.push(event);
      }
      const events = aggregateEvents(mapped)
        .filter(event => settings.crashOptIn || event.type !== 'crash');
      if (events.length === 0) {
        this.tailer.commit(nextCursor);
        this.lastFlushAt = this.now();
        return { sent: 0, skipped: 'empty' };
      }

      const cursor = this.tailer.current();
      const batchId = deterministicBatchId(cursor.file, cursor.offset, lines.length);
      const identity = await this.ensureIdentity();
      const payload = {
        schemaVersion: 1,
        batchId,
        clientId: identity.clientId,
        sentAt: new Date().toISOString(),
        events,
      };

      let result = await this.post('/api/v1/public/client/telemetry', payload, identity.ingestToken);
      if (result.status === 401) {
        // token 失效 ⇒ 重新 hello 后重试一次
        const fresh = await this.hello(identity);
        result = await this.post('/api/v1/public/client/telemetry', payload, fresh.ingestToken);
      }
      if (!result.ok) {
        this.lastError = `HTTP ${result.status}: ${result.error || ''}`.slice(0, 300);
        throw new Error(this.lastError);
      }

      this.tailer.commit(nextCursor);
      this.lastFlushAt = this.now();
      this.lastError = null;
      return { sent: events.length };
    } finally {
      this.flushing = false;
    }
  }

  private async sendHeartbeat(): Promise<void> {
    const identity = await this.ensureIdentity();
    const payload = {
      schemaVersion: 1,
      // 心跳没有游标推进 ⇒ 用随机 batchId（否则同一游标会永远被判重复）
      batchId: randomUUID(),
      clientId: identity.clientId,
      sentAt: new Date().toISOString(),
      events: [ this.heartbeatEvent() ],
    };
    let result = await this.post('/api/v1/public/client/telemetry', payload, identity.ingestToken);
    if (result.status === 401) {
      const fresh = await this.hello(identity);
      result = await this.post('/api/v1/public/client/telemetry', payload, fresh.ingestToken);
    }
    if (!result.ok) {
      this.lastError = `HTTP ${result.status}: ${result.error || ''}`.slice(0, 300);
      throw new Error(this.lastError);
    }
  }

  private heartbeatEvent(): TelemetryEvent {
    const app = appInfo();
    return {
      type: 'heartbeat',
      occurredAt: new Date().toISOString(),
      payload: { appVersion: app.version, platform: app.platform, arch: app.arch },
    };
  }

  private async ensureIdentity(): Promise<TelemetryIdentity> {
    const identity = loadIdentity();
    if (identity.ingestToken) return identity;
    return this.hello(identity);
  }

  private async hello(identity: TelemetryIdentity): Promise<TelemetryIdentity> {
    const app = appInfo();
    const result = await this.post('/api/v1/public/client/hello', {
      clientId: identity.clientId,
      app: {
        version: app.version,
        platform: app.platform,
        arch: app.arch,
      },
    });
    if (!result.ok || !result.data || typeof result.data !== 'object') {
      throw new Error(`hello failed: HTTP ${result.status}`);
    }
    const token = String((result.data as Record<string, unknown>).ingestToken || '');
    if (!token) throw new Error('hello returned no ingestToken');
    identity.ingestToken = token;
    saveIdentity(identity);
    return identity;
  }

  private async post(path: string, body: unknown, token?: string): Promise<{
    ok: boolean;
    status: number;
    data?: unknown;
    error?: string;
  }> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      const envelope = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
      const ok = response.ok && (envelope.status === 0 || envelope.status === undefined);
      return {
        ok,
        status: response.status,
        data: envelope.data,
        error: String(envelope.msg || envelope.message || ''),
      };
    } catch (err) {
      return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

let singleton: TelemetryUploader | null = null;

export function startTelemetryUploader(options?: UploaderOptions): TelemetryUploader {
  if (!singleton) singleton = new TelemetryUploader(options);
  singleton.start();
  return singleton;
}

export function getTelemetryUploader(): TelemetryUploader | null {
  return singleton;
}

export function flushTelemetryNow(): Promise<FlushResult> {
  if (!singleton) singleton = new TelemetryUploader();
  return singleton.flushNow(true);
}

/** 测试：重置单例。 */
export function _resetTelemetryUploaderForTests(): void {
  if (singleton) singleton.stop();
  singleton = null;
}

