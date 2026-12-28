/**
 * `src/server/session-open.ts` —— **会话文件的唯一打开方式**（plan 196 / P2-8）。
 *
 * ## 为什么不能直接写 `SessionManager.open(file)`
 *
 * pi-coding-agent **1.8.0 起的破坏性变更**（CHANGELOG「Breaking Changes」原文）：
 *
 * > `SessionManager.open(path)` without `sessionDir` now creates new sessions
 * > (`/new`, `/fork`, `/clone`) in the default directory of the session's cwd
 * > instead of the opened file's folder. Pass the folder as `sessionDir` to keep
 * > the old behavior.
 *
 * 落到 ClawDao 上就是一条**静默的会话丢失**：
 *
 * | | ≤1.7.x | ≥1.8.0（不传 sessionDir） |
 * |---|---|---|
 * | 分叉文件落点 | 被打开文件所在文件夹（`~/ClawDao/sessions/ceo/`） | session header 里 `cwd` 的默认目录（`~/.pi/agent/sessions/--<encoded-cwd>--`） |
 * | `forkSession()` 返回的 key | `getSessionFile(key)` 能找到 | **找不到** ⇒ 前端拿到一个「看起来成功」的 key，点进去 404 |
 *
 * 而 ClawDao 的会话 id / 文件映射是**自己**管的（`session-identity.ts` /
 * `session-file.ts`），只认 `~/ClawDao/sessions/**`。
 *
 * ⇒ 统一走这里：把**被打开文件所在目录**显式传成 `sessionDir`
 *   （= ≤1.7.x 的「derives from file's parent」语义，逐字等价）。
 *
 * ## 单一机制
 *
 * 全仓**只有**这一个地方调 `SessionManager.open`（守卫见
 * `__tests__/session-open.test.ts`：剥注释后扫 `src/server/**`，出现第二个
 * `SessionManager.open(` 调用点即红）。这样下一次上游再改语义时，只有一处要修。
 *
 * @module server/session-open
 */
import { dirname } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

/**
 * 打开一个**已存在（或即将由调用方先写好 header）**的会话文件。
 *
 * @param file 会话文件绝对路径
 * @returns SDK 的 `SessionManager`（`sessionDir` = 该文件所在目录）
 */
export function openSessionFile(file: string): SessionManager {
  return SessionManager.open(file, dirname(file));
}
