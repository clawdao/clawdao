/**
 * services/issues/issueClient.ts —— 公开 issue 的客户端 API（plan 099 / Phase 2）
 *
 * 为什么走 `proxy_http_request`：浏览器 fetch 会被 limschain.com 的 CORS 拦；
 * 仓内既有范式见 `officialSiteBridge.ts`。
 *
 * ⚠️ 所有请求都带 `Authorization` + `X-Dao-Id`（`getDdnHubAuthHeaders`）；
 *   未登录时 token 为空 ⇒ 服务端 401 ⇒ 调用方展示「登录后查看」。
 *
 * ⭐⭐ **v1.0.38 / plan 175 —— 本文件是客户端访问 issue 服务的「唯一出口」**
 *   （G10 / 单一机制）：「我的反馈」新增**按本机 CID 查询**的一路，
 *   但**传输 / 鉴权 / 错误分类**全部复用本文件已有的 `requestEnvelope()` ——
 *   **不新造第二份请求实现**。
 *
 * @module services/issues/issueClient
 */
import { accountBridgeService, getDdnHubAuthHeaders } from '../accountBridge';
import { getAccountBaseUrl } from '../ddnHubConfig';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from '../http/accountFetch';
// ⭐⭐ v1.0.38 / plan 175 —— 本机 CID 的**唯一出口**（`services/clientIdentity`）。
import { getClientId } from '../clientIdentity';

export interface IssueSummary {
  publicNo: string;
  type: string;
  status: string;
  priority?: number;
  visibility: 'public' | 'private';
  title: string;
  authorAlias?: string;
  voteCount?: number;
  commentCount?: number;
  createdAt?: string;
  updatedAt?: string;
  labels?: string[];

  // ── ⭐ v1.0.35 / plan 122 · ddn-hub `v1.8.14/022` §2 W0.3 冻结的三道门判据字段 ──
  //   ⚠️ 这些是**服务端算好**的结论，客户端只渲染，**不许**自己复制判据（G2/G5/G10）。
  /** 门①：**人可认领**（`canClaim`：只看等级 / admin 旁路 / P0 / P1）—— **与 type 无关**。 */
  humanClaimable?: boolean | null;
  /** 当前用户是作者（私有可见域判定）。 */
  mine?: boolean | null;
  /** 门②/③：服务端托管事实（`auto_manage.mgEnabled`）。 */
  srv?: boolean | null;
  /** 不可认领 / 不可托管的人话原因（G16：只显示人话）。 */
  reason?: string | null;
  /** 服务端判据给出的「不可认领」原因（agent 侧既有字段）。 */
  claimable?: boolean | null;
  claimBlockedReason?: string | null;
  /** ⭐ 托管事实（`auto_manage` 11 键冻结契约子集；服务端新增列）。 */
  autoManage?: AutoManagePayload | null;
  /**
   * ⭐⭐ **当前客户端是否仍可托管这条**（服务端算好的布尔）。
   *
   * ⚠️ 客户端**只读**它决定是否渲染托管入口，**不许**自己推断第二套判据。
   *   缺失 / `null` ⇒ 保持现状（老服务端 / 旧数据）。
   */
  canHost?: boolean | null;
}

/**
 * ⭐⭐ 托管事实（服务端 `feedback_issues.auto_manage` · **11 键冻结契约**）。
 *
 * ⚠️ 键名**逐字**来自 ddn-hub `v1.8.14/022` §2 W0.2 ——
 *   `mgMode` ≠ `mode`、`notBefore` ≠ `not_before`、`assigneeId` ≠ `assignee`；
 *   `mgEnabled` 是「是否托管」的布尔位（取消托管 = `false`，**不删对象**）。
 * ⚠️ `managedAt` / `dispatchedAt` / `terminalAt` **只用于展示**，
 *   客户端**不得**据此推断「已执行」（未运行态统一显示「已下发 · 等本机启动」）。
 */
export interface AutoManagePayload {
  mgEnabled?: boolean;
  mgMode?: 'urgent' | 'normal' | 'scheduled';
  notBefore?: string | null;
  assigneeId?: string | null;
  instanceId?: string | null;
  requestedAt?: string | null;
  requestedBy?: string | number | null;
  requestedFrom?: 'desktop' | 'website' | 'mobile' | null;
  managedAt?: string | null;
  dispatchedAt?: string | null;
  terminalAt?: string | null;
}

