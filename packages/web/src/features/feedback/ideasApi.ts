/**
 * features/feedback/ideasApi.ts —— 创意取数 + 认领（plan 099 / §22 W-C · plan 113 可认领）
 *
 * 创意是 ddn-hub 的 **CMS 内容**（`postType=idea`）。
 *
 * ⭐ **plan 113：创意不再只读** —— 达标即可**认领**，走**既有**端点
 *   `POST /api/v1/cms/posts/:postId/claim`（**要的是源帖 id `sourcePostId`**，
 *   不是公开帖 id `publishedPostId`）⇒ 服务端在事务里建**远端项目**。
 *   ⇒ 「创意下沉为 issue」那条链路**取消**（同一诉求不该在两张表各有一份状态）。
 *
 * ⭐ **口径纪律**：推进状态（投票中 / 已达标）由**服务端给的字段**推出
 *   （`likes` + `voteBaseCount` vs `voteThreshold`），**不在客户端另造阈值**；
 *   但**能不能认领以服务端为准**（服务端 422 时原样展示它的原因）。
 *
 * @module features/feedback/ideasApi
 */
import { accountBridgeService, getDdnHubAuthHeaders } from '../../services/accountBridge';
import { getAccountBaseUrl } from '../../services/ddnHubConfig';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from '../../services/http/accountFetch';
import type { FeedbackIdea, FeedbackIdeaClaimResult, IdeaProgress, IdeaProgressStep } from './types';

interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
}

/** 客户端可见的「我的认领申请」状态（服务端 `PostImplementationApplication`）。 */
export interface ClaimApplicationSummary {
  id: number;
  postId: number;
  status: 'pending' | 'accepted' | 'implemented' | 'rejected' | 'withdrawn' | string;
  claimMode?: 'direct' | 'approval' | string;
  plan?: string;
  reviewRemark?: string | null;
  projectUuid?: string | null;
  createdAt?: string;
  reviewedAt?: string;
}

/**
 * 票数未达标 ⇒ 服务端 422「可提交申请，由平台审批认领」。
 * 用独立错误类型把「这条路要走申请」和别的失败（网络 / 已被认领 / 权限）分开，
 * 界面据此给出**提交申请**按钮，而不是只丢一句失败。
 */
export class ClaimApprovalRequiredError extends Error {
  readonly needsApproval = true;
  constructor(message: string) {
    super(message);
    this.name = 'ClaimApprovalRequiredError';
  }
}

export function isClaimApprovalRequired(error: unknown): boolean {
  if (!error) return false;
  if ((error as { needsApproval?: boolean })?.needsApproval === true) return true;
  const text = error instanceof Error ? error.message : String(error);
  return /票数未达标|无法直接认领|可提交申请/.test(text);
}

interface RawIdeaPost {
  /** ⭐ 详情接口按 `publishedPostId` 取正文（不是 `sourcePostId`）。 */
  publishedPostId?: number;
  sourcePostId?: number;
  id?: number;
  title?: string;
  summary?: string;
  slug?: string;
  categoryId?: number | string;
  categorySlug?: string | null;
  publishedAt?: string;
  author?: string | null;
  likes?: number;
  voteBaseCount?: number;
  voteThreshold?: number | null;
  status?: string;
  /** ⭐ plan 199：服务端进度投影（公开详情已附；列表可能不带）。 */
  progress?: unknown;
}

interface RawCategory {
  id?: number | string;
  name?: string;
  title?: string;
  children?: RawCategory[];
}

