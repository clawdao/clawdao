/**
 * services/pi/ceoSessionKey.ts — **兼容层（实现已迁走）**。
 *
 * ⭐ v1.0.32 / plan 070 W3 —— 本文件**不再持有任何实现**：
 * 规则已迁到 `services/session/sessionIdentity.ts`（前端侧的唯一来源），
 * 这里只做 **re-export** ⇒ 既有 import 路径**零破坏**，而「规则只有一份」成立。
 *
 * ## 为什么迁
 *
 * 原来这里是前端**唯一**理解「CEO 会话 key 有哪几种形态」的地方，
 * 但**别处**又各自拼 `clawdao:employee:<id>`（4 份副本）⇒ 规则散落 = 迟早漂移。
 * 真实代价已经付过一次：
 *
 * > ⚠️ 曾把冗余的 `ceo-` 前缀 strip 掉 ⇒ `clawdao:ceo:<ts>-<n>` 指向
 * > `sessions/ceo/<ts>-<n>.jsonl`（**不存在的文件**）⇒ `setSessionProject` /
 * > `fetchTokenUsage` / `fetchSessionContextWindow` / `hydrateSession` 全部 404
 * > ⇒ WKWebView 刷「The network connection was lost」，UI 静默无反应。
 *
 * ## 保持不变的契约
 *
 * - `CEO_SESSION_KEY` = `clawdao:employee:ceo`（后端 canonical 的**全局** CEO key）
 * - `LEGACY_CEO_SESSION_KEY` = `clawdao:ceo`（localStorage 迁移读一次）
 * - `toCeoSessionKey(id)` —— **幂等**；对已 canonical 的 key 原样返回。
 * - `isCeoSessionId(id)` —— 共享面板用它把 CEO 与员工会话区分开
 *   （盲目给员工 key 加 `clawdao:ceo:` 前缀 ⇒ token/产物查询打到错的命名空间）。
 */
export {
  CEO_SESSION_KEY,
  LEGACY_CEO_SESSION_KEY,
  toCeoSessionKey,
  isCeoSessionId,
} from '../session/sessionIdentity';
