/**
 * src/services/session/sessionIdentity.ts — v1.0.32 / plan 070 W3：
 * **前端侧的会话身份唯一来源**。
 *
 * ## 为什么前端也需要一份
 *
 * 取证（2026-10-24）：前端用 `grep 'clawdao:ceo'` 数出 **105 处**，
 * 剥掉注释后只剩 **5 个文件 / 10 处**；其中真正**构造** key 的只有几处，
 * 剩下的是「解析 / 兜底 / 拼字符串」—— 而且**同一条规则散落在多个文件**：
 *
 * | 文件 | 干什么 |
 * |---|---|
 * | `services/pi/ceoSessionKey.ts` | CEO 的 6 种形态兼容（**最复杂**） |
 * | `services/adapters/employeeAdapter.ts` | 构造员工 topic |
 * | `services/adapters/agent-server.ts` | 构造员工 topic（另一份） |
 * | `hooks/useActiveChatSession.ts` | 构造员工 topic（第三份） |
 * | `components/SessionPanel/SessionSidebar.tsx` | 构造员工 topic（第四份） |
 * | `services/storage.ts` | 解析 `clawdao:employee:` |
 *
 * ⇒ 四份「构造员工 topic」+ 一份「6 形态 CEO 兼容」+ 若干解析兜底
 *   ⇒ **规则散落 = 迟早漂移**（`ceoSessionKey.ts` 的注释里就记着
 *   「曾 strip 掉冗余 `ceo-` 前缀 ⇒ 全线 404」的血泪）。
 *
 * ## 与后端的关系
 *
 * ⭐ 本模块是**前端侧**的对应物，规则与
 *   `packages/clawdao/src/server/session-identity.ts` **保持一致**
 *   （后端是权威；前端只镜像**构造/解析**规则，不复制业务逻辑）。
 *
 * ## 兼容期策略
 *
 * - `canonicalSessionKey(sessionId)` ⇒ `clawdao:session:<sessionId>`（**规范形态**）
 * - `legacyEmployeeTopic(employeeId)` ⇒ `clawdao:employee:<id>`（**现状**）
 * - `toCeoSessionKey(id)` ⇒ **保持现状的 6 形态兼容**（行为一字不变），
 *   但实现收拢到本模块 ⇒ 前端不再有第二份规则。
 *
 * ⇒ 切换到规范形态由**开关**决定（见 `sessionKeyForSession`），
 *   且需要后端在 `/api/sessions` 里提供 `canonicalKey`（plan 070 W2 已加）。
 */

/** 规范形态的 key 前缀（**薄壳，不含 owner**）。 */
export const SESSION_KEY_PREFIX = 'clawdao:session:';

/** 历史形态：CEO 的 per-session key。 */
export const LEGACY_CEO_PREFIX = 'clawdao:ceo:';

/** 历史形态：员工 key。 */
export const LEGACY_EMPLOYEE_PREFIX = 'clawdao:employee:';

/** CEO 的 ownerId。 */
export const CEO_OWNER_ID = 'ceo';

/** 角色类型。 */
export type SessionRole = 'ceo' | 'employee';

/** 归一化后的会话身份。 */
export interface SessionIdentity {
  /** 全局唯一会话 id。 */
  sessionId: string;
  /** 角色归属（规范形态下为 `null` —— 要从后端的 `ownerId` 字段拿）。 */
  ownerId: string | null;
  /** 角色类型。 */
  role: SessionRole | null;
}

