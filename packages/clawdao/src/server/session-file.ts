/**
 * src/server/session-file.ts — v1.0.32 / plan 070 W2：**会话文件的头部管理**。
 *
 * ## 为什么单独一个模块
 *
 * ⭐ 2026-10-24 实测踩坑：`pi-runtime.ts` **不能**在隔离单测里 import
 * （它 → `db.ts` → `node:sqlite`，Bun 解析不了）⇒ 凡是「必须被行为级测试
 * 覆盖」的文件操作，都要放在**独立模块**里（与 `token-count.ts` 的同款理由）。
 *
 * ## 核心：会话 id 由 **ClawDao** 创建
 *
 * SDK 的 `SessionManager.open(file)` 在文件不存在时会 `newSession()`：
 * **它自己**生成一个 UUID 写进 header.id ⇒ 于是「ClawDao 侧的会话 id」与
 * 「SDK 的 sessionId」是**两个独立产生的值** ⇒ 这正是 fix-27 事故的结构性前提
 * （扩展按 SDK 的 id 计数、侧写按自己的 key 重置 ⇒ **两把钥匙开一把锁**）。
 *
 * ⭐ 接管点：**先**写好 header（`id` = 我们生成的 uuid）⇒ 再 `open`
 * ⇒ SDK 读到的就是我们的 id ⇒ 两侧**物理同源**（同一个字符串）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describeSessionWriteError, fileNameProblems, SessionFileError } from './session-filename';

/** 会话文件头（JSONL 第一行）。 */
export interface SessionFileHeader {
  type: 'session';
  version: number;
  id: string;
  timestamp?: string;
  cwd?: string;
  name?: string;
  [k: string]: unknown;
}

/**
 * ⭐ 确保会话文件存在，且 **header.id 由我们指定**。
 *
 * - 文件**不存在** ⇒ 写一个最小 header（`id` = `sessionId` 或新生成的 uuid）。
 * - 文件**已存在** ⇒ **一个字都不改**（旧会话的 header.id 保持原样 ——
 *   旧会话的 sessionId 由 `manager.getSessionId()` 读出，仍与 SDK 同源）。
 *
 * @param file 会话文件绝对路径
 * @param sessionId 指定 id；省略则**我们**生成 uuid v4
 * @returns 文件里实际使用的 sessionId
 */
export function ensureSessionFileWithId(file: string, sessionId?: string): string {
  if (existsSync(file)) {
    const existing = readSessionFileHeader(file);
    return existing?.id ?? sessionId ?? '';
  }
  mkdirSync(dirname(file), { recursive: true });
  const id = sessionId ?? randomUUID();
  const header: SessionFileHeader = {
    type: 'session',
    version: 3,
    id,
    timestamp: new Date().toISOString(),
    cwd: process.cwd(),
    name: '',
  };
  writeSessionJsonlFile(file, `${JSON.stringify(header)}\n`);
  return id;
}

/**
 * ⭐⭐ CL-3 —— **会话 JSONL 的唯一写入口（含写前校验 + 可诊断错误）**。
 *
 * ## 为什么需要它（真机事故）
 *
 * Windows 上写 `sessions\employee:<owner>:<sid>.jsonl` 抛的是
 * 裸 `ENOENT: no such file or directory, open '…'` ⇒ 没有人能从这句话
 * 看出「文件名本身在该平台非法」⇒ 事故原因是「派工通道 100% 失败」
 * 却先被当成「文件丢了 / 磁盘没挂」查了半个回合。
 *
 * ## 它做两件事
 *
 * 1. **写盘前**校验文件名：Windows 上文件名非法 ⇒ 直接抛
 *    `SESSION_FILE_NAME_NOT_PORTABLE`（带禁用字符、平台、修法）；
 * 2. **写盘失败**：把原始错误包装成带「路径 / 平台 / 错误码 / 禁用规则」的
 *    `SessionFileError`（`cause` 保留原始错误，栈不丢）。
 *
 * ⚠️ 为什么写前校验只在 **win32** 抛：POSIX 上 `:` 完全合法（macOS/Linux
 *   上已有大量 `employee:…jsonl` 历史文件）⇒ 若在 mac 上也抛，就把
 *   「修 bug」变成了「把老用户挡在外面」。
 */
export function writeSessionJsonlFile(file: string, text: string): void {
  assertFileNameWritableHere(file);
  try {
    writeFileSync(file, text, 'utf-8');
  } catch (err) {
    throw describeSessionWriteError(file, err);
  }
}

/**
 * 写前校验：在当前平台上，这个名字能不能创建？
 *
 * @throws {SessionFileError} 仅当**当前平台**确实无法创建该名字时（`win32`）。
 */
export function assertFileNameWritableHere(file: string): void {
  // ⚠️ 两种分隔符都认（跨平台路径字符串可能来自配置 / 日志 / 测试）⇒
  //   不用 `basename()`：它在 POSIX 上不把 `\\` 当分隔符，会给出整串路径。
  const name = file.split(/[\\/]/).pop() ?? file;
  const problems = fileNameProblems(name);
  if (problems.length === 0) return;
  if (process.platform === 'win32') {
    throw new SessionFileError(
      'SESSION_FILE_NAME_NOT_PORTABLE',
      `会话文件名在 Windows 上无法创建：${name}\n` +
        `  问题：${problems.map((p) => p.detail).join('；')}\n` +
        `  下一步：用 ≥ 本修复版本的 ClawDao 打开该会话（文件名会自动转义）；` +
        `自己拼路径时请用 session-filename.ts 的 sessionFileNameForLegacyBase()。`,
      { file, platform: process.platform },
    );
  }
  // POSIX：合法但不跨平台可移植 ⇒ 只记一条日志（**绝不抛** —— 不许打断老会话）。
  console.warn(
    `[session-file] 文件名含 Windows 禁用字符（本平台可用，但不可移植）：${name} — ` +
      problems.map((p) => p.detail).join('；'),
  );
}

/** 读会话文件头（首行）；读不出返回 null。 */
export function readSessionFileHeader(file: string): SessionFileHeader | null {
  if (!existsSync(file)) return null;
  try {
    const firstLine = readFileSync(file, 'utf8').split('\n')[0]?.trim();
    if (!firstLine) return null;
    const parsed = JSON.parse(firstLine) as SessionFileHeader;
    return parsed?.type === 'session' ? parsed : null;
  } catch {
    return null;
  }
}

/** 写会话文件头（**只改首行**，条目一律不动）。 */
export function writeSessionFileHeader(file: string, header: SessionFileHeader): void {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = raw.split('\n');
  lines[0] = JSON.stringify(header);
  writeSessionJsonlFile(file, lines.join('\n'));
}
