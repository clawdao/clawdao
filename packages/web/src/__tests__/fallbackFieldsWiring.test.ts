/**
 * fallbackFieldsWiring.test.ts — 兜底字段必须**端到端接通**
 *
 * v1.0.33 / plan 052 B-6 / plan 053 C-7（L2 判据）
 *
 * ⚠️ 这条守卫防的是本轮真实踩到的一类缺陷：
 * 「**只建列不映射** = 看起来做了，功能是空的」。
 *
 * 实测经过（2026-10-11 实施期自查发现）：
 *   · 第一版只加了 SQLite 迁移（列存在 ✓）
 *   · 但 `EmployeeRecord` 没声明这两列 ⇒ `sqlx::FromRow` 不映射
 *   · Rust command 的 From impl 也没带 ⇒ 前端 `employee.isFallback` 恒 undefined
 *   ⇒ plan 053 的 L2 层判据永远读不到真值，而**所有测试都是绿的**
 *
 * 所以守卫不能只测「列存在」，必须逐层钉住映射链。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), 'utf-8');

/**
 * ⭐ 读共享 schema（`packages/clawdao/migrations/*.sql`）—— **唯一**的事实来源
 *   （plan 076 W6：Rust 的 `database/migrations.rs` 已整族退役）。
 *   ⇒ `num` = 文件编号（= **应用顺序**，sidecar 按文件名排序执行）。
 */
const readMigrations = () => {
  const dir = resolve(__dirname, '../../../../packages/clawdao/migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({
      file,
      num: Number(file.slice(0, 3)),
      sql: readFileSync(resolve(dir, file), 'utf-8'),
    }));
};

// ⭐ plan 076 S1.3：Rust 树随 Tauri 壳留在 `apps/desktop/src-tauri/`，
//   前端搬到 `packages/web/` ⇒ 从 `packages/web/src/__tests__` 上溯 4 级到仓库根。
// ⭐⭐ 2026-10-22 / plan 076 W6（底座退役第二批）：Rust 的
//   `database/employee_repo.rs` 已**整体退役**（CRUD 随命令迁到 sidecar ⇒ 零外部引用）
//   ⇒ 这条守卫的 ① ② ③ ⑦ **原来查的 Rust 文件已经不存在** ⇒ ENOENT。
//   ⇒ **权威实现现在是 sidecar**（`packages/clawdao/src/server/commands/employee.ts`）
//   ⇒ 断言全部改查它（守卫的**意图**不变：兜底字段端到端接通）。
const CMD_IMPL = read('../../../../packages/clawdao/src/server/commands/employee.ts');
// ⭐⭐ 2026-10-22 / plan 076 W6：员工命令**已迁进 sidecar**
//   （`packages/clawdao/src/server/commands/employee.ts`）⇒ 这条守卫的
//   ④⑤⑥ 必须跟着实现**搬家**，否则守卫会「因为文件没了」而失败
//   （本轮真的发生了 ⇒ ENOENT）。
//   ⇒ 守卫的**意图**（兜底字段端到端接通）必须保持；
//     ① ② ③ ⑦ ⑧ 查的仍是 Rust 的 **DB 层**（那边没搬）⇒ 不动。
const CMD = read('../../../../packages/clawdao/src/server/commands/employee.ts');

