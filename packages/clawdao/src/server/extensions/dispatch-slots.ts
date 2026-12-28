/**
 * dispatch-slots.ts —— v1.0.37 / plan 147：**并发槽位记账**（可注入、可单测）。
 *
 * ## 为什么从 `dispatch-to-employee.ts` 抽出来
 *
 * ① 那个文件撞 **800 行硬门槛** ⇒ 抽职责而不是加豁免（仓内先例）；
 * ② ⭐⭐ **槽位语义必须能被行为级测试覆盖**：
 *   plan 147 的变异验证发现，「释放槽位」一旦退化成纯计数，
 *   源码形状守卫**照样绿** ⇒ 必须有行为级断言。
 *
 * ## 为什么槽位归属于**派工 id**（而不是纯计数）
 *
 * 取代会让某一单**提前**释放槽位（它马上要被停掉，不该再占并发额度），
 * 而它自己的 `onSettled` 之后**还会再释放一次**
 * ⇒ 纯计数会被**释放两次** ⇒ 别的在途单被「白吃」一个槽位
 * ⇒ 并发上限形同虚设（真机 2026-11-24 的教训：宁可账目精确，不要虚高）。
 *
 * ⇒ 槽位归属于**具体派工 id** ⇒ 释放是**幂等**的（释放两次 = 释放一次）。
 *
 * @module server/extensions/dispatch-slots
 */

/** 槽位表：员工 id → 占槽的派工 id 集合。 */
export type SlotTable = Map<string, Set<string>>;

/** 一个空的槽位表。 */
export function createSlotTable(): SlotTable {
  return new Map<string, Set<string>>();
}

/** 该员工当前占着槽位的单数。 */
export function inflightOf(table: SlotTable, employeeId: string): number {
  return table.get(employeeId)?.size ?? 0;
}

/** 占一个槽位（幂等：同一 dispatchId 重复占位不重复计数）。 */
export function acquireSlot(table: SlotTable, employeeId: string, dispatchId: string): void {
  let set = table.get(employeeId);
  if (!set) {
    set = new Set<string>();
    table.set(employeeId, set);
  }
  set.add(dispatchId);
}

/**
 * 释放一个槽位（**幂等**）。
 *
 * ⚠️ 提前释放 + 之后的正常释放 ⇒ 只减一次 ⇒ 别的在途单额度不受影响。
 */
export function releaseSlot(table: SlotTable, employeeId: string, dispatchId: string): void {
  const set = table.get(employeeId);
  if (!set) return;
  set.delete(dispatchId);
  if (set.size === 0) table.delete(employeeId);
}

/** 测试用：清空。 */
export function resetSlots(table: SlotTable): void {
  table.clear();
}
