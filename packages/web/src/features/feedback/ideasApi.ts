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
import type { FeedbackIdea, FeedbackIdeaClaimResult } from './types';

interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
}

interface RawIdeaPost {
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
    title: String(post.title || ''),
    summary: String(post.summary || ''),
    category: categories[String(post.categoryId ?? '')] || post.categorySlug || '',
    votes: ideaVoteCount(post),
    author: post.author || '',
    status: deriveIdeaStatus(post),
  }));
  return { items, total: Number(data?.total ?? items.length) };
}

/**
 * ⭐ 认领一条创意（plan 113）—— 走 ddn-hub **既有**端点。
 *
 * - 端点：`POST /api/v1/cms/posts/:postId/claim`（**用户登录态**鉴权，不需要设备令牌）；
 * - `postId` 必须是**源帖 id**（`sourcePostId`）；
 * - `plan`（实现计划）**必填** —— 服务端契约如此，客户端照抄；
 * - 服务端 422 时**原样抛出它的原因**（例如「票数未达标（15/100），无法直接认领…」）
 *   ⇒ 客户端**不自己判达标**（两处判据必然漂移）。
 */
export async function claimIdea(sourcePostId: string, plan: string): Promise<FeedbackIdeaClaimResult> {
  const postId = String(sourcePostId || '').trim();
  if (!postId) throw new Error('缺少创意编号');
  const trimmedPlan = String(plan || '').trim();
  if (!trimmedPlan) throw new Error('请先写下你的实现计划');

  const auth = await getDdnHubAuthHeaders();
  if (!auth.Authorization) throw new Error('需要登录 ddn-hub 账号');

  const result = await accountFetch({
    url: `${getAccountBaseUrl()}/api/v1/cms/posts/${encodeURIComponent(postId)}/claim`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body: { plan: trimmedPlan },
  });

  // ⭐⭐ plan 141 —— 带凭证的 401 ⇒ 凭证真的失效 ⇒ 走唯一降级入口
  //   （清会话 + 广播 + 提示一次）。放在通用失败判定之前：否则 401 会被折叠成
  //   一句普通 Error，用户只看到「认领失败」而顶栏还写着「已连接」。
  //   ⚠️ 上面「没 Authorization」的分支不降级：那是「本来就没登录」。
  if (result.status === 401) {
    void accountBridgeService.handleAuthFailure();
  }

  const payload = (result.json as Envelope<FeedbackIdeaClaimResult> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    // ⭐ 服务端的原文直接抛给界面（票数未达标 / 已被他人认领 / 权限不足 …）。
    throw new Error(payload?.msg || payload?.message || result.error || `HTTP ${result.status}`);
  }
  if (!payload.data?.project?.uuid) {
    throw new Error('认领结果里没有项目信息');
  }
  return payload.data;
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