/** 构造**规范形态**的 key：`clawdao:session:<sessionId>`。 */
export function canonicalSessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}${sessionId}`;
}

/** 构造**现状**的员工 topic：`clawdao:employee:<employeeId>`（兼容期不变）。 */
export function legacyEmployeeTopic(employeeId: string): string {
  return `${LEGACY_EMPLOYEE_PREFIX}${employeeId}`;
}

/**
 * ⭐ 解析任意形态 ⇒ 归一化身份（与后端 `normalizeSessionRef` 同规则）。
 *
 * | 输入 | sessionId | ownerId | role |
 * |---|---|---|---|
 * | `clawdao:session:<id>` | `<id>` | `null` | `null` |
 * | `clawdao:ceo:<id>` | `<id>` | `ceo` | `ceo` |
 * | `clawdao:employee:<owner>` | `<owner>` | `<owner>` | `employee` |
 * | `clawdao:employee:<owner>:<sid>` | `<sid>` | `<owner>` | `employee` |
 * | `ceo:<x>` | `ceo-<x>` | `ceo` | `ceo` |
 * | `ceo-<x>` | `ceo-<x>` | `ceo` | `ceo` |
 * | 裸 `<id>` | `<id>` | `null` | `null` |
 */
export function normalizeSessionKey(input: string | null | undefined): SessionIdentity | null {
  if (!input) return null;
  const key = input.trim();
  if (!key) return null;

  if (key.startsWith(SESSION_KEY_PREFIX)) {
    const sessionId = key.slice(SESSION_KEY_PREFIX.length);
    if (!sessionId) return null;
    return { sessionId, ownerId: null, role: null };
  }
  if (key.startsWith(LEGACY_CEO_PREFIX)) {
    const sessionId = key.slice(LEGACY_CEO_PREFIX.length);
    if (!sessionId) return null;
    return { sessionId, ownerId: CEO_OWNER_ID, role: 'ceo' };
  }
  if (key.startsWith(LEGACY_EMPLOYEE_PREFIX)) {
    const rest = key.slice(LEGACY_EMPLOYEE_PREFIX.length);
    if (!rest) return null;
    const idx = rest.indexOf(':');
    if (idx === -1) {
      return { sessionId: rest, ownerId: rest, role: 'employee' };
    }
    const ownerId = rest.slice(0, idx);
    const sessionId = rest.slice(idx + 1);
    if (!ownerId || !sessionId) return null;
    return {
      sessionId,
      ownerId,
      role: ownerId === CEO_OWNER_ID ? 'ceo' : 'employee',
    };
  }
  if (key.startsWith('ceo:')) {
    return {
      sessionId: `ceo-${key.slice('ceo:'.length)}`,
      ownerId: CEO_OWNER_ID,
      role: 'ceo',
    };
  }
  if (key.startsWith('ceo-')) {
    return { sessionId: key, ownerId: CEO_OWNER_ID, role: 'ceo' };
  }
  return { sessionId: key, ownerId: null, role: null };
}

/** 是否是**规范形态**的 key。 */
export function isCanonicalSessionKey(key: string | null | undefined): boolean {
  return !!key && key.startsWith(SESSION_KEY_PREFIX);
}

/**
 * ⭐ v1.0.34 / plan 109 —— 从 **bus topic** 反解出前端的**会话 id**。
 *
 * 用途：派工回报事件自带 `sessionKey`（= 派工时 CEO 会话的 topic）
 * ⇒ 前端据此把回报写回**派工的那次会话**，而不是「用户此刻正在看的会话」。
 *
 * ⚠️ 兼容期 topic 有两种形态（`clawdao:ceo:<id>` / `clawdao:session:<id>`）
 * ⇒ 统一走 `normalizeSessionKey`（前端侧的唯一真相源）。
 */
export function sessionIdFromTopic(topic: string | null | undefined): string | null {
  return normalizeSessionKey(topic)?.sessionId ?? null;
}

/* ──────────────────────────────────────────────────────────────────────
 * CEO 的历史 6 形态兼容（**唯一实现** ⇒ 前端不再有第二份规则）
 * ────────────────────────────────────────────────────────────────────── */

/** 历史形态的「全局 CEO 会话 key」（CEO 自己是员工时的 key）。 */
export const CEO_SESSION_KEY = LEGACY_EMPLOYEE_PREFIX + CEO_OWNER_ID;

/** 更早的裸 CEO key（localStorage 迁移用一次）。 */
export const LEGACY_CEO_SESSION_KEY = LEGACY_CEO_PREFIX;

/**
 * ⭐ 把**任何** CEO 会话 id 形态映射到后端认识的 per-session key
 * `clawdao:ceo:<id>`。
 *
 * GROUND TRUTH（2026-09-19 对着真实的 `~/ClawDao/sessions/ceo/` 目录核过：
 * 60 个文件全是 `ceo-<ts>-<n>.jsonl`）：FE `genId()` 产生的 `ceo-<ts>-<n>`
 * **就是**磁盘文件名的主干 ⇒ 正确的 key 是**双前缀**
 * `clawdao:ceo:ceo-<ts>-<n>`。
 *
 * ⚠️ Do NOT "strip the redundant `ceo-` prefix". An earlier attempt did
 * exactly that and produced `clawdao:ceo:<ts>-<n>`, which resolves to
 * `sessions/ceo/<ts>-<n>.jsonl` — a file that does not exist. Every
 * `setSessionProject` / `fetchTokenUsage` / `fetchSessionContextWindow` /
 * `hydrateSession` call then 404'd and WKWebView logged a wall of
 * "The network connection was lost" errors while the UI silently no-op'd.
 *
 * The function is IDEMPOTENT: an already-canonical key passes through
 * unchanged, so it is safe to call on values from any layer.
 */
export function toCeoSessionKey(id: string): string {
  if (!id) return id;
  if (id === CEO_SESSION_KEY || id === LEGACY_CEO_SESSION_KEY) return id;
  // Already canonical — pass through (idempotent).
  if (id.startsWith(LEGACY_CEO_PREFIX)) return id;
  // Sidecar employeeId form `ceo:<ts>-<n>` → disk id `ceo-<ts>-<n>`.
  if (id.startsWith(`${CEO_OWNER_ID}:`)) {
    return `${LEGACY_CEO_PREFIX}${CEO_OWNER_ID}-${id.slice(`${CEO_OWNER_ID}:`.length)}`;
  }
  // FE genId / disk stem `ceo-<ts>-<n>` — already the filename stem.
  if (id.startsWith(`${CEO_OWNER_ID}-`)) return `${LEGACY_CEO_PREFIX}${id}`;
  // Bare `<ts>-<n>` — assume the caller dropped the `ceo-` prefix.
  return `${LEGACY_CEO_PREFIX}${CEO_OWNER_ID}-${id}`;
}

/**
 * True when `id` looks like a CEO session id rather than an employee /
 * generic session key.
 *
 * Shared panels (e.g. `SessionPanel`) render BOTH CEO and employee
 * sessions, so they must gate `toCeoSessionKey` behind this check —
 * blindly prefixing an employee session key with `clawdao:ceo:` sends
 * the token-usage / artifact lookups to the wrong namespace.
 */
export function isCeoSessionId(id: string | null | undefined): boolean {
  if (!id) return false;
  return (
    id === CEO_SESSION_KEY ||
    id === LEGACY_CEO_SESSION_KEY ||
    id.startsWith(LEGACY_CEO_PREFIX) ||
    id.startsWith(`${CEO_OWNER_ID}-`) ||
    id.startsWith(`${CEO_OWNER_ID}:`)
  );
}

/**
 * ⭐ v1.0.33 — 「始终授权」🔓 实时同步用的 **sessionKey**。
 *
 * ## 为什么需要它
 *
 * 渲染层点开关时要立刻把「授权态」同步给 sidecar（否则**当前回合**不生效
 * —— 用户实测「授权是亮的，CEO 却仍被审批门拦」）。而 sidecar 认的是
 * `clawdao:<owner>:<id>` 形态的 key（= `entry.key`），前端手里却是各种形态：
 * CEO 是 `ceo-<ts>-<n>`、员工是裸 uuid 或已经是 `clawdao:employee:<id>`。
 *
 * ⇒ 这里给**唯一**的归一入口 ⇒ 渲染层不再各自拼字符串。
 *
 * 与 `toCeoSessionKey` 的关系：CEO 分支**复用**它（不复制规则）。
 */
export function alwaysApproveSessionKey(sessionId: string | null | undefined): string {
  if (!sessionId) return '';
  // 已是规范形态 —— 原样透传。
  if (sessionId.startsWith(SESSION_KEY_PREFIX)) return sessionId;
  // 已是员工形态 —— 原样透传（不要再套一层前缀）。
  if (sessionId.startsWith(LEGACY_EMPLOYEE_PREFIX)) return sessionId;
  // CEO 的各种历史形态 —— 复用唯一实现。
  if (isCeoSessionId(sessionId)) return toCeoSessionKey(sessionId);
  // 裸 employeeId / sessionId —— 按员工 topic 处理。
  return legacyEmployeeTopic(sessionId);
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-53 —— 从会话 key 里取出**任务级员工会话**的 `{employeeId, sessionId}`。
 *
 * ## 为什么需要它
 *
 * 派工现在一单一会话（`clawdao:employee:<employeeId>:<sessionId>`，见 plan fix-53），
 * 而前端员工聊天原先只认 `clawdao:employee:<employeeId>`（bus topic / POST body
 * 都只带 employeeId）⇒ 在那个会话里发消息会**写回员工的历史会话**
 * （用户看到的现象：「还是在旧会话里执行」）。
 *
 * ## 只认「三段形态」
 *
 * | 输入 | 返回 |
 * |---|---|
 * | `clawdao:employee:emp:sid` | `{ employeeId: 'emp', sessionId: 'sid' }` |
 * | `clawdao:employee:emp` | `null`（历史 1:1 —— 行为必须不变） |
 * | 裸 uuid（前端自建会话） | `null` |
 * | `clawdao:ceo:x` / `clawdao:session:x` | `null` |
 *
 * ⚠️ 刻意**不**兜底成 `DEFAULT_EMPLOYEE_SESSION_ID`：那样会让所有历史会话
 *   突然走 `employee:<id>:default`，等于把员工聊天整体换了一个会话文件。
 */
/**
 * ⭐ v1.0.33 / fix-53 —— 员工会话的 **bus topic**（= 侧写 `entry.key`）。
 *
 * | 调用 | 输出 |
 * |---|---|
 * | `employeeTopicFor('emp')` | `clawdao:employee:emp`（历史 1:1） |
 * | `employeeTopicFor('emp','sid')` | `clawdao:employee:emp:sid`（任务级会话） |
 * | `employeeTopicFor('ceo:ceo-1')` | `clawdao:ceo:ceo-1`（per-session CEO） |
 *
 * ⚠️ 必须与侧写 `session-identity.employeeSessionKeyOf()` **同一条规则** ——
 *   topic 差一个字符，前端就收不到任何 SSE 帧（会话里「什么都不显示」）。
 */
export function employeeTopicFor(
  employeeId: string,
  sessionId?: string | null,
): string {
  // ⚠️ CEO 分支**逐字复刻**历史表达式（`clawdao:ceo:` + 去掉 `ceo:` 前缀），
  //   不走 `toCeoSessionKey` —— 后者对「没有 `ceo-` 前缀」的裸 `<ts>-<n>`
  //   会再补一个 `ceo-`（历史兼容用），与侧写这里的行为**不同**。
  //   topic 必须与侧写逐字相同 ⇒ 这一处刻意不做「归一」。
  if (employeeId.startsWith(`${CEO_OWNER_ID}:`)) {
    return `${LEGACY_CEO_PREFIX}${employeeId.slice(`${CEO_OWNER_ID}:`.length)}`;
  }
  return sessionId
    ? `${LEGACY_EMPLOYEE_PREFIX}${employeeId}:${sessionId}`
    : legacyEmployeeTopic(employeeId);
}

export function employeeSessionRefOf(
  key: string | null | undefined,
): { employeeId: string; sessionId: string } | null {
  if (!key || !key.startsWith(LEGACY_EMPLOYEE_PREFIX)) return null;
  const rest = key.slice(LEGACY_EMPLOYEE_PREFIX.length);
  const idx = rest.indexOf(':');
  if (idx <= 0) return null;
  const employeeId = rest.slice(0, idx);
  const sessionId = rest.slice(idx + 1);
  if (!employeeId || !sessionId) return null;
  return { employeeId, sessionId };
}

/**
 * ⭐ v1.0.37 / plan 147 —— 会话 key 的**归一 id**（跨形态比较的唯一口径）。
 *
 * ## 为什么需要它
 *
 * 「同一个会话」在不同层有**不同的 key 形态**，逐字比较会漏：
 *
 * | 形态 | 出现在 | 归一后的 `sessionId` |
 * |---|---|---|
 * | `clawdao:employee:<emp>:<sid>` | 派工任务会话（`employeeSessionKeyOf`） | `<sid>` |
 * | `clawdao:session:<sid>` | 规范形态（`canonicalSessionKey`） | `<sid>` |
 * | `clawdao:employee:<emp>` | 员工历史 1:1 会话 | `<emp>` |
 * | `clawdao:ceo:<sid>` | CEO per-session 会话 | `<sid>` |
 *
 * ⚠️ **不要**用 `legacyEmployeeTopic(employeeId)`（= `clawdao:employee:<emp>`）
 *   去认「某个任务会话」—— 它是**员工级**的 topic，一个员工的**所有**任务
 *   会话都撞同一个 key ⇒ 既认不出具体是哪一单，也会误伤同员工的其它会话。
 */
export function sessionKeyIdOf(key: string | null | undefined): string | null {
  return normalizeSessionKey(key)?.sessionId ?? null;
}

/**
 * ⭐ v1.0.37 / plan 147 —— 两个 key 是否**指向同一个会话**（跨形态）。
 *
 * 用法：待答问题清单里的 `sessionKey`（`clawdao:employee:<emp>:<sid>`）
 * 与侧栏会话行的 `session.id` 对比 —— 后者可能是同一会话的另一种形态。
 */
export function sessionKeyEquals(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const ia = sessionKeyIdOf(a);
  const ib = sessionKeyIdOf(b);
  if (!ia || !ib) return false;
  return ia === ib;
}