describe('兜底字段端到端接通（不是「只建列」）', () => {
  it('① ⭐⭐ EmployeeRecord 必须声明两列（否则 FromRow 不映射，前端恒 undefined）', () => {
    // 只看 EmployeeRecord 的定义块，不是整个文件
    // ⭐ sidecar 版：入参接口声明 `isFallback?` / `toolAccess?`（可选 ⇒ 缺省走 DB 默认）
    expect(CMD_IMPL).toMatch(/isFallback\?: boolean \| null;/);
    expect(CMD_IMPL).toMatch(/toolAccess\?: string \| null;/);
    // ⭐ 响应侧也要声明（否则前端读不到真值）
    expect(CMD_IMPL).toMatch(/isFallback: boolean \| null;/);
    expect(CMD_IMPL).toMatch(/toolAccess: string \| null;/);
  });

  it('② ⭐⭐ INSERT 必须写这两列', () => {
    // ⭐ sidecar 版：列清单里必须含这两列
    const cols = CMD_IMPL.indexOf("'is_fallback', 'tool_access'");
    expect(cols, 'INSERT 的列清单必须含 is_fallback / tool_access').toBeGreaterThan(-1);
    // ⚠️ 2026-10-12 修正（仍然成立）：直接绑 null 会撞 NOT NULL 约束
    //   （用户实测 `NOT NULL constraint failed: employees.is_fallback`）
    //   ⇒ 写入边界**必须兜默认值**。判据是「必须兜默认」而不是「绑了就行」。
    // ⭐⭐⭐ 必须**锚定到写入值的那一段**（不能全文件 `toMatch`）——
    //   ⭐ ABAB 实测：全文件匹配 `/\? 'readwrite'/` 时，**别处**（行映射里）
    //   也有 `'readwrite'` ⇒ 把 INSERT 的默认值改错**照样全绿** ⇒ 这条断言**没有牙齿**。
    //   ⇒ 改成「切出 `is_fallback:` 那一段的窗口」再断言。
    const vStart = CMD_IMPL.indexOf('is_fallback:');
    expect(vStart, '没找到写入值的 is_fallback 段').toBeGreaterThan(-1);
    const vBlock = CMD_IMPL.slice(vStart, vStart + 600);
    expect(vBlock, 'is_fallback 缺省必须兜 0（NOT NULL 列）').toMatch(
      /input\.isFallback === undefined \|\| input\.isFallback === null\s*\?\s*0/,
    );
    expect(vBlock, 'tool_access 缺省必须兜 readwrite（NOT NULL 列）').toMatch(
      /input\.toolAccess === undefined \|\| input\.toolAccess === null\s*\?\s*'readwrite'/,
    );
  });

  it('③ ⭐⭐ UPDATE 必须写这两列（否则编辑员工会静默清空）', () => {
    const start = CMD_IMPL.indexOf('UPDATE employees SET');
    expect(start, '没找到 UPDATE employees SET').toBeGreaterThan(-1);
    const upd = CMD_IMPL.slice(start, start + 2000);
    expect(upd).toMatch(/is_fallback = \?/);
    expect(upd).toMatch(/tool_access = \?/);
  });

  it('④ ⭐⭐ CreateEmployeeInput / UpdateEmployeeInput / Response 三处都要有', () => {
    // ⭐ sidecar 版：`CreateEmployeeInput` 声明一次，`UpdateEmployeeInput`
    //   **继承**它（`extends Partial<CreateEmployeeInput>`），
    //   `EmployeeResponse` 再声明一次 ⇒ 共 2 处显式声明 + 1 处继承。
    const hits = CMD.match(/isFallback\??:/g) ?? [];
    expect(hits.length, 'Create/Update/Response 三处都要有 isFallback').toBeGreaterThanOrEqual(2);
    const toolHits = CMD.match(/toolAccess\??:/g) ?? [];
    expect(toolHits.length, 'Create/Update/Response 三处都要有 toolAccess').toBeGreaterThanOrEqual(2);
    // ⭐ Update 侧靠**继承**拿到这两个字段（不是「漏声明」）
    expect(CMD).toMatch(/interface UpdateEmployeeInput extends Partial<CreateEmployeeInput>/);
  });

  it('⑤ ⭐⭐ 行 → Response 的映射必须带上这两列（否则前端拿不到真值）', () => {
    // ⭐ sidecar 版：DB 行是 snake_case，映射到响应的 camelCase
    const i = CMD.indexOf('isFallback: optBool(');
    expect(i, '行→响应映射里必须有 isFallback').toBeGreaterThan(-1);
    const block = CMD.slice(i - 400, i + 400);
    expect(block).toMatch(/isFallback:\s*optBool\(r\.is_fallback\)/);
    expect(block).toMatch(/toolAccess:\s*opt\(r\.tool_access\)/);
  });

  it('⑥ ⭐⭐ UPDATE 的合并必须对空串做过滤（否则用户设的 "" 被旧值吞掉）', () => {
    // ⭐ sidecar 版：`toolAccess` 为空串时**不写**（保留旧值）
    expect(CMD).toMatch(/input\.toolAccess === undefined \|\| input\.toolAccess === null \|\| input\.toolAccess === ''/);
  });

  it('⑦ list_employees 用 SELECT *，FromRow 自动覆盖新列', () => {
    // ⭐ sidecar 版：list 仍是 `SELECT *`（⇒ 新列自动被带出来）
    expect(CMD_IMPL).toMatch(/SELECT \* FROM employees/);
  });

  it('⑧ ⭐ 迁移必须在 v2.4 之后（前面有 INSERT ... SELECT * 位置映射会写错列）', () => {
    // ⭐⭐ 2026-10-22 / plan 076 W6：Rust 的 `database/migrations.rs` 已**整族退役**
    //   ⇒ schema 的唯一事实来源现在是 `packages/clawdao/migrations/*.sql`
    //   ⇒ 这条守卫改查那批 `.sql`（**按文件编号排序 = 应用顺序**）。
    //   ⇒ 守卫的**意图不变**：`is_fallback` 必须在 `employees_new` 重建**之后**加 ——
    //   否则重建时那句 `INSERT ... SELECT *` 会按**位置**写错列。
    const migrations = readMigrations();
    const numOf = (needle: string) => {
      const hit = migrations.find((m) => m.sql.includes(needle));
      expect(hit, `共享 schema 里找不到「${needle}」⇒ 迁移被删了？`).toBeDefined();
      return hit!.num;
    };

    const rebuild = numOf('INSERT INTO employees_new SELECT * FROM employees');
    const fallback = numOf('ADD COLUMN is_fallback');
    const rename = numOf('RENAME TO employees');

    expect(
      rebuild,
      'is_fallback 迁移必须在 employees_new 重建之后，否则 INSERT...SELECT * 会按位置写错列',
    ).toBeLessThan(fallback);
    // 且重建语句必须早于它
    expect(rebuild).toBeLessThan(fallback);
    // 重建的收尾（RENAME 回 employees）也必须在 is_fallback 之前
    expect(rename).toBeLessThan(fallback);
  });
});

