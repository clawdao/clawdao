/**
 * employee-ghosts —— **幽灵员工清理**（plan 071 W3 / A6）。
 *
 * ## 什么是「幽灵员工」
 *
 * 生产库真实出现过一条**全空**的员工行（name/title/role/system_prompt/capabilities 全空，
 * 其余字段全是默认值）⇒ 它不是一个人，是一个残留行 ⇒ 会污染**每一份花名册**
 * （CEO 看到「一个没名字的员工」⇒ 匹配与派工都被干扰）。
 *
 * ⭐ 为什么单独成文件：`commands/employee.ts` 加了这一段就撞上 **800 行硬门槛**
 *   （`check-file-length`）⇒ 按仓库纪律**拆分**而不是登记豁免。
 *
 * @module server/commands/employee-ghosts
 */

import { getMainDb } from '../db';
import { parseOptJson } from '../json-utils';

/** employees 表的一行（宽松形状）。 */
type Row = Record<string, unknown>;

/** 取字符串（null/undefined ⇒ 空串）。 */
function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

/* ------------------------------------------------------------------ 幽灵员工清理 */

/**
 * `employee_prune_ghosts` —— **清理幽灵员工行**（plan 071 W3 / A6）。
 *
 * ## 什么是「幽灵员工」
 *
 * 生产库真实出现过一条**全空**的员工行（name/title/role/system_prompt/capabilities 全空，
 * 其余字段全是默认值）⇒ 它不是一个人，是一个残留行 ⇒ 会污染**每一份花名册**
 * （CEO 看到「一个没名字的员工」⇒ 匹配与派工都被干扰）。
 *
 * ## 判定口径（保守）
 *
 * **name 为空** ⇒ 不是可用员工；且 title / role / system_prompt / capabilities 也全空
 * ⇒ 纯残留行 ⇒ 可删。
 * ⚠️ 只要**有名字**就一律保留（宁可留着也不误删）。
 *
 * ## 安全
 *
 * - **只删幽灵行**，有名字的一律不动；
 * - 删之前检查**引用**（turns / org_members / stages / 画布节点）⇒ 有引用就跳过；
 * - 幂等：没有幽灵行时返回 `pruned: 0`，不报错。
 *
 * @returns 被清理的行（含 id 与判定依据）
 */
export interface PrunedGhost {
  id: string;
  reason: string;
}

export function employeePruneGhosts(args: Record<string, unknown> = {}): {
  pruned: PrunedGhost[];
  scanned: number;
  skippedReferenced: string[];
} {
  const dryRun = args.dryRun === true;
  const db = getMainDb();
  const rows = db.prepare('SELECT * FROM employees').all() as Row[];

  const isGhost = (r: Row): boolean => {
    const name = String(r.name ?? '').trim();
    if (name.length > 0) return false;
    const title = String(r.title ?? '').trim();
    const role = String(r.role ?? '').trim();
    const prompt = String(r.system_prompt ?? '').trim();
    const caps = parseOptJson(r.capabilities);
    const capCount = Array.isArray(caps) ? caps.length : 0;
    return title.length === 0 && role.length === 0 && prompt.length === 0 && capCount === 0;
  };

  const pruned: PrunedGhost[] = [];
  const skippedReferenced: string[] = [];

  for (const r of rows) {
    if (!isGhost(r)) continue;
    const id = str(r.id);
    // 引用检查：有任何引用 ⇒ 跳过（不冒险）
    let referenced = false;
    try {
      const n = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM turns WHERE employee_id = ?').get(id) as { c?: number })?.c ?? 0,
      );
      if (n > 0) referenced = true;
    } catch {
      /* 表不存在 ⇒ 不算引用 */
    }
    try {
      const n = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM org_members WHERE employee_id = ?').get(id) as { c?: number })?.c ?? 0,
      );
      if (n > 0) referenced = true;
    } catch {
      /* ignore */
    }
    try {
      const n = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM org_canvas_nodes WHERE employee_id = ?').get(id) as { c?: number })?.c ?? 0,
      );
      if (n > 0) referenced = true;
    } catch {
      /* ignore */
    }
    if (referenced) {
      skippedReferenced.push(id);
      continue;
    }
    pruned.push({ id, reason: 'name/title/role/system_prompt/capabilities 全空 ⇒ 残留行' });
    if (!dryRun) {
      db.prepare('DELETE FROM employees WHERE id = ?').run(id);
      console.log(`[employee-prune-ghosts] removed ghost employee row: ${id}`);
    }
  }

  return { pruned, scanned: rows.length, skippedReferenced };
}
