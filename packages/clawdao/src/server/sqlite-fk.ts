/**
 * `src/sqlite-fk.ts` —— ⭐ **临时关掉外键检查**（与 Rust 侧对齐）。
 *
 * ## 为什么需要它
 *
 * sidecar 的主库开了 `PRAGMA foreign_keys = ON`（见 `schema.ts`
 * 的 `openClawdaoDb`）；而 **Rust 的 sqlx 默认不开外键** ——
 * `goal_store.rs` 里写得很直白：
 *
 * > 「清除 goal，连带清除 deferral 标记（§4.2 ON DELETE CASCADE 的显式实现，
 * >   **sqlx 默认不开外键**，所以这里手动删）」
 *
 * ⇒ 两边的外键语义**本来就不一样**，照抄 Rust 的业务逻辑时必须显式对齐，
 *   否则浏览器形态会撞上一堆桌面端**不会**发生的错误：
 *
 * | 写入 | 外键 | 开着外键的后果 | Rust 侧 |
 * |---|---|---|---|
 * | `goal_continuation_deferrals` | → `session_goals(session_id)` | 给**还没建目标**的 session 打延迟标记 ⇒ `FOREIGN KEY constraint failed` | 允许（无外键） |
 * | `orchestration_strategies` | → `session_goals(session_id)` | ⚠️ 前端传的 `goalId` 是 `goal.goalId`（UUID），**不是** `session_id` ⇒ 必然违约 | 允许（无外键） |
 * | `DELETE FROM session_goals` | 被 `orchestration_strategies` 引用（NO ACTION） | 删目标时被**反向**卡住 ⇒ 清目标直接失败 | 允许（留孤儿行） |
 *
 * ## 怎么做
 *
 * `node:sqlite` 是**同步单连接** ⇒ 在同步函数里临时切换 pragma 是安全的
 * （不存在「切了一半被别的语句看到」的中间态）。
 * ⚠️ `PRAGMA foreign_keys` 在**事务内**是 no-op ⇒ 这里不要包事务。
 */

import { getMainDb } from './db';

/**
 * 在**关闭外键检查**的前提下执行一段同步逻辑，执行完（无论成败）恢复开启。
 *
 * ⭐ 只给「Rust 侧同样不校验外键」的那几张表用 ——
 *   别的族（员工 / 组织 / 记忆…）的外键是**真实约束**，别乱关。
 */
export function withoutForeignKeys<T>(fn: () => T): T {
  const db = getMainDb();
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    return fn();
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}