export interface IssueComment {
  id: number;
  content: string;
  author?: string;
  actorType?: 'user' | 'agent' | 'system';
  createdAt?: string;
  parentId?: number | null;
}

export interface IssueDetail extends IssueSummary {
  bodyMd: string;
  env?: Record<string, unknown>;
  answers?: Record<string, unknown>;
  comments?: IssueComment[];
  events?: Array<{
    eventType: string;
    fromValue?: string | null;
    toValue?: string | null;
    createdAt?: string;
    metadata?: Record<string, unknown>;
  }>;
  resolvedVersion?: string | null;
  resolution?: string | null;
}

export interface ContributorProfile {
  userId?: number;
  level: string;
  status: string;
  completedCount: number;
  ratingAvg: number;
  ratingCount: number;
  repoScopes?: string[];
  maxConcurrent?: number;
  /**
   * ⭐ v1.0.34 / plan 121 —— **平台管理员**标记（服务端给）。
   *
   * 管理员不受贡献者等级限制（浏览 / 认领都放行）⇒ 界面据此显示管理员徽标，
   * 客户端**不自己猜**「谁是管理员」。
   */
  isAdmin?: boolean;
}

export interface CreateIssueInput {
  type: 'crash' | 'bug' | 'feature' | 'question' | 'feedback' | 'security' | 'docs';
  title: string;
  bodyMd: string;
  visibility?: 'public' | 'private';
  anonymous?: boolean;
  env?: Record<string, unknown>;
  crashGroupId?: number;
  crashFingerprint?: string;
  crashSignal?: string;
  consentPublic?: boolean;
  /**
   * ⭐⭐ v1.0.38 / plan 175 —— **本机 CID**（客户端身份）。
   *
   * ## 为什么必须带（否则整条 CID 链路是空的）
   *
   * 服务端靠它把 issue 落到 **CID 维度**（`feedback_issues.author_install_id`，
   * JS 属性 `authorClientId` —— 见 ddn-hub `server/app/model/feedback_issue.js:105-111`）
   * ⇒ **不带 ⇒ 「我的反馈」按 CID 查永远是 0 条**（用户批注①：「无法获得登录用户的反馈列表」）。
   *
   * ⚠️ **缺省时由 `createIssue()` 自动取本机 CID**（`services/clientIdentity.getClientId()`）
   *   ⇒ 调用方**不必**关心（单一机制：请求实现只有这一份）。
   */
  clientId?: string;
}

export class IssueAuthRequiredError extends Error {
  constructor() {
    super('需要登录 ddn-hub 账号');
    this.name = 'IssueAuthRequiredError';
  }
}

/**
 * ⭐⭐ v1.0.38 / plan 175 —— **请求失败**（带状态码与路径）。
 *
 * ⚠️ 之前这里抛的是**裸 `Error`** ⇒ 调用方只能靠**正则**去猜状态码
 *   （`FeedbackSegment` 曾用 `/401|需要登录/` 判定游客 ⇒ **把服务端的 403 人话吞了**）。
 * ⇒ 现在错误**自带状态码** ⇒ 调用方用 `instanceof` 精确分类（G16）。
 */
export class IssueRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
  ) {
    super(message);
    this.name = 'IssueRequestError';
  }
}

/**
 * ⭐⭐ v1.0.38 / plan 175 —— **服务端不支持按本机 CID 查询**（人话）。
 *
 * ## 什么时候抛（**只有两种**，其余错误原样抛）
 *
 * 1. 服务端**明确不支持**（404 / 400 / 501）⇒ 端点没上线；
 * 2. 服务端**响应里没有口径标记** ⇒ 老服务端会**静默忽略** `clientId` 参数、
 *    返回**账号维度**的结果 ⇒ 那是**错答案** ⇒ 宁可回退，也不拿它冒充 CID 结果。
 *
 * ⚠️ 这条错误是**回退信号**，不是「彻底失败」⇒ 调用方应回退到账号维度，
 *   并**如实告诉用户**（绝不静默显示 0）。
 */
export class IssueClientScopeUnsupportedError extends Error {
  constructor(message = '服务端暂不支持按本机 CID 查询') {
    super(message);
    this.name = 'IssueClientScopeUnsupportedError';
  }
}

interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
  /**
   * ⭐ v1.0.38 / plan 175 —— **取数口径标记**（服务端给）。
   *
   * ⚠️ 服务端若支持按 CID 查询，必须回一个口径标记（见 `CLIENT_SCOPE_MARKERS`）
   *   ⇒ 客户端才能分辨「这是 CID 维度」与「老服务端静默忽略了参数」。
   */
  scope?: string;
  clientScope?: string;
  clientId?: string;
}

/** 请求结果（**信封 + 数据**）—— plan 175 需要读信封上的口径标记。 */
interface RawResult<T> {
  data: T | null;
  envelope: Envelope<T> | null;
}

async function requestEnvelope<T>(
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
): Promise<RawResult<T>> {
  const auth = await getDdnHubAuthHeaders();
  if (!auth.Authorization) throw new IssueAuthRequiredError();
  // ⭐ `getAccountBaseUrl()` 可指向 dev / 本地账号服务（同 `accountBridge`）
  //   ⇒ 代理的「本地端点」标记由唯一注入点按 host 自动判定，
  //   公网 URL 的 SSRF 判据逐字不变。
  // ⭐⭐⭐ plan 119：传输实现收敛到 `accountFetch`（**一份**），
  //   本仓曾有四份逐字相同的 proxyFetch 副本 ⇒ 改一处忘三处。
  const result = await accountFetch({
    url: `${getAccountBaseUrl()}${path}`,
    method,
    headers: { 'Content-Type': 'application/json', ...auth },
    body,
  });
  // ⭐⭐ v1.0.35 / plan 123 —— **401 与 403 必须分开**。
  //   旧实现把两者都抛成 `IssueAuthRequiredError('需要登录 ddn-hub 账号')`
  //   ⇒ 用户明明已登录，托管弹窗却红条写着「需要登录」（真实反馈截图），
  //   而且**服务端给的人话原因被整条丢掉**。
  //   - 401 ⇒ 确实没登录 / 令牌过期 ⇒ 走 `IssueAuthRequiredError`；
  //   - 403 ⇒ 登录了但**没有权限**（服务端 `canManage` / `instanceId` 判据）
  //     ⇒ **原样透传服务端的人话**（如「只有作者或已认领这条 issue 的人可以托管」
  //     「只能托管到你自己注册过的机器上」）。
  if (result.status === 401) {
    // ⭐⭐ plan 141 —— 带凭证却收到 401 ⇒ 凭证真的失效 ⇒ 走唯一降级入口
    //   （清会话 + 广播 + 提示一次）⇒ 顶栏不再写「已连接」。
    //   ⚠️ 上面「没 Authorization」那条分支不降级：那是「本来就没登录」。
    //   ⚠️ `publicRequest`（无凭证）的 401 不走这里，也不该降级。
    void accountBridgeService.handleAuthFailure();
    throw new IssueAuthRequiredError();
  }
  if (result.status === 403) {
    const denied = (result.json as Envelope<T> | null) ?? null;
    throw new IssueRequestError(
      denied?.msg ||
        denied?.message ||
        '已登录，但没有权限做这件事（服务端没给具体原因）',
      403,
      path,
    );
  }
  // ⭐⭐ **409（冲突）** —— 典型场景：这条已经被**别的客户端**执行完成 / 已被别人托管，
  //   本机再写托管事实没有意义。⚠️ 单独开一支的原因：通用分支的兜底文案会退化成
  //   `HTTP 409（POST /api/v1/…）`（把端点甩给用户看）⇒ 这里给一句**人话**兜底，
  //   服务端给了 `msg` 就原样透传（调用方据 `status === 409` 走「刷新列表 + 清晰提示」）。
  if (result.status === 409) {
    const conflict = (result.json as Envelope<T> | null) ?? null;
    throw new IssueRequestError(
      conflict?.msg ||
        conflict?.message ||
        '这条已经被别的客户端执行完成，不能再托管',
      409,
      path,
    );
  }
  const payload = (result.json as Envelope<T> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    // ⭐ v1.0.34 / plan 111 —— 错误里带上「方法 + 路径」：
    //   裸的 `HTTP 404` 让人无从判断是「路由没有」还是「方法/请求体错了」
    //   （2026-11-12 用户报「崩溃提交还是 404」⇒ 真因就是方法被降级成 GET）。
    const where = `${method} ${path}`;
    throw new IssueRequestError(
      payload?.msg || payload?.message || result.error || `HTTP ${result.status}（${where}）`,
      result.status,
      path,
    );
  }
  return { data: (payload.data ?? null) as T | null, envelope: payload };
}