/** 公开 GET（不需要登录）—— 与 `services/issues/issueClient.ts` 的 `publicRequest` 同范式。 */
async function publicGet<T>(path: string): Promise<T> {
  // ⭐⭐⭐ plan 119：传输实现收敛到 `accountFetch`（**一份**）——
  //   本仓曾有四份逐字相同的 proxyFetch 副本 ⇒ 改一处忘三处。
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

/** 展平分类树 → `id → 名称` 映射（分类名必须来自服务端，不在前端硬编码）。 */
export function flattenCategoryNames(nodes: RawCategory[] | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  const walk = (list: RawCategory[] | undefined) => {
    (list || []).forEach(node => {
      if (node?.id !== undefined && node?.id !== null) {
        map[String(node.id)] = String(node.name || node.title || '');
      }
      walk(node.children);
    });
  };
  walk(nodes);
  return map;
}

/** 展示票数 = 票数基数 + 带权票数（服务端注释：两者分开给，前端自己加）。 */
export function ideaVoteCount(post: RawIdeaPost): number {
  return Number(post?.voteBaseCount || 0) + Number(post?.likes || 0);
}

/**
 * ⭐ 推进状态（只读推算，阈值来自服务端 `voteThreshold`）：
 * - `archived` = 服务端状态是归档；
 * - `shipped`  = 已发布且**没有**在投票（服务端未提供阈值 ⇒ 视作已定稿）；
 * - `hit`      = 票数 ≥ 服务端达标线；
 * - `voting`   = 其余（还在投票）。
 */
export function deriveIdeaStatus(post: RawIdeaPost): string {
  const status = String(post?.status || '').toLowerCase();
  if (status === 'archived') return 'archived';
  const threshold = post?.voteThreshold;
  const votes = ideaVoteCount(post);
  if (threshold === null || threshold === undefined) {
    return status === 'published' ? 'shipped' : 'voting';
  }
  if (votes >= Number(threshold)) return 'hit';
  return status === 'published' ? 'voting' : 'voting';
}

/** 拉取创意列表（公开读取）。 */
export async function fetchIdeas(pageSize = 50): Promise<{ items: FeedbackIdea[]; total: number }> {
  const data = await publicGet<{ items?: RawIdeaPost[]; total?: number }>(
    `/api/v1/cms/public/posts?postType=idea&page=1&pageSize=${pageSize}`,
  );
  const categories = await fetchIdeaCategoryNames();
  const items = (data?.items || []).map(post => ({
    id: String(post.publishedPostId ?? post.sourcePostId ?? post.id ?? ''),
    // ⚠️ 认领端点要的是 **源帖 id**（`cms_posts.id`）—— 公开列表给的是发布帖 id。
    //    之前这里只留了 `publishedPostId` ⇒ 认领会打错 id（plan 113 §1.2 坑 ①）。
    sourceId: String(post.sourcePostId ?? post.id ?? ''),
    slug: post.slug || undefined,
    categorySlug: post.categorySlug || undefined,
    title: String(post.title || ''),
    summary: String(post.summary || ''),
    category: categories[String(post.categoryId ?? '')] || post.categorySlug || '',
    votes: ideaVoteCount(post),
    ...(typeof post.voteThreshold === 'number' ? { threshold: post.voteThreshold } : {}),
    author: post.author || '',
    status: deriveIdeaStatus(post),
    // ⭐ plan 199：服务端给了 `progress` 就带上；没给保持 null（走旧字段兜底）。
    progress: normalizeIdeaProgress(post.progress),
  }));
  return { items, total: Number(data?.total ?? items.length) };
}

/**
 * ⭐ plan 199 —— 服务端进度投影**归一化**（契约冻结：ddn-hub v1.8.19 plan 061 §6 W6）。
 *
 * 只做形状校验与缺省兜底，**不推导阶段 / 不补时间线**（单一真相源在服务端）。
 * 任何非法 / 缺失输入都返回 `null` ⇒ 调用方走旧字段兜底，绝不抛错（G-199-5）。
 */
export function normalizeIdeaProgress(raw: unknown): IdeaProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const stage = typeof value.stage === 'string' ? value.stage.trim() : '';
  if (!stage) return null;

  const steps: IdeaProgressStep[] = Array.isArray(value.steps)
    ? value.steps
      .map(step => {
        const item = (step && typeof step === 'object' ? step : {}) as Record<string, unknown>;
        const id = String(item.id ?? '').trim();
        if (!id) return null;
        return {
          id,
          label: String(item.label ?? id),
          state: String(item.state ?? 'todo'),
        } as IdeaProgressStep;
      })
      .filter((step): step is IdeaProgressStep => Boolean(step))
    : [];

  const timeline = Array.isArray(value.timeline)
    ? value.timeline
      .map(event => {
        const item = (event && typeof event === 'object' ? event : {}) as Record<string, unknown>;
        const at = typeof item.at === 'string' ? item.at : '';
        const text = typeof item.text === 'string' ? item.text : '';
        if (!at || !text) return null;
        return { at, ...(typeof item.type === 'string' ? { type: item.type } : {}), text };
      })
      .filter((event): event is { at: string; type?: string; text: string } => Boolean(event))
    : [];

  const projectRaw = value.project && typeof value.project === 'object'
    ? (value.project as Record<string, unknown>)
    : null;
  const applicationRaw = value.application && typeof value.application === 'object'
    ? (value.application as Record<string, unknown>)
    : null;

  return {
    stage,
    ...(typeof value.stageLabel === 'string' ? { stageLabel: value.stageLabel } : {}),
    ...(Number.isFinite(Number(value.votes)) ? { votes: Number(value.votes) } : {}),
    ...(Number.isFinite(Number(value.threshold)) ? { threshold: Number(value.threshold) } : {}),
    project: projectRaw
      ? {
        uuid: typeof projectRaw.uuid === 'string' ? projectRaw.uuid : null,
        ...(typeof projectRaw.stage === 'string' ? { stage: projectRaw.stage } : {}),
        ...(typeof projectRaw.owner === 'string' || projectRaw.owner === null
          ? { owner: (projectRaw.owner as string | null) ?? null }
          : {}),
        ...(Number.isFinite(Number(projectRaw.tasksDone)) ? { tasksDone: Number(projectRaw.tasksDone) } : {}),
        ...(Number.isFinite(Number(projectRaw.tasksTotal)) ? { tasksTotal: Number(projectRaw.tasksTotal) } : {}),
      }
      : null,
    application: applicationRaw
      ? {
        slug: typeof applicationRaw.slug === 'string' ? applicationRaw.slug : null,
        online: Boolean(applicationRaw.online),
        url: typeof applicationRaw.url === 'string' ? applicationRaw.url : null,
        folder: typeof applicationRaw.folder === 'string' ? applicationRaw.folder : null,
      }
      : null,
    timeline,
    steps,
  };
}

