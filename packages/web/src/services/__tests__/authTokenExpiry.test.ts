/**
 * `authTokenExpiry` —— ddn-hub 会话 token 的过期判定（纯函数）。
 *
 * ── 它在守什么 ────────────────────────────────────────────────────────────
 *
 * 真实现场（2026-11-13，用户实测）：
 *   账号中心显示「已连接 · 亿检智能体」，下面却是「余额读取失败：账号服务返回 401」。
 *   取证：本机 JWT 的 `exp` 早已到点（TTL 7 天），实打 `/api/v1/balance` 确实 401
 *   ⇒ **服务端是对的**，错的是客户端说「已连接」。
 *
 * ⇒ 判定口径必须**保守**：宁可漏判（让一个过期 1 秒的 token 还能用一次），
 * 也不能误判（把一个其实有效的凭证踢去重新登录）。
 *
 * ── 三条口径（与实现一一对应） ────────────────────────────────────────────
 *   ① token 为空                    ⇒ **不可用**
 *   ② 非 JWT（lims_ 等）/ 读不出 exp ⇒ **不可本地确认**（不判「可用」）
 *   ③ JWT 且读得出 exp             ⇒ `now >= exp` 即已过期
 *
 * ⭐ plan 141 口径分叉：v1.0.35 之前第②条是「读不出 exp 仍算可用」（保守不误判），
 *   那条口径是**为 JWT 定的**。客户端换上 `lims_` API 令牌后它没有 exp ⇒
 *   若仍「一律算可用」，本地判定就永远说「可用」，服务端提前吊销 / 密钥轮换
 *   一律看不见 ⇒ UI 一直写「已连接」。⇒ 现在按凭证结构分叉：只有 JWT（三段）
 *   才走本地 exp；非 JWT 一律交服务端 401 裁决（401 → 清会话，见 handleAuthFailure）。
 */
import { describe, it, expect } from 'vitest';
import {
  readJwtExpiryMs,
  isAuthTokenExpired,
  isSessionTokenUsable,
} from '../authTokenExpiry';

/** 造一个带 `exp` 的 JWT（三段 base64url，签名段随便填 —— 我们不验签，只读 payload）。 */
function makeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.c2ln`;
}

const NOW = Date.parse('2026-11-13T09:50:00.000Z');

describe('readJwtExpiryMs', () => {
  it('读得出 exp（秒 → 毫秒）', () => {
    const expSec = Math.floor(NOW / 1000) + 3600;
    expect(readJwtExpiryMs(makeJwt({ exp: expSec }))).toBe(expSec * 1000);
  });

  it('token 不是 JWT ⇒ null（读不出来 ≠ 已过期）', () => {
    expect(readJwtExpiryMs('token-abc')).toBeNull();
  });

  it('token 为空 ⇒ null', () => {
    expect(readJwtExpiryMs('')).toBeNull();
    expect(readJwtExpiryMs(null)).toBeNull();
    expect(readJwtExpiryMs(undefined)).toBeNull();
  });

  it('payload 不是合法 JSON ⇒ null（不许抛异常）', () => {
    expect(readJwtExpiryMs('aaa.!!!not-base64!!!.ccc')).toBeNull();
  });

  it('payload 里没有 exp ⇒ null', () => {
    expect(readJwtExpiryMs(makeJwt({ sub: 'u1' }))).toBeNull();
  });

  it('exp 不是数字 ⇒ null', () => {
    expect(readJwtExpiryMs(makeJwt({ exp: 'soon' }))).toBeNull();
  });
});

describe('isAuthTokenExpired', () => {
  it('exp 已过 ⇒ 已过期', () => {
    const expSec = Math.floor(NOW / 1000) - 60;
    expect(isAuthTokenExpired(makeJwt({ exp: expSec }), NOW)).toBe(true);
  });

  it('exp 未到 ⇒ 未过期', () => {
    const expSec = Math.floor(NOW / 1000) + 60;
    expect(isAuthTokenExpired(makeJwt({ exp: expSec }), NOW)).toBe(false);
  });

  it('⚠️ 读不出 exp ⇒ **不判定过期**（不误伤非 JWT 凭证）', () => {
    // 破坏①：把「读不出 ⇒ false」改成「读不出 ⇒ true」⇒ 本条会红。
    //   那会让所有非 JWT 凭证（如测试夹具的 'token-abc'）被踢去重新登录。
    expect(isAuthTokenExpired('token-abc', NOW)).toBe(false);
  });

  it('边界：now 恰好等于 exp ⇒ 已过期', () => {
    const expSec = Math.floor(NOW / 1000);
    expect(isAuthTokenExpired(makeJwt({ exp: expSec }), NOW)).toBe(true);
  });
});

describe('isSessionTokenUsable', () => {
  it('有效 token ⇒ 可用', () => {
    const expSec = Math.floor(NOW / 1000) + 3600;
    expect(isSessionTokenUsable(makeJwt({ exp: expSec }), NOW)).toBe(true);
  });

  it('过期 token ⇒ 不可用', () => {
    const expSec = Math.floor(NOW / 1000) - 3600;
    expect(isSessionTokenUsable(makeJwt({ exp: expSec }), NOW)).toBe(false);
  });

  it('空 token ⇒ 不可用（没凭证就没登录）', () => {
    expect(isSessionTokenUsable('', NOW)).toBe(false);
    expect(isSessionTokenUsable(null, NOW)).toBe(false);
    expect(isSessionTokenUsable(undefined, NOW)).toBe(false);
  });

  it('⭐ plan 141（T4）—— lims_ API 令牌：本地**不判可用**（口径分叉，交服务端 401）', () => {
    // 破坏①：把分叉删掉（退回「任何非空 token 都算可用」）⇒ 本条红。
    //   那会让换上 lims_ 的桌面端永远显示「已连接」，服务端吊销也看不见。
    expect(isSessionTokenUsable('lims_AbCdEf123456', NOW)).toBe(false);
  });

  it('⭐ plan 141（T4）—— 任何非 JWT（三段结构外）凭证一律不判可用', () => {
    expect(isSessionTokenUsable('token-abc', NOW)).toBe(false);
    expect(isSessionTokenUsable('cld_deviceTokenForm', NOW)).toBe(false);
  });

  it('⭐ plan 141（T4）—— JWT 分支逐字保留：能读 exp 的照旧判，读不出的仍保守「可用」', () => {
    // §6 风险「口径分叉而非替换」：JWT 那条路的语义一个字都不改。
    expect(isSessionTokenUsable(makeJwt({ exp: Math.floor(NOW / 1000) + 3600 }), NOW)).toBe(true);
    expect(isSessionTokenUsable(makeJwt({ exp: Math.floor(NOW / 1000) - 3600 }), NOW)).toBe(false);
    // 三段结构但 payload 畸形（读不出 exp）⇒ 仍是 JWT 分支 ⇒ 保守判可用（不误判）。
    expect(isSessionTokenUsable('aaa.!!!not-base64!!!.ccc', NOW)).toBe(true);
  });
});
