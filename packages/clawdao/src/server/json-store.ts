/**
 * `src/json-store.ts` —— **JSON 文件存储**（原子写 + 读时容错）。
 *
 * ## 为什么用 JSON 文件而不是数据库
 *
 * 这一批命令（模板 / 委派链 / 任务队列）**Rust 侧从来没有实现过**
 * ⇒ 对应的表**不存在**于共享 schema 里。
 *
 * ⭐ 而共享 schema 是**一份手写的 `.sql`**（`packages/clawdao/migrations/*.sql`
 *   —— plan 076 W6 起它是**唯一**的事实来源）
 *   ⇒ 想加表就得改那批 `.sql` ⇒ 属于**改数据模型**，是另一个 plan 的范围。
 *
 * ⇒ 这里走 `~/.clawdao/*.json`（与 `services/` / `audit/` / `employee-templates/`
 *   同一套约定），**不动共享 schema**。
 *
 * ## 原子写
 *
 * 先写 `*.tmp` 再 `rename` ⇒ **不会**留下「写了一半的 JSON」
 * ⇒ 读的时候不会解析到半截文件。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname } from 'path';

/**
 * 读一个 JSON 数组文件。
 *
 * ⭐ 文件不存在 / 解析失败 ⇒ 返回**空数组**（不抛错）：
 *   「没有数据」和「数据坏了」都不该让整个命令挂掉。
 */
export function readJsonArray<T>(filePath: string): T[] {
  try {
    if (!existsSync(filePath)) return [];
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** 写一个 JSON 数组文件（原子）。 */
export function writeJsonArray<T>(filePath: string, items: T[]): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, filePath);
}

/** 读一个 JSON 对象文件（不存在 ⇒ null）。 */
export function readJsonObject<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as T;
    return null;
  } catch {
    return null;
  }
}

/** 写一个 JSON 对象文件（原子）。 */
export function writeJsonObject<T>(filePath: string, value: T): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, filePath);
}
