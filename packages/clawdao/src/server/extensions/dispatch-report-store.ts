/**
 * `extensions/dispatch-report-store.ts` —— **派工回报全文的落盘留档**（IO）。
 *
 * ⭐ v1.0.35 / plan 128 —— 为什么需要它
 *
 * 派工回报被压成「交接稿」之后，**过程明细不能丢**（用户要能查、
 * CEO 偶尔也要能查细节）⇒ 但它**绝不能**再进 CEO 的 LLM 上下文
 * （Pi SDK 把 `custom_message` 一律映射成 `role='user'` ⇒ 每一轮都要重读）。
 *
 * ⇒ 分层：
 *
 * ```
 * 员工回话全文 ──┬── 交接稿（几百字）──→ CEO 上下文（+ UI 气泡）
 *                └── 全文 .md ────────→ ~/.clawdao/dispatch-reports/<id>.md
 * ```
 *
 * ⭐ 为什么落 `~/.clawdao/` 而不是员工会话目录：
 * - 员工会话是**给人看的会话流**（JSONL，含工具调用噪音）⇒ 不适合当「全文」；
 * - `~/.clawdao/` 已是 sidecar 的配置/数据根（`dispatches.jsonl` 就在那儿）
 *   ⇒ **不新增第二套根目录**（单一机制原则）。
 *
 * ⚠️ **失败不许影响派工**：写盘失败只是「没有全文指针」⇒
 * 摘要照样发（正文会如实写「本机未能留存全文」）⇒ **绝不抛错**。
 *
 * @module extensions/dispatch-report-store
 */

import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getClawdaoConfigHome } from '../paths';

/** 留档目录名（相对 `~/.clawdao/`）。 */
export const DISPATCH_REPORTS_DIRNAME = 'dispatch-reports';

/** 最多保留多少份全文（**有界** ⇒ 不许把磁盘吃满）。 */
export const MAX_KEEP_REPORTS = 100;

/** 超过多少天的全文自动清掉。 */
export const REPORT_TTL_DAYS = 30;

/**
 * ⭐ 留档目录的**环境变量出口**（测试用）。
 *
 * ⚠️ 为什么要它：`~/.clawdao/` 是**用户真实的数据目录** ⇒
 * 测试若直接往那儿写，等于「跑一遍测试就把假派工写进用户的目录」
 * （`dispatches.jsonl` 已踩过同款坑，见 `dispatch-async.ts` 的 `PERSIST_ENABLED`）。
 *
 * ⇒ 测试一律用 `CLAWDAO_DISPATCH_REPORTS_DIR` 指到临时目录。
 */
export const DISPATCH_REPORTS_DIR_ENV = 'CLAWDAO_DISPATCH_REPORTS_DIR';

/** 测试环境默认**不落盘**（除非显式给了目录出口）。 */
const PERSIST_ENABLED = process.env.NODE_ENV !== 'test';

/** 留档目录的绝对路径。 */
export function dispatchReportsDir(): string {
  const override = process.env[DISPATCH_REPORTS_DIR_ENV];
  if (override && override.trim()) return resolve(override.trim());
  return resolve(getClawdaoConfigHome(), DISPATCH_REPORTS_DIRNAME);
}

/**
 * ⭐ 落一份派工回报全文。
 *
 * @returns 落盘路径；**失败 / 不该落盘返回 `undefined`**（绝不抛）。
 */
export function saveDispatchReport(input: {
  dispatchId: string;
  employeeName?: string;
  employeeSessionKey?: string;
  reply: string;
  at?: string;
}): string | undefined {
  const reply = (input.reply ?? '').trim();
  if (!reply) return undefined;
  if (!PERSIST_ENABLED && !process.env[DISPATCH_REPORTS_DIR_ENV]) return undefined;
  try {
    const dir = dispatchReportsDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const file = resolve(dir, `${sanitizeFileName(input.dispatchId)}.md`);
    const header =
      `# 派工回报 · ${input.employeeName || '员工'} · ${input.at ?? new Date().toISOString()}\n` +
      (input.employeeSessionKey ? `员工会话：${input.employeeSessionKey}\n` : '') +
      `\n---\n\n`;
    writeFileSync(file, header + reply + '\n', 'utf-8');
    pruneDispatchReports(dir);
    return file;
  } catch (err) {
    // ⚠️ 写盘失败**不许**让派工失败 ⇒ 只记一行 warn。
    console.warn('[dispatch-report-store] save failed:', err);
    return undefined;
  }
}

/**
 * ⭐ 清理旧留档（**按数量 + 按时间**双阈值）。
 *
 * ⚠️ 为什么在**写完之后**才清：清盘失败不影响本次留档。
 */
export function pruneDispatchReports(dir = dispatchReportsDir()): number {
  let removed = 0;
  try {
    if (!existsSync(dir)) return 0;
    const entries = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => {
        const full = resolve(dir, f);
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(full).mtimeMs;
        } catch {
          /* 读不到 ⇒ 当成最旧 */
        }
        return { full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const ttlCutoff = Date.now() - REPORT_TTL_DAYS * 24 * 60 * 60 * 1000;
    entries.forEach((entry, index) => {
      const tooMany = index >= MAX_KEEP_REPORTS;
      const tooOld = entry.mtimeMs > 0 && entry.mtimeMs < ttlCutoff;
      if (!tooMany && !tooOld) return;
      try {
        unlinkSync(entry.full);
        removed++;
      } catch {
        /* 删不掉就留着（下次再清） */
      }
    });
  } catch (err) {
    console.warn('[dispatch-report-store] prune failed:', err);
  }
  return removed;
}

/** 文件名净化（dispatchId 理论上已是 uuid ⇒ 这里只是兜底）。 */
function sanitizeFileName(id: string): string {
  return (id || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_');
}
