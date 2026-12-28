/**
 * src/server/session-identity.ts — v1.0.32 / plan 070：**会话身份的唯一来源**。
 *
 * ## 为什么有这个模块
 *
 * 2026-10-24 取证：ClawDao 里「一个会话」有 **3 个 id**、**4 种 sessionKey 形态**：
 *
 * | id | 谁生成 | 形态 |
 * |---|---|---|
 * | FE session id | 渲染层 | uuid（员工）/ `ceo-<ts>-<n>`（CEO） |
 * | BE sessionKey | 两侧各拼各的 | `clawdao:ceo:<x>` / `clawdao:employee:<x>` / `clawdao:employee:<x>:<sid>` / 裸 id |
 * | SDK sessionId | JSONL header 的 `id` | uuid |
 *
 * ⇒ 跨边界共享的身份（bus topic / artifact 归属 / token 统计 / 回合预算）
 *   **各自拼 key** ⇒ 任何一处拼错就是一次事故。
 *   fix-27 就是撞上的第一个（侧写按 `entry.key` 重置预算、扩展按 SDK sessionId 计数
 *   ⇒ 重置无效 ⇒ 200 步后永久锁死）。
 *
 * ## 本模块的职责（W0：建立唯一来源，**不改任何现有行为**）
 *
 * 1. **解析**：把**历史上出现过的全部形态**解析成同一个 {@link SessionRef}；
 * 2. **映射**：sessionKey ⇄ 会话文件路径（**消灭第二份副本** ——
 *    `token-count.resolveSessionFile` 曾是 `pi-runtime.getSessionFile` 的手抄版，
 *    注释里写着「If the runtime's mapping changes, update here」）；
 * 3. **新形态**：plan 070 的目标形态（`clawdao:session:<sessionId>`）的构造与解析。
 *
 * ## 目标形态（plan 070 §3）
 *
 * ```
 * sessionId   全局唯一，⭐ 写进 JSONL header.id ⇒ 与 SDK sessionId 物理同源
 * ownerId     角色归属（'ceo' | employeeId），不可变元数据
 * role        'ceo' | 'employee'
 * sessionKey  薄壳 `clawdao:session:<sessionId>` ⇒ ⭐ **不含 ownerId**
 *             （owner 变了 key 不能变 ⇒ 改名/转岗不断链）
 * ```
 *
 * ⚠️ **W0 只落地「解析 + 映射 + 新形态的构造」**，
 *   **不切换任何调用方**（切换在 W2 后端 / W3 前端）⇒ 行为零变化。
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  legacyBaseFromSessionFileName,
  sessionFileNameForLegacyBase,
} from './session-filename';

/** 会话归属的角色。 */
export type SessionRole = 'ceo' | 'employee';

/** ⭐ 新形态的 sessionKey 前缀（**薄壳，不含 ownerId**）。 */
export const SESSION_KEY_PREFIX = 'clawdao:session:';

/** 历史形态：CEO 的 per-session key。 */
export const LEGACY_CEO_PREFIX = 'clawdao:ceo:';

/** 历史形态：员工 key（无 sessionId 段 = 老式 1:1；带 sessionId 段 = 053 的规范形态）。 */
export const LEGACY_EMPLOYEE_PREFIX = 'clawdao:employee:';

/** CEO 的 ownerId —— ⭐ 用它而不是角色名，改名/别名都不影响标识。 */
export const CEO_OWNER_ID = 'ceo';

/**
 * 一个会话的**归一化身份**。
 *
 * `ownerId` / `role` 允许为 `null`：新形态的 sessionKey 里**不含 owner**
 * （owner 要从 `sessions/index.json` 反查）⇒ 单靠 key 推不出来。
 */
