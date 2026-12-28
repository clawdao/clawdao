/**
 * Health check (v1.0.25).
 * module bus / server_runtime checks removed in v1.0.25.
 *
 * 见 `docs/plans/v1/08-quality-observability.md` §v1.0.22。
 */
import { invoke } from '../tauri';

export type HealthLevel = 'ok' | 'degraded' | 'critical';

export interface HealthCheck {
  name: string;
  level: HealthLevel;
  message?: string;
  lastChecked: number;
}

export interface HealthStatus {
  level: HealthLevel;
  checks: HealthCheck[];
  /** Uptime in ms. */
  uptimeMs: number;
  timestamp: number;
}

const CHECK_INTERVAL_MS = 5 * 60 * 1000;  // 5 minutes
let _lastChecks: HealthCheck[] = [];
let _interval: ReturnType<typeof setInterval> | null = null;
const startTime = Date.now();

/**
 * Run all health checks once.
 */
export async function runHealthChecks(): Promise<HealthCheck[]> {
  const results = await Promise.all([
    checkDatabase(),
    checkGateway(),
  ]);
  // checkDiskSpace / checkMemoryUsage removed in v1.0.25 —
  // were never implemented after v1.0.22 health observability.
  // Reintroduce when corresponding Rust commands exist.

  const checks: HealthCheck[] = results;
  _lastChecks = checks;
  return checks;
}

async function checkDatabase(): Promise<HealthCheck> {
  try {
    await invoke('db_ping');
    return { name: 'database', level: 'ok', lastChecked: Date.now() };
  } catch (e) {
    return {
      name: 'database',
      level: 'critical',
      message: e instanceof Error ? e.message : String(e),
      lastChecked: Date.now(),
    };
  }
}

/**
 * Check the local gateway's health via the gateway_status command.
 * (v1.0.25 — replaced server_runtime check)
 */
async function checkGateway(): Promise<HealthCheck> {
  try {
    const info = await invoke('gateway_status');
    const level = (info as any)?.status === 'running' ? 'ok' : 'degraded';
    return {
      name: 'gateway',
      level,
      message: level === 'ok' ? undefined : `Status: ${(info as any)?.status ?? 'unknown'}`,
      lastChecked: Date.now(),
    };
  } catch (e) {
    return {
      name: 'gateway',
      level: 'degraded',
      message: e instanceof Error ? e.message : String(e),
      lastChecked: Date.now(),
    };
  }
}

/**
 * Get overall health status.
 * v1.0.25 — only database + gateway checks.
 */
export function getHealthStatus(): HealthStatus {
  const checks = _lastChecks.length > 0 ? _lastChecks : [];
  const worst = checks.reduce<HealthLevel>(
    (w, c) => (c.level === 'critical' ? 'critical' : c.level === 'degraded' && w !== 'critical' ? 'degraded' : w),
    'ok',
  );
  return {
    level: worst,
    checks,
    uptimeMs: Date.now() - startTime,
    timestamp: Date.now(),
  };
}

/**
 * Start periodic health checks.
 */
export function startHealthChecks(overrideIntervalMs?: number): void {
  if (_interval) return;
  const ms = overrideIntervalMs ?? CHECK_INTERVAL_MS;
  _interval = setInterval(() => {
    runHealthChecks().catch((e) =>
      console.error('[HealthCheck] Periodic check failed:', e)
    );
  }, ms);
}

/**
 * Stop periodic health checks.
 */
export function stopHealthChecks(): void {
  if (_interval) {
    clearInterval(_interval);
    _interval = null;
  }
}
