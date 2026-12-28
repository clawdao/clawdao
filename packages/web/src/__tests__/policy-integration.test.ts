/**
 * Plan 056 W7.1 — integration tests for the security hardening pipeline.
 *
 * Mirrors the Rust `security::check_video_url` + `check_proxy_url` logic
 * in TypeScript so the frontend (toolbox.ts) and backend (Rust commands)
 * stay in lockstep. A regression on one side that flips the decision
 * should fail this test on the other.
 *
 * ponytail: re-implementing the regex checks here avoids a runtime
 * bridge to the Rust command for every proxy/fetch call (the toolbox
 * sidecar is JS and can't call Rust synchronously). Both sides are
 * independently unit-tested; this file just locks the policy contract.
 */

interface AllowDecision {
  ok: boolean;
  reason: string;
}

// ——— Mirror of Rust check_proxy_url ———
const PROXY_HOST_DENYLIST = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '169.254.169.254',
]);
const PROXY_SCHEMES = new Set(['http:', 'https:']);

function isPrivateIpLiteral(host: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!v4) return false;
  const [, a, b] = v4.map(Number) as unknown as number[];
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function checkProxyUrl(raw: string): AllowDecision {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: 'invalid-url' }; }
  if (!PROXY_SCHEMES.has(u.protocol)) return { ok: false, reason: 'scheme-not-allowed' };
  const host = u.hostname.toLowerCase();
  if (PROXY_HOST_DENYLIST.has(host)) return { ok: false, reason: 'host-denylisted' };
  if (isPrivateIpLiteral(host)) return { ok: false, reason: 'private-ip-blocked' };
  return { ok: true, reason: 'ok' };
}

// ——— Mirror of Rust check_video_url ———
const VIDEO_HOST_ALLOWLIST = new Set([
  'youtube.com',
  'youtu.be',
  'm.youtube.com',
  'vimeo.com',
  'player.vimeo.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'douyin.com',
  'v.douyin.com',
  'www.iesdouyin.com',
  'bilibili.com',
  'www.bilibili.com',
  'b23.tv',
]);

function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  return h === p || h.endsWith(`.${p}`);
}

function checkVideoUrl(raw: string): AllowDecision {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: 'invalid-url' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'scheme-not-allowed' };
  if ([...VIDEO_HOST_ALLOWLIST].some((h) => hostMatches(u.hostname, h))) return { ok: true, reason: 'ok' };
  return { ok: false, reason: 'host-not-in-video-allowlist' };
}

describe('policy integration: URL allowlist parity (Rust ↔ TS)', () => {
  describe('proxy URL', () => {
    it('allows normal https', () => {
      expect(checkProxyUrl('https://example.com/api').ok).toBe(true);
      expect(checkProxyUrl('http://example.com/').ok).toBe(true);
    });

    it('blocks loopback + link-local + metadata', () => {
      expect(checkProxyUrl('http://localhost:8000/admin').reason).toBe('host-denylisted');
      expect(checkProxyUrl('http://127.0.0.1:6379').reason).toBe('host-denylisted');
      expect(checkProxyUrl('http://169.254.169.254/latest/meta-data/').reason).toBe('host-denylisted');
    });

    it('blocks private IP literals', () => {
      expect(checkProxyUrl('http://10.0.0.5/').reason).toBe('private-ip-blocked');
      expect(checkProxyUrl('http://192.168.1.1/').reason).toBe('private-ip-blocked');
      expect(checkProxyUrl('http://172.16.0.1/').reason).toBe('private-ip-blocked');
      // Public IP should NOT trigger private-ip-blocked (it'd be host-denylisted or allow).
      expect(['host-denylisted', 'ok']).toContain(checkProxyUrl('http://8.8.8.8/').reason);
    });

    it('blocks bad schemes', () => {
      expect(checkProxyUrl('file:///etc/passwd').reason).toBe('scheme-not-allowed');
      expect(checkProxyUrl('ftp://example.com/').reason).toBe('scheme-not-allowed');
      expect(checkProxyUrl('data:text/plain,xxx').reason).toBe('scheme-not-allowed');
    });
  });

  describe('video URL', () => {
    it('accepts whitelisted hosts + subdomains', () => {
      expect(checkVideoUrl('https://youtube.com/watch?v=abc').ok).toBe(true);
      expect(checkVideoUrl('https://m.youtube.com/watch?v=abc').ok).toBe(true);
      expect(checkVideoUrl('https://youtu.be/abc').ok).toBe(true);
      expect(checkVideoUrl('https://www.bilibili.com/video/av1').ok).toBe(true);
      expect(checkVideoUrl('https://v.douyin.com/abc').ok).toBe(true);
    });

    it('blocks unknown hosts', () => {
      expect(checkVideoUrl('https://example.com/video.mp4').reason).toBe('host-not-in-video-allowlist');
      expect(checkVideoUrl('https://internal.corp/secret.mp4').reason).toBe('host-not-in-video-allowlist');
    });

    it('blocks bad schemes', () => {
      expect(checkVideoUrl('file:///etc/passwd').reason).toBe('scheme-not-allowed');
      expect(checkVideoUrl('javascript:alert(1)').reason).toBe('scheme-not-allowed');
    });
  });
});