/**
 * ⭐ 请求的**唯一实现**（plan 175）：返回信封里的 `data`。
 *
 * ⚠️ 传输 / 鉴权 / 错误分类全部在 `requestEnvelope()` 里 ⇒ **一份**。
 */
async function request<T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<T> {
  const result = await requestEnvelope<T>(path, method, body);
  return result.data as T;
}

export async function getMyContributorProfile(): Promise<ContributorProfile> {
  return request<ContributorProfile>('/api/v1/contributors/me', 'GET');
}

/**
 * 「我的 issue」列表（`authorUserId` 过滤，**不过滤 visibility** ⇒ 公共 + 私有都在）。
 *
 * ⭐ plan 122 W5 / ddn-hub `v1.8.14/022` §2 W1 —— 服务端新增 `visibility` 参数（B4）：
 *   ⚠️ **过滤必须在服务端做**（前端过滤会让分页 `total` 失真）。
 */
export async function listMyIssues(query: {
  /** `'private'` = 只看我的私有 issue；缺省 = 全部。 */
  visibility?: 'public' | 'private';
  page?: number;
  pageSize?: number;
} = {}): Promise<{ items: IssueSummary[]; total: number }> {
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? 20));
  if (query.visibility) params.set('visibility', query.visibility);
  const data = await request<{ items?: IssueSummary[]; total?: number; pagination?: { total?: number } }>(
    `/api/v1/user/issues?${params.toString()}`,
    'GET',
  );
  const items = Array.isArray(data?.items) ? data.items : [];
  return { items, total: Number(data?.total ?? data?.pagination?.total ?? items.length) };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * ⭐⭐ v1.0.38 / plan 175 —— 「我的反馈」按**本机 CID** 查询（可切换查询源）
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 为什么要有这一路（用户 2026-12 截图批注①）
 *
 * 「登录已经改成客户端 CID 了，这里无法获得登录用户的反馈列表」——
 * 登录身份自 v1.0.37 / plan 161 §7.5 起就是**本机 CID**
 * （`client_installations.clientId`），而「我的反馈」仍走**账号**维度
 * （`/api/v1/user/issues` ⇒ 服务端按 `authorUserId` 过滤）
 * ⇒ **CID 口径的反馈一条都查不到** ⇒ 计数恒 0、列表恒空。
 *
 * ## 契约（**服务端待定稿** ⇒ 这里集中成一个常量，对齐时只改一处）
 *
 * ```
 * GET /api/v1/client/issues?visibility=&page=&pageSize=&clientId=<CID>
 * Authorization: Bearer <账号令牌>
 * ```
 *
 * ⚠️ 服务端**必须**在响应里回**口径标记**（`scope: 'client'`）
 *   —— 否则客户端无法分辨「CID 维度确实 0 条」与「老服务端静默忽略了 `clientId`」。
 * ⇒ 服务端未上线时（404/400/501，或没有标记）⇒ 客户端**回退账号维度 + 如实提示**，
 *   **绝不静默显示 0**。
 */

/** ⭐ CID 维度「我的反馈」路径（**唯一一处** ⇒ 对齐服务端时只改这里）。 */
export const MY_ISSUES_CLIENT_PATH = '/api/v1/client/issues';

/** 服务端可以用的**口径标记**（归一化后比对；`scope` / `clientScope` 都认）。 */
const CLIENT_SCOPE_MARKERS = new Set(['client', 'cid', 'clientid', 'client-id']);

/** 取数口径（人话）。 */
export type MyIssuesScope = 'client' | 'account';

export interface MyIssuesResult {
  items: IssueSummary[];
  total: number;
  /** ⭐ 本次取数用的口径（界面要如实显示，别让用户以为按 CID 查了）。 */
  scope: MyIssuesScope;
}

/** 归一化口径标记（`Client` / `client_id` / `cid` 都算同一种）。 */
function normalizeScopeMarker(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase().replace(/_/g, '-');
}

/**
 * ⭐ 判定响应**是不是 CID 口径**。
 *
 * ⚠️ 判据**只看服务端给的标记**（客户端不推断）：
 * - `scope` / `clientScope` ∈ {client, cid, …} ⇒ 是；
 * - 或响应回显的 `clientId` **等于**我们发的那枚 ⇒ 是；
 * - 其它（含**没有**标记）⇒ **不是** ⇒ 老服务端静默忽略了参数 ⇒ 拿它冒充 CID 结果是错的。
 */