export interface SessionRef {
  /** 全局唯一会话 id（= JSONL header 的 `id` = SDK `getSessionId()`）。 */
  sessionId: string;
  /** 角色归属：`'ceo'` | employeeId；新形态下需从索引反查。 */
  ownerId: string | null;
  /** 角色类型；新形态下需从索引反查。 */
  role: SessionRole | null;
  /** 产生这个 ref 的**原始**输入（原样保留，便于兼容期回溯）。 */
  legacyKey?: string;
}

/* ──────────────────────────────────────────────────────────────────────
 * 解析
 * ────────────────────────────────────────────────────────────────────── */

/**
 * 把**任意形态**的会话标识解析成 {@link SessionRef}。
 *
 * ⭐ **这是全仓唯一的解析入口**（plan 070 守卫 G-S1）——
 *   任何新增的 key 形态都必须先在这里登记，否则守卫会红。
 *
 * 支持的形态：
 *
 * | 输入 | sessionId | ownerId | role |
 * |---|---|---|---|
 * | `clawdao:session:<id>` | `<id>` | `null`（待索引反查） | `null` |
 * | `clawdao:ceo:<id>` | `<id>` | `ceo` | `ceo` |
 * | `clawdao:employee:<owner>` | `<owner>`（历史整体承接） | `<owner>` | `employee` |
 * | `clawdao:employee:<owner>:<sid>` | `<sid>` | `<owner>` | `employee` |
 * | `ceo:<x>` | `ceo-<x>` | `ceo` | `ceo` |
 * | `ceo-<x>` | `ceo-<x>` | `ceo` | `ceo` |
 * | 裸 `<id>` | `<id>` | `null` | `null` |
 *
 * ⚠️ `clawdao:employee:<owner>:<sid>` 的切分规则：**第一个** `':'` 之后全部是 sid
 *   （与 `employeeSessionManager.parseSessionKey` 保持一致 —— ownerId 本身可能含 `:`，
 *   例如 `ceo:ceo-1792458656569-15`）。
 */
export function normalizeSessionRef(input: string | null | undefined): SessionRef | null {
  if (!input) return null;
  const key = input.trim();
  if (!key) return null;

  // ── 新形态：薄壳（owner 要从索引反查） ──────────────────────────
  if (key.startsWith(SESSION_KEY_PREFIX)) {
    const sessionId = key.slice(SESSION_KEY_PREFIX.length);
    if (!sessionId) return null;
    return { sessionId, ownerId: null, role: null, legacyKey: key };
  }

  // ── 历史形态：CEO per-session ─────────────────────────────────
  if (key.startsWith(LEGACY_CEO_PREFIX)) {
    const sessionId = key.slice(LEGACY_CEO_PREFIX.length);
    if (!sessionId) return null;
    return { sessionId, ownerId: CEO_OWNER_ID, role: 'ceo', legacyKey: key };
  }

  // ── 历史形态：员工（可带 sessionId 段） ───────────────────────
  if (key.startsWith(LEGACY_EMPLOYEE_PREFIX)) {
    const rest = key.slice(LEGACY_EMPLOYEE_PREFIX.length);
    if (!rest) return null;
    const idx = rest.indexOf(':');
    if (idx === -1) {
      // 老式 1:1：sessionKey 就是 ownerId ⇒ 历史整体承接为一个会话。
      return { sessionId: rest, ownerId: rest, role: 'employee', legacyKey: key };
    }
    const ownerId = rest.slice(0, idx);
    const sessionId = rest.slice(idx + 1);
    if (!ownerId || !sessionId) return null;
    return {
      sessionId,
      ownerId,
      role: ownerId === CEO_OWNER_ID ? 'ceo' : 'employee',
      legacyKey: key,
    };
  }

  // ── 裸形态：CEO 的两种简写 + 通用裸 id ────────────────────────
  if (key.startsWith('ceo:')) {
    const sessionId = `ceo-${key.slice('ceo:'.length)}`;
    return { sessionId, ownerId: CEO_OWNER_ID, role: 'ceo', legacyKey: key };
  }
  if (key.startsWith('ceo-')) {
    return { sessionId: key, ownerId: CEO_OWNER_ID, role: 'ceo', legacyKey: key };
  }
  return { sessionId: key, ownerId: null, role: null, legacyKey: key };
}

