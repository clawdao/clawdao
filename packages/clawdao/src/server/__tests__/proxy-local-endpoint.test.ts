/**
 * 「本地端点」通道的判据测试 —— v1.0.34。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────────
 *
 * plan 076 W3/W4 把代理族从 Rust 迁到 sidecar 时，把 toolbox 那份 SSRF 判据
 * **逐字照搬**（loopback 全拒）⇒ 本地 ASR / 本地 TTS / 本地视频模型 / 项目
 * HTTP 协议**全部**报 `URL_NOT_ALLOWED: host-denylisted`
 * （2026-11-06 用户实测：麦克风一开就是这个错）。
 *
 * ⇒ v1.0.34 按用户拍板「标记式放行」开了**一个**口子：
 *   带 `localEndpoint` 标记 ⇒ **只**额外放行 loopback。
 *
 * ⭐ 这个测试守的**核心不变量**是「口子只开了一条缝」：
 *   ① 公网 URL 的判定**逐字不变**；
 *   ② 云元数据（169.254.169.254）**永远**拒绝（带标记也不行）；
 *   ③ 私网 LAN IP **永远**拒绝（带标记也不行）；
 *   ④ 非 http(s) scheme **永远**拒绝；
 *   ⑤ loopback **只有带标记**时才放行；
 *   ⑥ 放行要**留痕**（否则「这一刻防护是松的」完全不可见）。
 *
 * ⚠️ 这些断言是**安全边界**，不是「功能是否好使」——
 *   功能好坏由 web 侧的单测与真机验收负责。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { checkProxyUrl, isLoopbackHost, resolveProxyUrl } from '../routes/media';
import { proxyHttpRequest } from '../commands/proxy';
import { auditDir, auditRead } from '../audit-store';

/** 判据结果的 reason（`checkProxyUrl` 的失败分支）。 */
function reasonOf(raw: string, allowLoopback = false): string {
  const r = checkProxyUrl(raw, { allowLoopback });
  return r.ok ? 'ok' : r.reason;
}

describe('SSRF 判据 —— 默认路径（不带 localEndpoint 标记）', () => {
  test('G1 ⭐ 公网 URL 放行（判据与 plan 056 逐字一致）', () => {
    expect(reasonOf('https://api.openai.com/v1/chat/completions')).toBe('ok');
    expect(reasonOf('http://example.com/')).toBe('ok');
  });

  test('G2 ⭐ loopback 被拒（**默认**不开口子）', () => {
    expect(reasonOf('http://localhost:10095/asr')).toBe('host-denylisted');
    expect(reasonOf('http://127.0.0.1:10095/asr')).toBe('host-denylisted');
    expect(reasonOf('http://[::1]:10095/asr')).toBe('host-denylisted');
  });

  test('G3 ⭐ 云元数据被拒', () => {
    expect(reasonOf('http://169.254.169.254/latest/meta-data/')).toBe('host-denylisted');
  });

  test('G4 ⭐ 私网 LAN IP 被拒', () => {
    expect(reasonOf('http://10.0.0.5/')).toBe('private-ip-blocked');
    expect(reasonOf('http://192.168.1.1/')).toBe('private-ip-blocked');
    expect(reasonOf('http://172.16.0.1/')).toBe('private-ip-blocked');
    expect(reasonOf('http://100.64.0.1/')).toBe('private-ip-blocked');
  });

  test('G5 非 http(s) scheme 被拒', () => {
    expect(reasonOf('file:///etc/passwd')).toBe('scheme-not-allowed');
    expect(reasonOf('ftp://example.com/')).toBe('scheme-not-allowed');
  });

  test('G6 ⭐ IPv6 loopback 以前是**漏的**（WHATWG hostname 保留方括号）', () => {
    // 旧判据表里写的是 '::1' ⇒ `new URL('http://[::1]/').hostname` 是 '[::1]'
    // ⇒ 永远匹配不上 ⇒ IPv6 loopback 之前**根本没被拒**。
    expect(new URL('http://[::1]:10095/').hostname).toBe('[::1]');
    expect(reasonOf('http://[::1]:10095/asr')).toBe('host-denylisted');
  });
});

