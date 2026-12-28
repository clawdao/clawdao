/**
 * issue-agent/client.ts —— 修复终端访问 ddn-hub issue API（plan 099 / Phase 3）
 *
 * 传输：HTTPS；claim 用 **25s 长轮询**（无任务返回 204），heartbeat 续租。
 * 凭据：`cld_...` 设备令牌；**不接触用户 JWT**。
 *
 * ⭐ v1.0.35 / plan 126 W5 —— **类型对齐服务端冻结契约**：
 *   字段表 = ddn-hub `docs/plans/v1/v1.8.14/023-…` **§2 W0.1**（`toFixerView`）。
 *   ⇒ 本文件**只引用**那份表，**不另立一份**（守卫 S1）。
 *
 * @module server/issue-agent/client
 */
import { loadCredentials } from './credentials';

/**
 * ⭐ 崩溃摘要（W0.1 的 B 档字段）—— **只在持有效租约时**才有值。
 *
 * 键集合来自服务端 `client_crash_groups`（W0.1 `crash` 行）。
 */
export interface FixerCrashSummary {
  signal?: string;
  severity?: string;
  appVersion?: string;
  title?: string;
  occurrenceCount?: number;
  affectedInstallCount?: number;
  status?: string;
  fixedVersion?: string | null;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  stackTop?: string | null;
}

/**
 * ⭐ **修复终端视图**（服务端 `toFixerView` 的输出；W0.1 字段表逐字对齐）。
 *
 * ⚠️ C 档（永不下发）：`authorUserId` / `authorClientId` / `fingerprint` /
 *   `crashFingerprint` / `daoId` / `bounty*` / 原始 crash `payload` ⇒ **这里也不声明**。
 */
export interface AgentIssue {
  publicNo: string;
  type: string;
  status: string;
  priority: number;
  title: string;
  bodyMd: string;
  /** ⭐ A 档：已过服务端 `sanitizeEnv` 双白名单的环境信息。 */
  env: Record<string, unknown>;
  labels: string[];
  /** ⭐ A 档：作者已回答的问题。 */
  answers: Record<string, unknown>;
  votes: number;
  comments: number;
  createdAt: string | null;
  updatedAt: string | null;
  // ── 服务端可能给 null / 不给的字段（缺失 = 服务端没这事实，**不猜**）──
  visibility?: 'public' | 'private';
  authorType?: string;
  authorAlias?: string | null;
  requiredInfo?: Array<Record<string, unknown>>;
  subscriberCount?: number;
  resolution?: string | null;
  resolvedVersion?: string | null;
  firstResponseAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  /**
   * ⭐ **B 档（私有）**：崩溃摘要。
   *
   * ⚠️ **只在持有效租约时非 null**（服务端在签发租约的那一刻随响应下发，W0.2 C3）
   *   ⇒ 客户端**不得**自行推断自己有没有租约来决定带不带它。
   */
  crash?: FixerCrashSummary | null;
  // ── 服务端在 W0.1 之外**额外**保留的字段（agent 路径确实下发）──
  /** ⭐ 服务端算出的「可认领」结论（判据只有服务端一份）。 */
  claimable?: boolean;
  /** 不可认领时的原因（前端直接展示，不自造解释）。 */
  claimBlockedReason?: string | null;
  /**
   * ⭐ 托管事实（服务端 `feedback_issues.auto_manage`，11 键冻结契约，
   *   见 ddn-hub `v1.8.14/022` §2 W0.2）。
   *
   * ⚠️ **只读缓存**：客户端不得据此推断「是否托管 / 排期到点」——
   *   判据只认「服务端把这条发给了本机（`view=auto-managed` 命中）」。
   */
  autoManage?: Record<string, unknown> | null;
}

export interface AgentIssueList {
  items: AgentIssue[];
  total?: number;
  limit?: number;
  offset?: number;
}