/* ──────────────────────────────────────────────────────────────────────
 * 兼容期的「剥前缀」语义（⚠️ 与 normalizeSessionRef **故意不同**）
 * ────────────────────────────────────────────────────────────────────── */

/**
 * ⭐ **兼容期**的 employeeId → sessionKey（**复刻 plan 070 之前**的行为）。
 *
 * | 输入 | 输出 |
 * |---|---|
 * | `ceo:xxx` | `clawdao:ceo:xxx` |
 * | 其它 `<id>` | `clawdao:employee:<id>` |
 *
 * ⚠️ **与 {@link normalizeSessionRef} 的区别（别混用）**：
 * 本函数只做「拼/剥前缀」，**不解析** sessionId；
 * `normalizeSessionRef` 会把 key 拆成 `{ownerId, sessionId}`。
 *
 * ⚠️ W0 只做**下沉**（行为一字不变）；W2 之后本函数退役，
 *   调用方改用 `buildSessionKey(sessionId)` + 索引反查 owner。
 */
export function legacySessionKeyOf(employeeId: string): string {
  if (employeeId.startsWith(`${CEO_OWNER_ID}:`)) {
    return `${LEGACY_CEO_PREFIX}${employeeId.slice(`${CEO_OWNER_ID}:`.length)}`;
  }
  return `${LEGACY_EMPLOYEE_PREFIX}${employeeId}`;
}

/**
 * ⭐⭐ v1.0.33 / fix-53 —— employeeId + **任务级 sessionId** → sessionKey。
 *
 * ## 为什么需要它（用户 2026-10-31 截图）
 *
 * 派工原先写死 `legacySessionKeyOf(target)` ⇒ **同一个员工永远同一个会话**
 * ⇒ 一个 6MB 的 `employee:<id>.jsonl` 里混着跨 3 天 / 3 个应用的任务
 * （真机取证见 `fix-53-dispatch-session-per-task.md` §1.1）。
 * 用户要求「每次派工都应该是新会话」。
 *
 * ## 形态（**不发明新形态**）
 *
 * | 调用 | 输出 | 语义 |
 * |---|---|---|
 * | `employeeSessionKeyOf('emp')` | `clawdao:employee:emp` | 历史 1:1（员工聊天仍用） |
 * | `employeeSessionKeyOf('emp','s1')` | `clawdao:employee:emp:s1` | **任务级会话**（派工） |
 *
 * ⭐ 这个三段形态 `normalizeSessionRef` 早就支持（owner=emp / sessionId=s1），
 *   前端 `EmployeeSessionManager.parseSessionKey` 也早就支持
 *   ⇒ 本函数只是把它**变成一个显式的构造入口**（唯一来源，禁止各处手拼）。
 *
 * ⚠️ `employeeId` 以 `ceo:` 开头时**忽略** `sessionId` —— CEO 的 per-session
 *   形态自带 id（`clawdao:ceo:<id>`），再拼一段会得到
 *   `normalizeSessionRef` 认不出的四段 key。
 */
export function employeeSessionKeyOf(
  employeeId: string,
  sessionId?: string | null,
): string {
  if (!sessionId || employeeId.startsWith(`${CEO_OWNER_ID}:`)) {
    return legacySessionKeyOf(employeeId);
  }
  return `${LEGACY_EMPLOYEE_PREFIX}${employeeId}:${sessionId}`;
}