describe('SSRF 判据 —— 带 localEndpoint 标记（口子只有一条缝）', () => {
  test('G7 ⭐ loopback 放行', () => {
    expect(reasonOf('http://127.0.0.1:10095/asr', true)).toBe('ok');
    expect(reasonOf('http://localhost:10095/asr', true)).toBe('ok');
    expect(reasonOf('http://[::1]:10095/asr', true)).toBe('ok');
  });

  test('G8 ⭐ 云元数据**依然**被拒（带标记也救不回来）', () => {
    expect(reasonOf('http://169.254.169.254/latest/meta-data/', true)).toBe('host-denylisted');
  });

  test('G9 ⭐ 私网 LAN IP **依然**被拒（带标记也救不回来）', () => {
    expect(reasonOf('http://10.0.0.5/', true)).toBe('private-ip-blocked');
    expect(reasonOf('http://192.168.1.1/', true)).toBe('private-ip-blocked');
    expect(reasonOf('http://172.16.0.1/', true)).toBe('private-ip-blocked');
    expect(reasonOf('http://127.0.0.53/', true)).toBe('private-ip-blocked');
  });

  test('G10 非 http(s) scheme **依然**被拒', () => {
    expect(reasonOf('file:///etc/passwd', true)).toBe('scheme-not-allowed');
  });

  test('G11 未指定地址 0.0.0.0 **依然**被拒（它不是「本机」）', () => {
    expect(reasonOf('http://0.0.0.0:8080/', true)).toBe('host-denylisted');
  });

  test('G12 ⭐ 公网 URL 的判定**逐字不变**（标记对它没有任何影响）', () => {
    expect(reasonOf('https://api.openai.com/v1/chat/completions', true)).toBe('ok');
    expect(reasonOf('http://169.254.169.254/', true)).toBe('host-denylisted');
  });
});

describe('resolveProxyUrl —— 判定 + 留痕', () => {
  let savedHome: string | undefined;

  beforeEach(() => {
    savedHome = process.env.CLAWDAO_CONFIG_HOME;
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-audit-localendpoint-'));
    process.env.CLAWDAO_CONFIG_HOME = dir;
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
    else process.env.CLAWDAO_CONFIG_HOME = savedHome;
    const dir = process.env.CLAWDAO_CONFIG_HOME;
    if (dir && dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true });
  });

  test('G13 ⭐ 放行 loopback 时**留痕**（audit 里能查到）', () => {
    const d = resolveProxyUrl('http://127.0.0.1:10095/asr', {
      allowLoopback: true,
      method: 'POST',
    });
    expect(d.ok).toBe(true);
    expect(d.bypassed).toBe(true);

    const events = auditRead(30, 500);
    const bypass = events.find((e) => e.kind === 'proxy_url_bypass');
    expect(bypass).toBeTruthy();
    expect(bypass!.target).toContain('127.0.0.1:10095');
  });

  test('G14 非 loopback 放行**不留痕**（bypassed=false）', () => {
    const d = resolveProxyUrl('https://api.openai.com/v1/x', { allowLoopback: true });
    expect(d.ok).toBe(true);
    expect(d.bypassed).toBe(false);
    // ⭐ 没有放行 loopback ⇒ **不应该**产生任何审计文件。
    //    （`auditRead` 在目录不存在时会抛 ⇒ 这里先判存在性。）
    expect(existsSync(auditDir())).toBe(false);
  });

  test('G15 被拒时**不留痕**（拒绝不是 bypass）', () => {
    const d = resolveProxyUrl('http://127.0.0.1:10095/asr');
    expect(d.ok).toBe(false);
    expect(d.reason).toBe('host-denylisted');
    expect(d.bypassed).toBe(false);
  });
});

describe('命令层 —— proxy_http_request 的标记透传', () => {
  test('G16 ⭐ 不带标记 ⇒ loopback 被拒（错误里带 URL_NOT_ALLOWED）', async () => {
    let msg = '';
    try {
      await proxyHttpRequest({ req: { url: 'http://127.0.0.1:10095/asr', method: 'POST' } });
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toContain('URL_NOT_ALLOWED');
  });

  test('G17 ⭐ 带标记 ⇒ **不再**被 URL_NOT_ALLOWED 拦（会去真连 ⇒ 连接失败是预期的）', async () => {
    let msg = '';
    try {
      await proxyHttpRequest({
        req: { url: 'http://127.0.0.1:1/asr', method: 'POST', localEndpoint: true },
      });
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).not.toContain('URL_NOT_ALLOWED');
  });

  test('G18 ⭐ 带标记 ⇒ 云元数据**仍然**被拒（命令层同样守得住）', async () => {
    let msg = '';
    try {
      await proxyHttpRequest({
        req: {
          url: 'http://169.254.169.254/latest/meta-data/',
          method: 'POST',
          localEndpoint: true,
        },
      });
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toContain('URL_NOT_ALLOWED');
  });
});

describe('isLoopbackHost —— 与判据同源', () => {
  test('G19 认得三种写法（含 IPv6 方括号）', () => {
    expect(isLoopbackHost('http://127.0.0.1:1/')).toBe(true);
    expect(isLoopbackHost('http://localhost:1/')).toBe(true);
    expect(isLoopbackHost('http://[::1]:1/')).toBe(true);
    expect(isLoopbackHost('https://example.com/')).toBe(false);
    expect(isLoopbackHost('not a url')).toBe(false);
  });
});