export interface AgentIssueContext {
  comments?: Array<Record<string, unknown>>;
  /**
   * ⭐ B 档：私有崩溃摘要。
   *
   * ⚠️ **只在持有效租约时**才有值（服务端随 `/lease` 响应下发，W0.2 C3）；
   *   无租约时服务端给 `null` ⇒ 客户端**不得**自行推断。
   */
  crash?: FixerCrashSummary | null;
  similar?: Array<Record<string, unknown>>;
  task?: Record<string, unknown> | null;
}

export interface AgentIssueDetail {
  issue: AgentIssue;
  context?: AgentIssueContext;
}

export interface AgentClaim {
  issue: AgentIssue;
  leaseToken: string;
  leaseExpiresAt: string;
  context?: AgentIssueContext;
}

export interface IssueAgentClientOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * ⭐ 从**本机凭据**构造客户端（设备令牌只在这一层被读出来）。
 *
 * 单一来源：命令面（`commands/issue-agent.ts`）与 HTTP 路由（`routes/employee.ts`）
 *   都要这个客户端 ⇒ **只有这一份实现**（§10 单一机制）——
 *   两处各写一遍「读凭据 + new client」就是同一份真相源漏掉一处。
 *
 * @throws 没配对时抛出**人话**（登录后会自动连接，不是死胡同）。
 */
export function issueAgentClientFromCredentials(): IssueAgentClient {
  const cred = loadCredentials();
  if (!cred) throw new Error('修复终端未连接：登录亿检链账号后会自动连接');
  return new IssueAgentClient({ baseUrl: cred.serverUrl, token: cred.deviceToken });
}
export class IssueAgentApiError extends Error {
  status: number;
  code?: string;
  /**
   * ⭐ 响应体是否是**服务端的错误信封**（`{ status, msg, code }`）。
   *
   * 为什么需要它：Egg 的「路由不存在」也是 **404 空体**，与业务 404
   * （`/lease` = 不存在 **或** 不是托管给这台机器）状态码相同。
   * 若不能区分，客户端只能一律降级 ⇒ **端点没上线/路径写错会被静默当成正常降级**，
   * 永远发现不了（server-core 2026-11-15 明确要求判别）。
   */
  envelope: boolean;
  constructor(message: string, status: number, code?: string, envelope = false) {
    super(message);
    this.name = 'IssueAgentApiError';
    this.status = status;
    this.code = code;
    this.envelope = envelope;
  }
}

/**
 * ⭐ 服务端「该 `instanceId` 已绑到**别的**设备 / 账号」的等价文案（2026-12-09）。
 *
 * 为什么要文案判据：老服务端不总用 409 —— 也有 400/403 + 同样的中文/英文说明
 * （真机取到的就是 `这台机器已经注册到另一个账号，请在本机重新注册`）。
 * 只看状态码会漏，只看文案又会误伤 ⇒ 两者**分开**判（见 `isInstanceConflictError`）。
 */
const INSTANCE_CONFLICT_MESSAGE =
  /已注册到另一个|已被占用|另一个账号|另一台设备|已绑定|already\s+registered|registered\s+to\s+another|another\s+(?:account|device)|instance\s*id.*(?:taken|occupied)/i;

/**
 * ⭐ **`instanceId` 已被占用 = 终态错误**（2026-12-09 修「旧令牌残留导致 409 无限重试」）。
 *
 * ## 为什么必须是终态
 *
 * 这台机器的 `instance.json` 里 `instanceId` 是**持久化**的，而服务端把
 * `user_instances.instanceId` 绑在**签发设备令牌的那个账号**上。旧 `credentials.json`
 * 残留（设备令牌属于旧账号）⇒ 注册每次都 409 ⇒ 每 30~60s 打一条同样的日志，
 * 重试一万次结果也一样（真机累计 25,855 条 `register-failed`，日志失去诊断价值）。
 *
 * ⇒ 唯一出路是**用户动作**（`force` 重新配对，覆盖凭据后重建编排器），
 *   不是自动重试。调用方（编排器）据此**停止定时重试**并落一条状态。
 *
 * ⚠️ 只对 `POST /api/v1/agent/instances` 语义有效：`/lease` 的 409 是
 *   「该托管已结算」，与本函数**无关**（那边另有处置）。
 */
