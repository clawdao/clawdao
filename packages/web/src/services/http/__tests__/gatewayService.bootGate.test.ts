/**
 * Regression lock for the 2026-09-12 packaged-build boot burst.
 *
 * `gateway_start` runs on a Rust background thread (so the GUI can come
 * up immediately), which means the renderer observes `starting` for a
 * second or two. `ensureGateway` used to sample that state once, wait
 * 500 ms, and return — callers then fired their request at a port that
 * wasn't bound yet. In the packaged build that produced six console
 * errors ("Could not connect to the server") on every launch:
 * `/api/active-sessions`, `/api/sessions`, `/model`, `/entries`,
 * `/token-count`. These two cases pin the fix: poll until running, and
 * gate `fetchWithAuth` on it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const STARTING = {
  status: 'starting',
  port: 5291,
  hostname: '127.0.0.1',
  pid: null,
  token: null,
  startedAt: null,
  error: null,
};
const RUNNING = { ...STARTING, status: 'running', token: 'tok' };

let timeline: string[];

beforeEach(() => {
  vi.resetModules();
  timeline = [];
  invoke.mockReset();
  globalThis.fetch = vi.fn(async (url: string) => {
    timeline.push(`fetch ${url}`);
    return new Response(JSON.stringify({ sessions: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('gatewayService boot race', () => {
  it('ensureGateway polls through `starting` until `running`', async () => {
    let calls = 0;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') {
        timeline.push('status');
        calls += 1;
        return calls >= 3 ? RUNNING : STARTING;
      }
      return null; // gateway_get_token / gateway_start
    });

    const { ensureGateway } = await import('../gatewayService');
    const info = await ensureGateway();

    expect(info.status).toBe('running');
    expect(timeline.filter((t) => t === 'status')).toHaveLength(3);
  });

  it('fetchWithAuth reaches the port only after the gateway is running', async () => {
    let calls = 0;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') {
        calls += 1;
        const label = calls >= 2 ? 'running' : 'starting';
        timeline.push(label);
        return calls >= 2 ? RUNNING : STARTING;
      }
      if (cmd === 'gateway_get_token') return 'tok';
      return null;
    });

    const { fetchWithAuth } = await import('../gatewayService');
    await fetchWithAuth('/api/sessions');

    const runningAt = timeline.indexOf('running');
    const fetchAt = timeline.findIndex((t) => t.startsWith('fetch'));
    expect(runningAt).toBeGreaterThan(-1);
    expect(fetchAt).toBeGreaterThan(runningAt);
  });
});