/**
 * 从公开详情响应里取进度投影（与 `extractIdeaBody` 同源：详情接口实测形状）。
 * 服务端在 `data.progress` 附加（061 W3），兼容 `data.post.progress`。
 */
export function extractIdeaProgress(data: unknown): IdeaProgress | null {
  if (!data || typeof data !== 'object') return null;
  const envelope = data as Record<string, unknown>;
  const root = (envelope.post && typeof envelope.post === 'object' ? envelope.post : envelope) as Record<string, unknown>;
  return normalizeIdeaProgress(root.progress ?? envelope.progress);
}

/**
 * ⭐ plan 199 —— 取单条创意**进度投影**（详情四段用）。
 *
 * 列表接口不带 `progress` ⇒ 选中详情时按 `publishedPostId` 拉公开详情，失败再按 slug 兜底；
 * 两路都拿不到返回 `null`（界面走旧字段兜底，不抛错）。
 */
export async function fetchIdeaProgress(lookup: string | IdeaSpecLookup): Promise<IdeaProgress | null> {
  const query: IdeaSpecLookup = typeof lookup === 'string' ? { postId: lookup } : (lookup || {});
  const postId = String(query.postId ?? '').trim();
  const slug = String(query.slug ?? '').trim();

  if (postId) {
    try {
      const data = await publicGet<Record<string, unknown>>(
        `/api/v1/cms/public/posts/${encodeURIComponent(postId)}`,
      );
      const progress = extractIdeaProgress(data);
      if (progress) return progress;
    } catch {
      // 继续尝试 slug 兜底
    }
  }

  if (slug) {
    const params = new URLSearchParams({ slug });
    if (query.categorySlug) params.set('categorySlug', String(query.categorySlug));
    try {
      const data = await publicGet<Record<string, unknown>>(
        `/api/v1/cms/public/posts/by-slug?${params.toString()}`,
      );
      return extractIdeaProgress(data);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 带登录态打账号服务的统一出口（直认领 / 提交审批申请 / 我的申请共用一份错误与 401 处理）。
 */
async function authedRequest<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: unknown,
): Promise<T> {
  const auth = await getDdnHubAuthHeaders();
  if (!auth.Authorization) throw new Error('需要登录 ddn-hub 账号');

  const result = await accountFetch({
    url: `${getAccountBaseUrl()}${path}`,
    method,
    headers: body === undefined ? { ...auth } : { 'Content-Type': 'application/json', ...auth },
    body,
  });

  // ⭐⭐ plan 141 —— 带凭证的 401 ⇒ 凭证真的失效 ⇒ 走唯一降级入口
  //   （清会话 + 广播 + 提示一次）。放在通用失败判定之前：否则 401 会被折叠成
  //   一句普通 Error，用户只看到「认领失败」而顶栏还写着「已连接」。
  //   ⚠️ 上面「没 Authorization」的分支不降级：那是「本来就没登录」。
  if (result.status === 401) {
    void accountBridgeService.handleAuthFailure();
  }

  const payload = (result.json as Envelope<T> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    // ⭐ 服务端的原文直接抛给界面（票数未达标 / 已被他人认领 / 权限不足 …）。
    throw new Error(payload?.msg || payload?.message || result.error || `HTTP ${result.status}`);
  }
  if (!payload.data) {
    throw new Error('服务端没有返回数据');
  }
  return payload.data;
}

/**
 * ⭐ 认领一条创意（plan 113）—— 走 ddn-hub **既有**端点。
 *
 * - 端点：`POST /api/v1/cms/posts/:postId/claim`（**用户登录态**鉴权，不需要设备令牌）；
 * - `postId` 必须是**源帖 id**（`sourcePostId`）；
 * - `plan`（实现计划）**必填** —— 服务端契约如此，客户端照抄；
 * - 服务端 422「票数未达标」时抛 {@link ClaimApprovalRequiredError} 并**原样保留原因**
 *   ⇒ 界面给出「提交认领申请」入口；客户端**不自己判达标**（两处判据必然漂移）。
 */
export async function claimIdea(sourcePostId: string, plan: string): Promise<FeedbackIdeaClaimResult> {
  const postId = String(sourcePostId || '').trim();
  if (!postId) throw new Error('缺少创意编号');
  const trimmedPlan = String(plan || '').trim();
  if (!trimmedPlan) throw new Error('请先写下你的实现计划');

  let data: FeedbackIdeaClaimResult;
  try {
    data = await authedRequest<FeedbackIdeaClaimResult>(
      `/api/v1/cms/posts/${encodeURIComponent(postId)}/claim`,
      'POST',
      { plan: trimmedPlan },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isClaimApprovalRequired(message)) {
      throw new ClaimApprovalRequiredError(message);
    }
    throw error;
  }
  if (!data?.project?.uuid) {
    throw new Error('认领结果里没有项目信息');
  }
  return data;
}

/**
 * ⭐ 票数未达标时**提交认领申请**，由平台审批（与服务端 `submitClaimRequest` 对齐）。
 *
 * - 端点：`POST /api/v1/cms/posts/:postId/claim-request`；
 * - 申请落 `pending`，平台在 `/platform/review/claims` 批准后才建项目；
 * - 不偷偷替用户切换动作：用户明确点「提交认领申请」才调它。
 */
export async function submitClaimRequest(
  sourcePostId: string,
  plan: string,
): Promise<ClaimApplicationSummary> {
  const postId = String(sourcePostId || '').trim();
  if (!postId) throw new Error('缺少创意编号');
  const trimmedPlan = String(plan || '').trim();
  if (!trimmedPlan) throw new Error('请先写下你的实现计划');

  const data = await authedRequest<ClaimApplicationSummary>(
    `/api/v1/cms/posts/${encodeURIComponent(postId)}/claim-request`,
    'POST',
    { plan: trimmedPlan },
  );
  if (!data?.id) {
    throw new Error('认领申请结果里没有申请编号');
  }
  return data;
}

/** 我提交过的认领申请（展示「审批中 / 已驳回及原因 / 已认领」）。 */
export async function fetchMyClaimRequests(pageSize = 50): Promise<ClaimApplicationSummary[]> {
  try {
    const auth = await getDdnHubAuthHeaders();
    if (!auth.Authorization) return [];
    const data = await authedRequest<{ items?: ClaimApplicationSummary[] }>(
      `/api/v1/cms/post-implementation-applications/mine?page=1&pageSize=${pageSize}`,
      'GET',
    );
    // 只认真正的应用行（有 postId + status），避免代理桩/异常响应把创意列表误当成申请列表
    return (data?.items || []).filter(
      item => item && Number.isFinite(Number(item.postId)) && typeof item.status === 'string',
    );
  } catch (error) {
    if (error instanceof Error && /需要登录/.test(error.message)) return [];
    throw error;
  }
}

/** 创意正文查询参数：`publishedPostId` 是详情接口路径参数，`slug` 用于按页面地址兜底。 */
export interface IdeaSpecLookup {
  /** 公开帖 id（`publishedPostId`）—— ⚠️ 不是认领用的 `sourcePostId`。 */
  postId?: string | number;
  /** 详情页 `/ideas/:categorySlug/:slug` 的 slug。 */
  slug?: string | null;
  categorySlug?: string | null;
}

/**
 * 从公开详情响应里提取 Markdown 正文（2026-12-29 对照 limschain.com 线上接口实测）。
 *
 * 线上 `GET /api/v1/cms/public/posts/:publishedPostId`（以及 `by-slug`）返回的真身是：
 * `{ status: 0, data: { publishedPostId, summary, renderInput: { title, content, ... } } }`
 * ⇒ 正文在 **`data.renderInput.content`**（Markdown），顶层并没有 `contentMd` / `bodyMd`。
 * 之前只读顶层字段，所以永远拿不到正文，执行员工只收到「简介 + 实现计划」。
 */
export function extractIdeaBody(data: unknown): string | null {
  const envelope = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const root = (envelope.post && typeof envelope.post === 'object' ? envelope.post : envelope) as Record<string, unknown>;
  const renderInput = (root.renderInput && typeof root.renderInput === 'object'
    ? root.renderInput
    : {}) as Record<string, unknown>;
  const candidates = [
    renderInput.content,
    renderInput.contentMarkdown,
    renderInput.contentMd,
    root.contentMd,
    root.bodyMd,
    root.contentMarkdown,
    root.content,
    root.body,
    root.markdown,
    root.detail,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * 取创意**正文**（落盘到项目 `docs/创意方案.md`，供执行员工读取完整方案）。
 *
 * - 先按 `publishedPostId` 打详情接口；拿不到再按 `/ideas/:categorySlug/:slug` 的 slug 兜底；
 * - 取不到正文时返回 `null`，由 `prepareIdeaProject` **显式报错并阻止派工**
 *   （绝不用「简介 + 实现计划」冒充完整创意方案）。
 */
export async function fetchIdeaSpec(lookup: string | IdeaSpecLookup): Promise<string | null> {
  const query: IdeaSpecLookup = typeof lookup === 'string' ? { postId: lookup } : (lookup || {});
  const postId = String(query.postId ?? '').trim();
  const slug = String(query.slug ?? '').trim();

  if (postId) {
    try {
      const data = await publicGet<Record<string, unknown>>(
        `/api/v1/cms/public/posts/${encodeURIComponent(postId)}`,
      );
      const body = extractIdeaBody(data);
      if (body) return body;
    } catch {
      // 继续尝试 slug 兜底
    }
  }

  if (slug) {
    const params = new URLSearchParams({ slug });
    if (query.categorySlug) params.set('categorySlug', String(query.categorySlug));
    try {
      const data = await publicGet<Record<string, unknown>>(
        `/api/v1/cms/public/posts/by-slug?${params.toString()}`,
      );
      return extractIdeaBody(data);
    } catch {
      return null;
    }
  }
  return null;
}

/** 创意详情页地址（供方案文档与任务说明溯源，基于 ddn-hub 账号站点配置）。 */
export function ideaPublicUrl(lookup: IdeaSpecLookup): string | null {
  const slug = String(lookup.slug ?? '').trim();
  if (!slug) return null;
  const base = getAccountBaseUrl().replace(/\/+$/, '');
  const category = String(lookup.categorySlug ?? '').trim();
  return category
    ? `${base}/ideas/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`
    : `${base}/ideas/${encodeURIComponent(slug)}`;
}

/** 分类名映射（服务端分类树；失败不致命 —— 降级为显示 slug）。 */
export async function fetchIdeaCategoryNames(): Promise<Record<string, string>> {
  try {
    const data = await publicGet<{ items?: RawCategory[]; tree?: RawCategory[] }>(
      '/api/v1/cms/public/categories?typeFilter=idea',
    );
    return flattenCategoryNames(data?.items || data?.tree || []);
  } catch {
    return {};
  }
}