export function isInstanceConflictError(err: unknown): boolean {
  if (!(err instanceof IssueAgentApiError)) return false;
  // 注册端点的 409 **只有一种语义**：instanceId 已属于别的设备/账号。
  if (err.status === 409) return true;
  // 老服务端用 400/403 + 同样文案 ⇒ 按语义判（否则会当成可重试错误反复打）。
  if ((err.status === 400 || err.status === 403) && INSTANCE_CONFLICT_MESSAGE.test(err.message)) {
    return true;
  }
  return false;
}

/** 拼 query string：跳过空值，`undefined` / `null` / `''` 一律不发。 */
function buildQuery(query?: Record<string, string | number | undefined | null>): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [ key, value ] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

export class IssueAgentClient {
  private baseUrl: string;
  private token: string;
  private fetchImpl: typeof fetch;
  private timeoutMs: number;

  constructor(options: IssueAgentClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token || '';
    this.fetchImpl = options.fetchImpl || fetch;
    this.timeoutMs = options.timeoutMs || 35_000;
  }

  /** 一次性配对码换设备令牌。 */
  async pair(input: {
    code: string;
    deviceName: string;
    agentRole?: 'issue-triage' | 'issue-fixer' | 'both';
    capabilities?: string[];
    repoScopes?: string[];
  }): Promise<{ deviceId: string; deviceToken: string; agentRole: string }> {
    const data = await this.request('/api/v1/agent/pair', 'POST', input, false);
    return data as { deviceId: string; deviceToken: string; agentRole: string };
  }

  /**
   * ⭐ 登录用户**自助签发**设备令牌（plan 113 · ddn-hub plan 020）。
   *
   * - 走**新路由** `/api/v1/agent/pair-by-user`（用户 JWT 鉴权），
   *   与既有 `/pair`（配对码、**不挂 appAuth**）是两条路 —— 后者继续服务
   *   「后台给别的机器配对」，**行为一个字不变**；
   * - **用户 JWT 只在这一层内存里过一下**（`authToken` 参数），
   *   落盘的永远只有服务端签发的**窄权限设备令牌**（plan 099 §9.6）。
   *
   * @param userToken 用户登录 JWT（**不落盘**）
   * @param input { deviceName, capabilities?, repoScopes? }
   */
  async pairByUser(
    userToken: string,
    input: {
      deviceName: string;
      capabilities?: string[];
      repoScopes?: string[];
    },
  ): Promise<{ deviceId: string; deviceToken: string; agentRole: string; scope: string }> {
    const data = await this.request(
      '/api/v1/agent/pair-by-user',
      'POST',
      input,
      true,
      undefined,
      userToken,
    );
    return data as { deviceId: string; deviceToken: string; agentRole: string; scope: string };
  }

  /** 长轮询领任务；204 ⇒ null。 */
  async claim(input: {
    wait?: number;
    capabilities: string[];
    repoScopes: string[];
    maxConcurrent?: number;
  } = { capabilities: [], repoScopes: [] }): Promise<AgentClaim | null> {
    try {
      const data = await this.request('/api/v1/agent/issues/claim', 'POST', {
        wait: input.wait ?? 25,
        capabilities: input.capabilities,
        repoScopes: input.repoScopes,
        maxConcurrent: input.maxConcurrent ?? 1,
      }, true);
      return data as AgentClaim;
    } catch (err) {
      if (err instanceof IssueAgentApiError && err.status === 204) return null;
      throw err;
    }
  }