/**
 * ⭐ v1.0.33 / fix-53 —— 从 key 里取出**显式携带**的任务级 sessionId。
 *
 * | 输入 | 返回 |
 * |---|---|
 * | `clawdao:employee:emp:sid` | `'sid'` |
 * | `clawdao:employee:emp` | `null`（历史 1:1：sessionId 就是 owner） |
 * | `clawdao:ceo:<id>` / 其它 | `null` |
 *
 * 用途：建会话文件时把 **header.id 写成这个 id**（plan 070 W2 的
 * 「会话 id 由 ClawDao 创建，与 SDK 物理同源」）⇒ 绑定表按 sessionId 查
 * 才不会 miss。
 */
export function taskSessionIdOf(sessionKey: string | null | undefined): string | null {
  const ref = normalizeSessionRef(sessionKey);
  if (!ref || ref.role !== 'employee' || !ref.ownerId) return null;
  return ref.sessionId !== ref.ownerId ? ref.sessionId : null;
}

/**
 * ⭐ **兼容期**的 sessionKey → employeeId（**复刻 plan 070 之前**的行为）。
 *
 * | 输入 | 输出 |
 * |---|---|
 * | `clawdao:ceo:xxx` | `ceo:xxx` |
 * | `clawdao:employee:xxx` | `xxx`（**整体剥前缀**，含可能存在的 `:`） |
 * | 其它 | 原样返回 |
 *
 * ⚠️ 注意 `clawdao:employee:alex:sub-1` ⇒ `alex:sub-1`（**不拆** sessionId 段）
 *   —— 这是历史语义，**故意**与 {@link normalizeSessionRef} 不同
 *   （后者拆成 owner=`alex` / sessionId=`sub-1`）。
 *   ⇒ 迁移期两者不可互换，否则会改变行为。
 */
export function legacyEmployeeIdOf(sessionKey: string): string {
  if (sessionKey.startsWith(LEGACY_CEO_PREFIX)) {
    return `${CEO_OWNER_ID}:${sessionKey.slice(LEGACY_CEO_PREFIX.length)}`;
  }
  if (sessionKey.startsWith(LEGACY_EMPLOYEE_PREFIX)) {
    return sessionKey.slice(LEGACY_EMPLOYEE_PREFIX.length);
  }
  return sessionKey;
}

/**
 * ⭐ 推导会话的 **ownerId**（角色归属）。
 *
 * | 输入 | ownerId |
 * |---|---|
 * | `clawdao:ceo:<id>` | `ceo` |
 * | `clawdao:employee:<owner>` | `<owner>` |
 * | `clawdao:employee:<owner>:<sid>` | `<owner>` |
 * | 裸 `ceo-<x>` / `ceo:<x>` | `ceo` |
 * | `clawdao:session:<id>` | **`null`** —— 薄壳里没有 owner ⇒ 要从 `sessions/index.json` 反查 |
 *
 * ⚠️ 兼容期（legacy key）总能推出 owner；新形态必须查索引
 *   ⇒ 调用方拿不到时**不许猜**（返回 null）。
 */
export function resolveOwnerIdOf(sessionKey: string | null | undefined): string | null {
  const ref = normalizeSessionRef(sessionKey);
  if (!ref) return null;
  return ref.ownerId;
}

/* ──────────────────────────────────────────────────────────────────────
 * 构造
 * ────────────────────────────────────────────────────────────────────── */

/**
 * 构造**新形态**的 sessionKey：`clawdao:session:<sessionId>`。
 *
 * ⭐ **不含 ownerId** —— owner 是元数据，owner 变了 key 不能变。
 */