export function resolveMyIssuesScope(
  envelope: { scope?: string; clientScope?: string; clientId?: string } | null,
  data: { scope?: string; clientScope?: string; clientId?: string } | null,
  requestedClientId: string,
): MyIssuesScope | null {
  const markers = [envelope?.scope, envelope?.clientScope, data?.scope, data?.clientScope];
  for (const marker of markers) {
    if (CLIENT_SCOPE_MARKERS.has(normalizeScopeMarker(marker))) return 'client';
  }
  const echoed = [envelope?.clientId, data?.clientId];
  for (const value of echoed) {
    if (String(value ?? '').trim() && String(value).trim() === requestedClientId) return 'client';
  }
  return null;
}

/**
 * ⭐⭐ 「我的反馈」按**本机 CID** 取（服务端未上线时抛 `IssueClientScopeUnsupportedError`）。
 *
 * @param query.clientId 本机 CID（`services/clientIdentity.getClientId()`）
 */
export async function listMyIssuesByClient(query: {
  clientId: string;
  visibility?: 'public' | 'private';
  page?: number;
  pageSize?: number;
}): Promise<MyIssuesResult> {
  const clientId = String(query.clientId || '').trim();
  if (!clientId) throw new IssueClientScopeUnsupportedError('读不到本机 CID，无法按 CID 查询');
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? 20));
  if (query.visibility) params.set('visibility', query.visibility);
  params.set('clientId', clientId);
  const path = `${MY_ISSUES_CLIENT_PATH}?${params.toString()}`;

  let raw: RawResult<{
    items?: IssueSummary[];
    total?: number;
    pagination?: { total?: number };
    scope?: string;
    clientScope?: string;
    clientId?: string;
  }>;
  try {
    raw = await requestEnvelope(path, 'GET');
  } catch (error) {
    // ⚠️ 只有「明确不支持」才回退；401（未登录）/ 403（没权限）**原样抛**
    //   ⇒ 服务端给的人话不会被吞（G16）。
    if (error instanceof IssueRequestError && [400, 404, 501].includes(error.status)) {
      throw new IssueClientScopeUnsupportedError();
    }
    throw error;
  }

  const scope = resolveMyIssuesScope(raw.envelope, raw.data, clientId);
  if (scope !== 'client') {
    // ⚠️ 老服务端静默忽略了 `clientId` ⇒ 返回的是**账号维度**结果 ⇒ 拒绝冒充。
    throw new IssueClientScopeUnsupportedError();
  }
  const items = Array.isArray(raw.data?.items) ? raw.data.items : [];
  return {
    items,
    total: Number(raw.data?.total ?? raw.data?.pagination?.total ?? items.length),
    scope: 'client',
  };
}

/**
 * ⭐ **owner-only 详情**（ddn-hub `v1.8.14/022` §2 W1 · B3）。
 *
 * ## 为什么必须有
 *
 * 现有公开详情走 `_findPublicIssue`（服务端 `feedbackIssue.js:885`）⇒ 对私有 issue **404**
 * ⇒ 私有 issue 在**两端点进去都是「issue 不存在」** ⇒ 「跨端可见」在这一步就断。
 *
 * ⚠️ 非作者访问 ⇒ **404**（不用 403，避免被探测存在性 —— W0.4 错误码）。
 */
export async function getMyIssue(publicNo: string): Promise<IssueDetail> {
  return request<IssueDetail>(`/api/v1/user/issues/${encodeURIComponent(publicNo)}`, 'GET');
}

/**
 * ⭐ **写托管事实**（ddn-hub `v1.8.14/022` §2 W1 · S3）。
 *
 * 幂等：同一 `publicNo` 重复 POST = 覆盖写，无副作用。
 * ⚠️ 这不是「执行」—— 它只写**意图层**（服务端）；执行由本机 sidecar 定向领取。
 */
export async function setManaged(
  publicNo: string,
  payload: {
    mgEnabled: boolean;
    mgMode?: 'urgent' | 'normal' | 'scheduled';
    notBefore?: string | null;
    assigneeId?: string | null;
    instanceId?: string | null;
  },
): Promise<{ autoManage?: AutoManagePayload | null }> {
  return request<{ autoManage?: AutoManagePayload | null }>(
    `/api/v1/issues/${encodeURIComponent(publicNo)}/managed`,
    'POST',
    payload,
  );
}