  /**
   * 浏览待办列表（plan 099 §22 W-A）。
   *
   * ⭐ 判据（可认领 / 状态 / 类型）**全部由服务端算**（`claimable`）⇒
   *   客户端不复制第二份规则（否则就是「同一份真相源漏掉一处」）。
   */
  async list(query: {
    type?: string;
    status?: string;
    priority?: number;
    keyword?: string;
    limit?: number;
    offset?: number;
    /**
     * ⭐ v1.0.34 / plan 121 —— 列表口径：
     *   - 不传 / `'claimable'` = **可认领池**（抢单候选，默认，历史行为不变）；
     *   - `'all'` = **全量队列**（状态 / 类型 / P0 都不过滤 ⇒ 「看得见」不受等级限制，
     *     每一条的 `claimable` 仍由服务端如实给出）。
     */
    view?: string;
    /**
     * ⭐⭐ v1.0.38 / plan 175 —— 本机实例 id（**只** `view='auto-managed'` 时需要）。
     *
     * ⚠️ 服务端当前会用**设备令牌**解析本机身份（⇒ 这个参数会被忽略），
     *   但契约表里就有它 ⇒ **带上更稳**（未来服务端改成显式校验时不必改客户端）。
     */
    instanceId?: string;
  } = {}): Promise<AgentIssueList> {
    const data = await this.request('/api/v1/agent/issues', 'GET', undefined, true, {
      type: query.type,
      status: query.status,
      priority: query.priority,
      keyword: query.keyword,
      limit: query.limit,
      offset: query.offset,
      view: query.view,
      instanceId: query.instanceId,
    });
    return (data || { items: [] }) as AgentIssueList;
  }