describe('前端：转换层必须透传（决策已反转）', () => {
  const MAP = read('../services/characterEmployee.ts');

  it('⑨ ⭐⭐ card→update 必须透传这两个字段', () => {
    // ⚠️ 2026-10-11 决策**反转**：上一版这里断言「不该透传」，
    //    理由是「它们是员工属性、不该由角色卡改」。
    //    但实施 UI 时发现用户**确实要在这里改**（兜底员工是 L2 判据），
    //    不传 ⇒ UI 改了保存不生效，而 Rust update 是全字段覆盖
    //    ⇒ 表现成「UI 显示变了、存下去没了」，比不提供入口更难排查。
    const i = MAP.indexOf('export function characterCardToUpdateInput');
    expect(i).toBeGreaterThan(-1);
    const end = MAP.indexOf('export function', i + 10);
    const block = MAP.slice(i, end === -1 ? undefined : end);
    expect(block, 'Update 侧漏传 ⇒ 用户改完保存会静默清空')
      .toMatch(/isFallback: card\.isFallback/);
    expect(block).toMatch(/toolAccess: card\.toolAccess/);
  });

  it('⑩ ⭐⭐ 必须留下「为什么反转」的决策记录，否则下一个人会改回去', () => {
    const i = MAP.indexOf('export function characterCardToUpdateInput');
    const block = MAP.slice(i);
    expect(block, '缺决策记录 ⇒ 这个字段迟早被当成「多余」删掉')
      .toMatch(/决策反转|B-6/);
    expect(block).toMatch(/全字段覆盖/);
  });
});
