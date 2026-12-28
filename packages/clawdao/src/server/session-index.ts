/**
 * src/server/session-index.ts — v1.0.32 / plan 070 W1：**会话目录（权威索引）**。
 *
 * ## 为什么需要索引
 *
 * 现状（legacy）里，「有哪些会话」只能**扫目录 + 按前缀猜**：
 *
 * | 位置 | 含义 | 猜测方式 |
 * |---|---|---|
 * | `sessions/ceo/<id>.jsonl` | CEO 的 per-session 文件 | 扫子目录 |
 * | `sessions/employee:<ownerId>.jsonl` | 员工的 1:1 文件 | 扫顶层 + 拆 `:` |
 * | `sessions/session-projects.json` | project 绑定 | 另一份独立表（且只认 CEO） |
 *
 * ⇒ 一次「列出会话」要扫两处 + 解析两种命名 + 拼一个额外的绑定表。
 *
 * ⭐ 索引把这三件事收成**一个文件**：
 * `sessionId → { ownerId, role, file, title, projectId, projectPath, … }`
 * ⇒ ① 列表不用扫目录 ② owner/role 不用猜 ③ project 绑定不再只认 CEO。
 *
 * ## 写入安全
 *
 * ⭐ **原子写**（写临时文件 + `rename`）⇒ 迁移中途掉电/崩溃**不会**留下半截 JSON
 * （半截 JSON ⇒ 解析失败 ⇒ 整个索引丢 ⇒ 所有会话“消失”）。
 *
 * ## 与 session-identity 的关系
 *
 * - `session-identity.ts` 负责「一个 key 是什么」；
 * - 本模块负责「有哪些会话、它们属于谁、文件在哪」。
 * ⇒ 两者**职责不重叠**。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRole } from './session-identity';

/** 索引文件名（放在会话目录下）。 */
export const SESSION_INDEX_FILE = 'index.json';

/** 一条会话记录。 */
export interface SessionIndexEntry {
  /** 全局唯一会话 id（= JSONL header 的 `id` = SDK `getSessionId()`）。 */
  sessionId: string;
  /** 角色归属（`'ceo'` | employeeId）—— 不可变。 */
  ownerId: string;
  /** 角色类型。 */
  role: SessionRole;
  /** 相对 `sessionDir` 的文件路径（如 `ceo/ceo-1.jsonl`）。 */
  file: string;
  /** 显示名。 */
  title?: string;
  /** 绑定的项目。 */
  projectId?: string | null;
  projectPath?: string | null;
  createdAt?: string;
  updatedAt?: string;
  /** ⭐ 迁移前的 id（CEO 的 `ceo-<ts>-<n>` / 员工的 ownerId）—— 仅供追溯与兼容期查表。 */
  legacyId?: string;
  /** ⭐ 迁移前的 sessionKey —— 仅供兼容期把旧 key 解析到新 session。 */
  legacyKey?: string;
}

/** 索引本体：`sessionId → 记录`。 */
export type SessionIndex = Record<string, SessionIndexEntry>;

/**
 * 读索引。
 *
 * ⚠️ **索引缺失 ⇒ 返回空表**（不是错误）⇒ 首次启动 / 未迁移时都能跑。
 * ⚠️ **索引损坏 ⇒ 抛错**（静默当空表 ⇒ 所有会话“凭空消失” ⇒ 极难排查）。
 */
export function readSessionIndex(sessionDir: string): SessionIndex {
  const file = join(sessionDir, SESSION_INDEX_FILE);
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `[session-index] 索引损坏（${file}）：${err instanceof Error ? err.message : String(err)}\n` +
        `⇒ 静默当空表会让所有会话“凭空消失” ⇒ 这里必须响亮报错。`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`[session-index] 索引格式不对（${file}）：期望 object`);
  }
  return parsed as SessionIndex;
}

/**
 * 写索引（**原子**：临时文件 + rename）。
 *
 * ⇒ 任何时刻中断 ⇒ 要么是旧索引，要么是新索引，**不会出现半截 JSON**。
 */
export function writeSessionIndex(sessionDir: string, index: SessionIndex): void {
  mkdirSync(sessionDir, { recursive: true });
  const target = join(sessionDir, SESSION_INDEX_FILE);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  renameSync(tmp, target);
}

/** 插入 / 更新一条会话记录。 */
export function upsertSession(index: SessionIndex, entry: SessionIndexEntry): SessionIndex {
  const next: SessionIndex = { ...index };
  const existing = next[entry.sessionId];
  next[entry.sessionId] = { ...existing, ...entry };
  return next;
}

/** 删除一条会话记录（文件删除后调用）。 */
export function removeSession(index: SessionIndex, sessionId: string): SessionIndex {
  if (!(sessionId in index)) return index;
  const next = { ...index };
  delete next[sessionId];
  return next;
}

/** 按 `sessionId` 查。 */
export function findSession(index: SessionIndex, sessionId: string): SessionIndexEntry | null {
  return index[sessionId] ?? null;
}

/**
 * ⭐ 按**旧 id** 查（兼容期用）。
 *
 * 迁移前：
 * · CEO 的旧 id = 文件名 stem（`ceo-<ts>-<n>`）；
 * · 员工的旧 id = ownerId（`employee:<ownerId>` 的那一段）。
 *
 * ⇒ 旧 key / 旧 id 都能落到新 sessionId 上。
 */
export function findByLegacyId(index: SessionIndex, legacyId: string): SessionIndexEntry | null {
  for (const entry of Object.values(index)) {
    if (entry.legacyId === legacyId) return entry;
  }
  return null;
}

/** 列出某个 owner 的全部会话（按创建时间升序）。 */
export function listSessionsByOwner(index: SessionIndex, ownerId: string): SessionIndexEntry[] {
  return Object.values(index)
    .filter((e) => e.ownerId === ownerId)
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/** 列出全部会话（按 owner → 创建时间）。 */
export function listAllSessions(index: SessionIndex): SessionIndexEntry[] {
  return Object.values(index).sort((a, b) => {
    if (a.ownerId !== b.ownerId) return a.ownerId.localeCompare(b.ownerId);
    return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
  });
}