  /** 单条详情 + 上下文（**不含**私有崩溃摘要 —— 那是认领方专属）。 */
  async detail(publicNo: string): Promise<AgentIssueDetail> {
    const data = await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}`,
      'GET',
      undefined,
      true,
    );
    return data as AgentIssueDetail;
  }

  /** 按编号人工认领（plan 099 §22 W-A · 待新增端点）。 */
  async claimByNo(publicNo: string): Promise<AgentClaim> {
    const data = await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/claim`,
      'POST',
      {},
      true,
    );
    return data as AgentClaim;
  }

  /* ---------------------------------------------------------------- plan 122 W7 */

  /**
   * ⭐ **注册本机 instanceId**（`POST /api/v1/agent/instances`，deviceToken 鉴权）。
   *
   * 服务端据此维护 `user_instances`（机器 ↔ 账号一对多）与 `last_seen_at`；
   * `auto_manage.instanceId` 指向的机器就是**能定向领取**这条单的那台。
   */
  async registerInstance(input: {
    instanceId: string;
    deviceName?: string;
  }): Promise<{ instanceId?: string; lastSeenAt?: string; registered?: boolean }> {
    const data = await this.request('/api/v1/agent/instances', 'POST', {
      instanceId: input.instanceId,
      ...(input.deviceName ? { deviceName: input.deviceName } : {}),
    }, true);
    return (data || {}) as { instanceId?: string; lastSeenAt?: string; registered?: boolean };
  }

  /**
   * ⭐ **定向长轮询**：只取「服务端下发给本机」的托管单
   * （`GET /api/v1/agent/issues?view=auto-managed&instanceId=…`）。
   *
   * ⚠️ 语义边界（Lead 裁决 1）：**服务端下发即有权** —— 客户端**不得**再判
   * 「是不是我的 issue」。`view=auto-managed` 的 where 由服务端保证是
   * `auto_manage->>'instanceId' = 本机 AND terminalAt IS NULL`。
   *
   * ⚠️ `instanceId` 在 query 里**服务端会忽略**（它用设备令牌解析本机身份）；
   *    本方法仍带上它：① 契约表里有这个参数；② 未来若服务端改为显式校验，不必改客户端。
   * ⚠️ 响应**只含活跃单**（终态单不再返回）⇒ 本机不要「没返回就重跑」。
   *
   * @param input.wait   服务端长轮询等待秒数（clamp 到 [0,30]）
   * @param input.signal 「立即执行」唤醒用（abort ⇒ 立刻重发）
   */
  async listAutoManaged(input: {
    instanceId: string;
    wait?: number;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<AgentIssueList> {
    const data = await this.request('/api/v1/agent/issues', 'GET', undefined, true, {
      view: 'auto-managed',
      instanceId: input.instanceId,
      wait: input.wait,
      limit: input.limit,
    }, undefined, { signal: input.signal });
    return (data || { items: [] }) as AgentIssueList;
  }

  /**
   * ⭐ **为定向托管单签发/续期租约**（`POST /api/v1/agent/issues/:no/lease`）。
   *
   * 为什么需要它：托管前置是「人已认领」⇒ issue 已经 `in_progress` ∧
   * `assigneeId` 已写 ⇒ 常规 agent 抢单（`claimableStatuses=['ready']`）**必然 409**。
   * 该端点绕过抢单池、校验 `auto_manage.instanceId === 本机`，直接签租约，
   * 且**不改** `assigneeType/assigneeId`（人侧认领的事实）。
   *
   * ⭐ v1.0.35 / plan 126 W5 —— 响应形状按服务端 **W0.2 C3**：
   *   `{ leaseToken, leaseExpiresAt, issue, context }`
   *   （`issue` = 修复终端视图，**含** `crash`；`context.crash` = 崩溃摘要
   *    ⇒ **B 档随租约下发**，这是私有栈的**唯一**正确入口）。
   *
   * ⚠️ 老服务端只回 `{ leaseToken, leaseExpiresAt }` ⇒ `issue` / `context` 可能是
   *   `undefined` ⇒ 调用方必须能降级（编排器会回落到轮询到的 issue）。
   * ⚠️ 状态码语义（与 `server-core` 冻结契约逐字一致）：
   *    - **404** = 不存在 **或** 不是托管给你这台机器（不泄露存在性）；
   *    - **409** = 这条托管**已经回传过终态** ⇒ **别重跑**（本机据此本地结算）；
   *    - 端点未上线 ⇒ 调用方降级为「无租约执行」，**绝不伪造租约**。
   */
  async requestManagedLease(publicNo: string): Promise<{
    leaseToken: string;
    leaseExpiresAt: string;
    /** ⭐ W0.2 C3：随租约下发的**修复终端视图**（含 B 档 `crash`）。 */
    issue?: AgentIssue;
    context?: AgentIssueContext;
  }> {
    const data = await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/lease`,
      'POST',
      {},
      true,
    );
    return data as {
      leaseToken: string;
      leaseExpiresAt: string;
      issue?: AgentIssue;
      context?: AgentIssueContext;
    };
  }

  /**
   * ⭐ **终态回传一次（幂等）**：`POST /api/v1/agent/issues/:no/terminal`。
   *
   * ⚠️ 只回传**终态**（`done` / `failed` / `cancelled`）+ 完成时刻；
   * **不**回传百分比 / 中间态 / 当前步骤（G14：公共承接单与私有 issue 同时成立）。
   * 服务端语义（Lead 裁决）：**仅当 `auto_manage.terminalAt IS NULL` 时写一次**；
   * 已存在 ⇒ 200 返回既有值（不覆盖、不报错）⇒ 客户端重放**结果不变**。
   */
  async reportTerminal(
    publicNo: string,
    payload: {
      state: 'done' | 'failed' | 'cancelled';
      finishedAt: string;
      error?: string;
    },
  ): Promise<{ terminalAt?: string | null; applied?: boolean }> {
    const data = await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/terminal`,
      'POST',
      {
        state: payload.state,
        finishedAt: payload.finishedAt,
        // 服务端契约：error ≤ 500 字符。
        ...(payload.error ? { error: String(payload.error).slice(0, 500) } : {}),
      },
      true,
    );
    return (data || {}) as { terminalAt?: string | null; applied?: boolean };
  }

  async heartbeat(publicNo: string, leaseToken: string): Promise<{ cancel?: boolean }> {
    const data = await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/heartbeat`,
      'POST',
      { leaseToken },
      true,
    );
    return (data || {}) as { cancel?: boolean };
  }

  async release(publicNo: string, leaseToken: string, reason: string): Promise<void> {
    await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/release`,
      'POST',
      { leaseToken, reason },
      true,
    );
  }

  async comment(
    publicNo: string,
    leaseToken: string,
    bodyMd: string,
    visibility: 'public' | 'internal' = 'public',
  ): Promise<void> {
    await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/comment`,
      'POST',
      { leaseToken, bodyMd, visibility },
      true,
    );
  }

  async ask(
    publicNo: string,
    leaseToken: string,
    questions: Array<Record<string, unknown>>,
  ): Promise<void> {
    await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/ask`,
      'POST',
      { leaseToken, questions },
      true,
    );
  }

  async progress(
    publicNo: string,
    leaseToken: string,
    progress: { percent: number; phase: string; eta?: string; summary: string },
  ): Promise<void> {
    await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/progress`,
      'POST',
      { leaseToken, ...progress },
      true,
    );
  }

  async triage(
    publicNo: string,
    leaseToken: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/triage`,
      'POST',
      { leaseToken, ...payload },
      true,
    ) as Promise<Record<string, unknown>>;
  }

  async requestClose(
    publicNo: string,
    leaseToken: string,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    await this.request(
      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/request-close`,
      'POST',
      { leaseToken, evidence },
      true,
    );
  }

  private async request(
    path: string,
    method: 'GET' | 'POST',
    body: unknown,
    withAuth: boolean,
    query?: Record<string, string | number | undefined | null>,
    /**
     * ⭐ 可选的**一次性**鉴权令牌（plan 113）。
     *
     * 只有「登录用户自助签发设备令牌」这一处用它（用户 JWT）。
     * ⚠️ 它**只在内存里过一下**，绝不进凭据文件 —— 落盘的永远是设备令牌。
     */
    authToken?: string,
    /**
     * ⭐ plan 122 W7 —— 外部中止信号（定向长轮询的「立即执行」唤醒用）。
     *
     * 需要它，是因为 `AbortSignal.timeout()` 只能表达「超时」；而编排器在
     * 「立即执行」时要**主动**叫醒正在 wait 的长轮询（不能等 25s 自然返回）。
     * 两者合并：外部 abort 或超时任一触发 ⇒ 同一个 controller.abort()。
     */
    options?: { signal?: AbortSignal },
  ): Promise<unknown> {
    const bearer = authToken || this.token;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', onExternalAbort);
    }
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}${buildQuery(query)}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(withAuth && bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: method === 'GET' ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.status === 204) {
        throw new IssueAgentApiError('no content', 204);
      }
      const text = await response.text();
      let payload: Record<string, unknown> | null = null;
      try {
        payload = text ? JSON.parse(text) as Record<string, unknown> : null;
      } catch {
        payload = null;
      }
      const hasEnvelope = Boolean(payload && typeof payload.status !== 'undefined');
      if (!response.ok || !payload || payload.status !== 0) {
        throw new IssueAgentApiError(
          String(payload?.msg || payload?.message || `HTTP ${response.status}`),
          response.status,
          payload?.code ? String(payload.code) : undefined,
          hasEnvelope,
        );
      }
      return payload.data;
    } catch (err) {
      if (err instanceof IssueAgentApiError) throw err;
      // ⭐ 外部唤醒（「立即执行」）不是错误：显式标成 ABORTED，编排器据此
      //   立即重发一次长轮询，而不是当成网络失败退避。
      if (options?.signal?.aborted) {
        throw new IssueAgentApiError('aborted by caller', 0, 'ABORTED');
      }
      throw new IssueAgentApiError(
        err instanceof Error ? err.message : String(err),
        0,
        'NETWORK_ERROR',
      );
    } finally {
      clearTimeout(timer);
      if (options?.signal) options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
