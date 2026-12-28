import { describe, it, expect } from 'vitest';
import { parseAuthCallback, parseWebAuthCallback } from '../authCallback';

describe('parseAuthCallback', () => {
  it('parses a valid clawdao://auth/callback URL', () => {
    const parsed = parseAuthCallback(
      'clawdao://auth/callback?state=abc123&token=jwt.token.value',
    );
    expect(parsed).toEqual({ state: 'abc123', token: 'jwt.token.value' });
  });

  it('accepts query params in any order', () => {
    const parsed = parseAuthCallback(
      'clawdao://auth/callback?token=jwt.token.value&state=abc123',
    );
    expect(parsed).toEqual({ state: 'abc123', token: 'jwt.token.value' });
  });

  it('tolerates trailing slash in path', () => {
    const parsed = parseAuthCallback(
      'clawdao://auth/callback/?state=abc123&token=jwt.token.value',
    );
    expect(parsed).toEqual({ state: 'abc123', token: 'jwt.token.value' });
  });

  it('rejects non-clawdao schemes', () => {
    expect(parseAuthCallback('https://evil.com/callback?state=x&token=y')).toBeNull();
    expect(parseAuthCallback('ddn://auth/callback?state=x&token=y')).toBeNull();
  });

  it('rejects wrong hostname', () => {
    expect(parseAuthCallback('clawdao://login/callback?state=x&token=y')).toBeNull();
  });

  it('rejects wrong path', () => {
    expect(parseAuthCallback('clawdao://auth/logout?state=x&token=y')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/?state=x&token=y')).toBeNull();
  });

  it('rejects missing params', () => {
    expect(parseAuthCallback('clawdao://auth/callback?state=x')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/callback?token=y')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/callback')).toBeNull();
  });

  it('rejects empty params', () => {
    expect(parseAuthCallback('clawdao://auth/callback?state=&token=y')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/callback?state=x&token=')).toBeNull();
  });

  it('rejects oversize URL', () => {
    const huge = 'a'.repeat(3000);
    expect(parseAuthCallback(huge)).toBeNull();
  });

  it('rejects oversize token / state', () => {
    const hugeToken = 't'.repeat(2000);
    expect(
      parseAuthCallback(`clawdao://auth/callback?state=x&token=${hugeToken}`),
    ).toBeNull();
    const hugeState = 's'.repeat(500);
    expect(
      parseAuthCallback(`clawdao://auth/callback?state=${hugeState}&token=y`),
    ).toBeNull();
  });

  it('rejects control characters', () => {
    expect(parseAuthCallback('clawdao://auth/callback\n?state=x&token=y')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/callback?state=\r&token=y')).toBeNull();
    expect(parseAuthCallback('clawdao://auth/callback?state=x\0&token=y')).toBeNull();
  });

  // ⭐ plan 141（T5）—— 新协议：回调带 device_code（一次性授权凭据），
  //   浏览器会话 JWT 永不进桌面端。
  it('⭐ 解析 device_code 回调（新协议）', () => {
    const parsed = parseAuthCallback(
      'clawdao://auth/callback?state=abc123&device_code=dc-xyz',
    );
    expect(parsed).toEqual({ state: 'abc123', deviceCode: 'dc-xyz' });
  });

  it('⭐ device_code 与 token 都在时**优先 device_code**（新协议优先）', () => {
    const parsed = parseAuthCallback(
      'clawdao://auth/callback?state=abc123&token=jwt.token.value&device_code=dc-xyz',
    );
    expect(parsed).toEqual({ state: 'abc123', deviceCode: 'dc-xyz' });
  });

  it('⭐ 只有 state、两个凭证载体都没有 ⇒ 不是登录回调，拒绝', () => {
    expect(parseAuthCallback('clawdao://auth/callback?state=abc123')).toBeNull();
  });

  it('⭐ device_code 超长 ⇒ 拒绝（防止超大 payload 进来）', () => {
    const huge = 'd'.repeat(300);
    expect(
      parseAuthCallback(`clawdao://auth/callback?state=x&device_code=${huge}`),
    ).toBeNull();
  });

  it('rejects non-string / empty input', () => {
    expect(parseAuthCallback(undefined)).toBeNull();
    expect(parseAuthCallback(null)).toBeNull();
    expect(parseAuthCallback('')).toBeNull();
    expect(parseAuthCallback(42)).toBeNull();
    expect(parseAuthCallback({})).toBeNull();
  });

  it('rejects unparseable URL', () => {
    expect(parseAuthCallback('not a url')).toBeNull();
    expect(parseAuthCallback('clawdao://')).toBeNull();
  });
});

/**
 * ⭐⭐ web 形态（浏览器访问 :5291 / preview）的回跳解析。
 *
 * 浏览器里没有 deep-link、没有 loopback 端口 ⇒ 回调只能回到**当前 web 页面
 * 自身**：`http://localhost:5291/?state=…&device_code=…`（见
 * services/accountWebLogin 的 buildWebLoginUrl）。
 * 校验规则必须与 `parseAuthCallback` **同一条**（state + 至少一个凭证载体），
 * 否则两种形态的 CSRF 判定会漂移 ⇒ 同一份实现（parseCallbackParams）。
 */
describe('parseWebAuthCallback · ⭐ web 形态回跳', () => {
  it('⭐ 解析 http(s) 回跳（新协议 device_code）', () => {
    expect(
      parseWebAuthCallback('http://localhost:5291/?state=abc123&device_code=dc-xyz'),
    ).toEqual({ state: 'abc123', deviceCode: 'dc-xyz' });
  });

  it('⭐ 旧协议 token 也能解析（回调参数在根路径带 hash 也不影响）', () => {
    expect(
      parseWebAuthCallback('https://web.test/clawdao/?state=abc123&token=jwt.token.value#/'),
    ).toEqual({ state: 'abc123', token: 'jwt.token.value' });
  });

  it('⭐ 子路径部署：路径不做限制（web 产物用相对 base）', () => {
    expect(
      parseWebAuthCallback('http://localhost:6001/sub/app?state=abc&device_code=dc-1'),
    ).toEqual({ state: 'abc', deviceCode: 'dc-1' });
  });

  it('⭐ device_code 与 token 都在时优先 device_code（与桌面端同一口径）', () => {
    expect(
      parseWebAuthCallback('http://localhost:5291/?state=abc&token=t&device_code=dc-1'),
    ).toEqual({ state: 'abc', deviceCode: 'dc-1' });
  });

  it('⭐ 只认 http(s)：clawdao:// 或其它 scheme 交给桌面端那条路', () => {
    expect(
      parseWebAuthCallback('clawdao://auth/callback?state=x&device_code=y'),
    ).toBeNull();
    expect(parseWebAuthCallback('file:///index.html?state=x&device_code=y')).toBeNull();
  });

  it('⭐ 校验规则与桌面端完全一致：缺 state / 缺凭证 / 超长 / 控制字符一律拒绝', () => {
    expect(parseWebAuthCallback('http://localhost:5291/')).toBeNull();
    expect(parseWebAuthCallback('http://localhost:5291/?state=x')).toBeNull();
    expect(parseWebAuthCallback('http://localhost:5291/?device_code=y')).toBeNull();
    expect(parseWebAuthCallback('http://localhost:5291/?state=&device_code=y')).toBeNull();
    expect(
      parseWebAuthCallback(`http://localhost:5291/?state=${'s'.repeat(500)}&device_code=y`),
    ).toBeNull();
    expect(
      parseWebAuthCallback(`http://localhost:5291/?state=x&device_code=${'d'.repeat(300)}`),
    ).toBeNull();
    expect(parseWebAuthCallback('http://localhost:5291/?state=x&device_code=y\n')).toBeNull();
  });

  it('rejects non-string / empty input', () => {
    expect(parseWebAuthCallback(undefined)).toBeNull();
    expect(parseWebAuthCallback(null)).toBeNull();
    expect(parseWebAuthCallback('')).toBeNull();
    expect(parseWebAuthCallback({})).toBeNull();
    expect(parseWebAuthCallback('not a url')).toBeNull();
  });
});