/**
 * ⭐ v1.0.34 / plan 121 —— **公开反馈队列**（**免登录**）。
 *
 * ## 为什么要有这条路
 *
 * 用户 2026-11-14 报：「用户等级阻碍了用户看到所有反馈列表吗？当前是系统管理员 admin，
 * 居然也看不到任何错误反馈信息」「等级不够无法认领，但是**不能不让看吧**」。
 *
 * ⇒ 设备令牌链路（`/api/v1/agent/issues`）需要**贡献者等级**，没达标就连门都进不去
 *   ⇒ 界面只剩一条让人无路可走的报错。
 * ⇒ 降级到**公开只读**队列：任何人（含未登录）都能看见反馈，**只是不能认领**。
 *
 * ⚠️ 公开列表只含 `visibility='public'` 的条目（私有崩溃报告不在其中）。
 * ⚠️ 公开列表**没有** `claimable` 字段 ⇒ 降级态一律**禁用认领**（客户端不复制判据）。
 */
export interface PublicIssueItem {
  publicNo: string;
  type: string;
  status: string;
  priority: number;
  title: string;
  bodyMd?: string;
  authorAlias?: string | null;
  labels?: string[];
  voteCount?: number;
  commentCount?: number;
  firstResponseAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export async function listPublicIssues(query: {
  type?: string;
  status?: string;
  keyword?: string;
  pageSize?: number;
} = {}): Promise<{ items: PublicIssueItem[]; total: number }> {
  const params = new URLSearchParams();
  if (query.type) params.set('type', query.type);
  if (query.status) params.set('status', query.status);
  if (query.keyword) params.set('q', query.keyword);
  params.set('pageSize', String(query.pageSize ?? 50));
  const data = await publicRequest<{ items?: PublicIssueItem[]; pagination?: { total?: number } }>(
    `/api/v1/public/issues?${params.toString()}`,
  );
  const items = Array.isArray(data?.items) ? data.items : [];
  return { items, total: Number(data?.pagination?.total ?? items.length) };
}

async function publicRequest<T>(path: string): Promise<T> {
  const result = await accountFetch({
    url: `${getAccountBaseUrl()}${path}`,
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });
  const payload = (result.json as Envelope<T> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    throw new Error(payload?.msg || payload?.message || result.error || `HTTP ${result.status}`);
  }
  return payload.data as T;
}

export async function getIssue(publicNo: string): Promise<IssueDetail> {
  return publicRequest<IssueDetail>(`/api/v1/public/issues/${encodeURIComponent(publicNo)}`);
}

export async function createIssue(input: CreateIssueInput): Promise<{ publicNo: string; url?: string }> {
  const body: CreateIssueInput = { ...input };
  if (!body.clientId) {
    // ⚠️ 取不到 CID（web 模式 / sidecar 未起）⇒ **不带**，**不阻塞创建**
    //   ⇒ 服务端按账号维度落库（老行为不变）。
    const cid = await getClientId().catch(() => null);
    if (cid) body.clientId = cid;
  }
  return request<{ publicNo: string; url?: string }>('/api/v1/issues', 'POST', body);
}

export async function claimIssue(publicNo: string): Promise<{ status?: string }> {
  return request<{ status?: string }>(`/api/v1/issues/${encodeURIComponent(publicNo)}/claim`, 'POST');
}

export async function addIssueComment(publicNo: string, content: string): Promise<IssueComment> {
  return request<IssueComment>(`/api/v1/issues/${encodeURIComponent(publicNo)}/comments`, 'POST', { content });
}

export async function voteIssue(publicNo: string, on: boolean): Promise<{ voteCount?: number }> {
  return request<{ voteCount?: number }>(
    `/api/v1/issues/${encodeURIComponent(publicNo)}/vote`,
    on ? 'POST' : 'DELETE',
  );
}

export async function answerIssue(publicNo: string, answers: Record<string, unknown>): Promise<void> {
  await request(`/api/v1/issues/${encodeURIComponent(publicNo)}/answers`, 'POST', { answers });
}

export async function reopenIssue(publicNo: string, reason: string): Promise<void> {
  await request(`/api/v1/issues/${encodeURIComponent(publicNo)}/reopen`, 'POST', { reason });
}