export function buildSessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}${sessionId}`;
}

/**
 * 解析**新形态**的 sessionKey（严格：认不出就返回 null）。
 *
 * ⚠️ 与 {@link normalizeSessionRef} 的区别：后者是**兼容期**的宽松入口，
 *   这里只认新形态 ⇒ 用来判断「这个 key 已经是新体系了吗」。
 */
export function parseSessionKey(key: string | null | undefined): { sessionId: string } | null {
  if (!key) return null;
  if (!key.startsWith(SESSION_KEY_PREFIX)) return null;
  const sessionId = key.slice(SESSION_KEY_PREFIX.length);
  if (!sessionId) return null;
  return { sessionId };
}

/** 判断一个 key 是否已经是**新形态**。 */
export function isCanonicalSessionKey(key: string | null | undefined): boolean {
  return parseSessionKey(key) !== null;
}

/* ──────────────────────────────────────────────────────────────────────
 * 映射：sessionKey ⇄ 会话文件
 * ────────────────────────────────────────────────────────────────────── */

/**
 * ⭐ **现状**的文件路径映射（**legacy 布局**）—— 行为**一字不变**。
 *
 * - `clawdao:ceo:<id>` → `<dir>/ceo/<id>.jsonl`
 * - 其它 `clawdao:<x>` → `<dir>/<x>.jsonl`
 * - 裸 `<x>` → `<dir>/<x>.jsonl`
 *
 * ⭐ W0~W1 用它；**W1 迁移完成后**切到 {@link sessionFileFor}。
 *
 * ⚠️ 这是**唯一**的一份映射实现（原先 `pi-runtime.getSessionFile` 与
 *   `token-count.resolveSessionFile` 各有一份手抄 ⇒ 改一处忘一处就 404）。
 *
 * ⭐⭐ CL-3（Windows 派工 100% 失败）—— **文件名必须过一遍便携化**。
 *   旧实现直接把 key 的剩余部分当文件名（`employee:<owner>:<sid>.jsonl`）
 *   ⇒ 在 Windows 上 `:` 是 ADS 分隔符 ⇒ `open` 必然 ENOENT。
 *   现在非 CEO 分支统一走 `sessionFileNameForLegacyBase()`：
 *   `:` → `%3A`（可逆）⇒ Windows 能落盘，且 `legacySessionKeyFromFileName()`
 *   能反解出**完全相同**的 key ⇒ 会话列表 / 前端 / 绑定表零改动。
 *   CEO 分支（`ceo/<id>.jsonl`）本来就不含冒号 ⇒ **一字不动**。
 */
export function legacySessionFileFor(sessionKey: string, sessionDir: string): string {
  if (sessionKey.startsWith(LEGACY_CEO_PREFIX)) {
    const sessionId = sessionKey.slice(LEGACY_CEO_PREFIX.length);
    return resolvePath(sessionDir, 'ceo', `${sessionId}.jsonl`);
  }
  return resolvePath(sessionDir, legacySessionFileNameFor(sessionKey));
}

/**
 * **会话文件名**（不含目录）—— `legacySessionFileFor()` 的文件名部分。
 *
 * @example
 * legacySessionFileNameFor('clawdao:employee:a:b') // 'employee%3Aa%3Ab.jsonl'
 * legacySessionFileNameFor('clawdao:ceo:x')          // 'ceo/x.jsonl'  ← 走 CEO 分支时请用 legacySessionFileFor
 */
export function legacySessionFileNameFor(sessionKey: string): string {
  const base = sessionKey.startsWith('clawdao:') ? sessionKey.slice('clawdao:'.length) : sessionKey;
  return sessionFileNameForLegacyBase(base);
}

/**
 * ⭐⭐ CL-3 —— **老文件名兼容读取**（升级后历史会话必须照旧打得开）。
 *
 * 返回**按优先级排好的候选路径**：
 * 1. `canonical`：便携化后的新名字（`employee%3A…jsonl`）；
 * 2. `legacy`：历史名字（`employee:…jsonl`，macOS / Linux 上已存在大量这种文件）。
 *
 * ⚠️ **为什么必须先查存在再决定**：
 *   直接在生成侧改名 ⇒ 老文件变成「孤儿」（列表里消失、历史上下文全丢）——
 *   这比崩溃更难挽回（用户看不见数据，但数据其实还在磁盘上）。
 *   ⇒ 读取一律「canonical 存在就用它，否则老名字存在就用老名字」
 *     （见 `pi-runtime.getSessionFile`），升级**不迁移、不改名**。
 *
 * ⚠️ Windows 上老名字**永远不可能存在**（本来就没写成功过）⇒ 只走 canonical。
 */
export function legacySessionFileCandidates(sessionKey: string, sessionDir: string): string[] {
  const canonical = legacySessionFileFor(sessionKey, sessionDir);
  if (sessionKey.startsWith(LEGACY_CEO_PREFIX)) return [canonical];
  const base = sessionKey.startsWith('clawdao:') ? sessionKey.slice('clawdao:'.length) : sessionKey;
  const legacy = resolvePath(sessionDir, `${base}.jsonl`);
  return legacy === canonical ? [canonical] : [canonical, legacy];
}

/**
 * ⭐⭐ CL-3 —— 按**候选路径的存在性**挑一个（老文件兼容读取的落点）。
 *
 * @param candidates `legacySessionFileCandidates()` 的输出（canonical 在前）
 * @param exists 存在性判断（可注入 ⇒ 单测不需要真磁盘）
 * @returns 第一个存在的候选；都不存在 ⇒ `candidates[0]`（= 新建时该用的路径）
 */
export function pickExistingSessionFile(
  candidates: string[],
  exists: (file: string) => boolean = existsSync,
): string {
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return candidates[0]!;
}

/**
 * ⭐⭐ CL-3 —— 文件名 → sessionKey 的**唯一反解入口**。
 *
 * 为什么必须有它：`pi-runtime.listAllSessionsFromDisk()` 用文件名反拼 key
 * （`clawdao:${fileName}`）。文件名一旦被转义，反拼就必须先**反转义**
 * ⇒ 否则会话列表里凭空出现 `clawdao:employee%3A…`（前端按 key 索引全部 miss）。
 */
export function legacySessionKeyFromFileName(fileName: string): string {
  return `clawdao:${legacyBaseFromSessionFileName(fileName)}`;
}

/**
 * ⭐⭐ CL-3 —— 这个文件名是不是「老式员工 1:1」会话文件（转义后的也算）。
 *
 * 迁移器（`session-migrate.ts`）按文件名识别 legacy 会话 ⇒ 必须同时认
 * `employee:<owner>.jsonl`（老）与 `employee%3A<owner>.jsonl`（新）。
 */
export function isLegacyEmployeeFileName(fileName: string): boolean {
  return legacyBaseFromSessionFileName(fileName).startsWith('employee:');
}

/**
 * ⭐⭐ CL-3 —— 从「老式员工 1:1」文件名里取出 ownerId；不是这种文件 ⇒ `null`。
 */
export function legacyOwnerIdFromFileName(fileName: string): string | null {
  const base = legacyBaseFromSessionFileName(fileName);
  if (!base.startsWith('employee:')) return null;
  const ownerId = base.slice('employee:'.length);
  return ownerId ? ownerId : null;
}

/**
 * **目标**的文件路径映射（新布局）：`<dir>/<ownerId>/<sessionId>.jsonl`。
 *
 * ⭐ ownerId 目录 ⇒ 人工排查时一眼看出归属；CEO 天然落在 `<dir>/ceo/`。
 * ⚠️ ownerId 必须**不可变**（uuid / `'ceo'`）⇒ 员工改名只改显示名。
 */
export function sessionFileFor(
  ref: Pick<SessionRef, 'sessionId' | 'ownerId'>,
  sessionDir: string,
): string | null {
  if (!ref.sessionId || !ref.ownerId) return null;
  return resolvePath(sessionDir, ref.ownerId, `${ref.sessionId}.jsonl`);
}

/** `resolve` 的本地实现（避免为此模块引入 node:path 的 ESM 差异）。 */
function resolvePath(dir: string, ...parts: string[]): string {
  return resolve(dir, ...parts);
}
