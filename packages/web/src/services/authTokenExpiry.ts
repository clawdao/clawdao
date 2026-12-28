/**
 * services/authTokenExpiry.ts —— ddn-hub 会话 token 的**过期判定**（纯函数）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 *
 * 真实现场（2026-11-13，用户实测）：
 *   账号中心顶部显示「已连接 · 亿检智能体」，下面却是
 *   「余额读取失败：账号服务返回 401」。
 *
 * 取证结论：
 *   · 本机 `store.bin` 里的 JWT：`exp = 2026-11-13T01:59:34Z`，TTL 正好 7 天
 *     ⇒ **已过期 7.9 小时**；
 *   · 用这个 token 实打 `GET /api/v1/balance` ⇒
 *     **401 `Invalid or expired credentials for the ddn-hub gateway.`**
 *     ⇒ **服务端返回 401 是完全正确的**；
 *   · 而 `useDdnHubAccountSession` 的 `loggedIn` 当时是
 *     `Boolean(session)` —— **只看会话在不在，不看凭证还有效没有**
 *     ⇒ 界面在说「已连接」，而凭证已经死了。
 *
 * ⇒ 这就是**状态脱节**：界面状态与实际凭证有效性各说各话。
 *
 * ── 为什么放在这里（独立纯函数） ────────────────────────────────────────
 *
 * 「token 过期了没有」是**纯计算**（不需要网络、不需要 React、不碰 IO）
 * ⇒ 必须可以单独测、单独复用。
 * ⚠️ 刻意**不**塞进 `accountBridge`（那是 service，负责读写会话）
 *    或 hook（那是 React 状态容器）—— 那两处都不是纯计算的归宿。
 *
 * ── 判定口径（plan 141 分叉后） ──────────────────────────────────────────
 *
 * 1. **token 为空** ⇒ **不可用**（没凭证就没登录）。
 * 2. **非 JWT（`lims_` API 令牌 / `cld_` 设备令牌 / 任意三段结构外的串）**
 *    ⇒ **「不可本地确认」**：`isAuthTokenExpired` 仍返回 `false`（不谎称过期），
 *    但 `isSessionTokenUsable` 返回 `false`（不本地宣称「可用」）。
 *    ⭐ plan 141 —— 这条口径分叉是为 JWT 定的老口径的修正：
 *    `lims_` 没有 `exp`，若仍「读不出就当可用」，则服务端吊销 / 密钥轮换 /
 *    DAO 权限变更等服务端视角的失效，本地一律看不见 ⇒ UI 永远「已连接」
 *    （真实现场：账号中心「已连接 + 401」）。现在非 JWT 一律交服务端 401
 *    裁决（401 → `accountBridgeService.handleAuthFailure()` 清会话）。
 * 3. **JWT（三段 `a.b.c`）且能读出 `exp`** ⇒ `now >= exp` 即已过期。
 * 4. **JWT 结构但读不出 `exp`**（格式怪 / 没 exp 字段）
 *    ⇒ 保留 v1.0.35 老口径：不判定过期、判「可用」（宁可漏判不误判）。
 *    ⚠️ JWT 分支**逐字保留**（§6 风险「分叉而非替换」），只把非 JWT 拆出去。
 */

/** base64url → 字节数组。JWT 的三段都是 base64url（`-`/`_`，无 padding）。 */
function decodeBase64Url(segment: string): Uint8Array {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 读 JWT payload 里的 `exp`（毫秒时间戳）。
 *
 * @returns `null` —— token 不是 JWT / 格式不对 / 没有 `exp` / `exp` 不是数字
 *   （**「读不出来」≠「已过期」**，见文件头第 2 条口径）。
 */
export function readJwtExpiryMs(token: string | null | undefined): number | null {
  const raw = typeof token === 'string' ? token.trim() : '';
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1])));
    const exp = payload?.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
    return exp * 1000;
  } catch {
    // ⚠️ 解析失败 ⇒ 「读不出」⇒ 不判定过期（宁可漏判不误判）。
    return null;
  }
}

/**
 * token 是否**已过期**。
 *
 * ⚠️ 读不出 `exp` 时返回 `false`（**不判定为过期**）。
 */
export function isAuthTokenExpired(
  token: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const expiryMs = readJwtExpiryMs(token);
  if (expiryMs === null) return false;
  return nowMs >= expiryMs;
}

/**
 * 这个 token 现在**能不能用**（= 有凭证 + 本地可确认有效）。
 *
 * ⚠️ 与 `isAuthTokenExpired` 的区别：那个函数只回答「是否**已过期**」
 *（读不出 exp 一律答 false = 没证据说它过期）；本函数回答的是更强的
 *「能不能当它有效来用」—— 后者要求**本地有证据**。
 *
 * ⭐ plan 141 口径分叉（判据是**凭证结构**，不是前缀白名单）：
 * · JWT（三段 `a.b.c`）：走本地 `exp`（读得出就判，读不出就保守当可用）；
 * · 非 JWT（`lims_` / `cld_` / 任意非三段串）：本地没有 `exp` 可依 ⇒ 一律
 *   返回 `false`（「不可本地确认」），有效性以服务端 401 为准。
 *
 * 为什么按结构而非按 `lims_` 前缀：前缀白名单会随新凭证种类不断膨胀
 *（今天 lims_、明天 cld_、后天又一种），而「有没有 JWT 的三段结构」是
 * 一个稳定的、与具体凭证家族无关的分界。
 */
export function isSessionTokenUsable(
  token: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const raw = typeof token === 'string' ? token.trim() : '';
  if (!raw) return false;
  // ⭐ plan 141 —— 非 JWT（无三段结构）⇒ 本地不可确认 ⇒ 不判「可用」。
  if (raw.split('.').length !== 3) return false;
  return !isAuthTokenExpired(raw, nowMs);
}
