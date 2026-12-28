import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getHealthStatus, runHealthChecks, startHealthChecks, stopHealthChecks } from '../check';

vi.mock('../../tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'db_ping') return null;
    if (cmd === 'gateway_status') return { status: 'running' };
    return null;
  }),
}));

describe('healthCheck', () => {
  beforeEach(() => {
    stopHealthChecks();
  });

  it('runs all health checks', async () => {
    const checks = await runHealthChecks();
    // v1.0.25 — only database + gateway
    expect(checks.length).toBe(2);
    expect(checks.find((c) => c.name === 'database')).toBeDefined();
    expect(checks.find((c) => c.name === 'gateway')).toBeDefined();
  });

  it('returns ok status when all checks pass', async () => {
    await runHealthChecks();
    const status = getHealthStatus();
    expect(status.level).toBe('ok');
  });

  it('startHealthChecks schedules periodic checks', async () => {
    startHealthChecks(50);
    await new Promise((r) => setTimeout(r, 100));
    const status = getHealthStatus();
    // v1.0.25 — only database + gateway
    expect(status.checks.length).toBe(2);
    stopHealthChecks();
  });

  it('uptime increases over time', async () => {
    await runHealthChecks();
    const s1 = getHealthStatus().uptimeMs;
    await new Promise((r) => setTimeout(r, 10));
    const s2 = getHealthStatus().uptimeMs;
    expect(s2).toBeGreaterThanOrEqual(s1);
  });
});
