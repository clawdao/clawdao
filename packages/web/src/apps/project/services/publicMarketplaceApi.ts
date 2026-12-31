/**
 * apps/project/services/publicMarketplaceApi.ts —— 发现 ›「应用」页签（已发布内容）
 *
 * 数据源：`GET /api/v1/marketplace/asset`（ddn-hub 公开市场，只返回 `status='active'`）。
 * 用途：为发现 ›「应用」页签提供「已上架 n」计数与状态条；市场浏览 / 详情 / 安装
 *      由客户端内嵌的 `DdnHubMarketplaceView` 承担，不把链接跳出到官网。
 * 这里展示的是**用户主动提交、审核通过后上架到平台市场**的内容：
 * 应用 / 技能 / MCP / 员工 / 提示词 / 组织模板，不限于「应用实例」。
 *
 * ⚠️ 为什么不再用 `/api/v1/public/apps`：
 *   该接口只投影 `app_instance`（项目验收后生成的应用实例），本地开发库没有
 *   实例 ⇒ 永远空列表；且无法覆盖员工 / 技能 / MCP 等已发布内容。
 *   `/api/v1/marketplace/asset` 才是市场里真实在架的资产（本地开发库的 mock
 *   数据也在其中）。
 *
 * ⚠️ 取数唯一出口 = `accountFetch`（sidecar 代理，绕开 CORS；见 services/http/accountFetch.ts）。
 * 传输失败 / 非 2xx / 业务错误一律抛出**人话**，由发现页显式显示失败态（不静默当空列表）。
 *
 * @module apps/project/services/publicMarketplaceApi
 */
import { accountFetch } from '../../../services/http/accountFetch';
import { getAccountBaseUrl } from '../../../services/ddnHubConfig';

/** 每页条数（服务端上限 50）。 */
export const MARKETPLACE_ASSET_PAGE_SIZE = 50;
/** 最多翻页次数，避免异常响应导致无限请求。 */
const MAX_PAGES = 20;

export interface PublicMarketAsset {
  uuid: string;
  /** app / skill / mcp / prompt / employee / template；未知类型原样保留。 */
  type: string;
  slug: string;
  name: string;
  description: string;
  author: string;
  version: string;
  category: string;
  tags: string[];
  icon: string;
  projectUuid: string | null;
}

interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
  error?: string;
}

interface AssetPage {
  items?: unknown[];
  totalPages?: number;
}

export function normalizePublicMarketAsset(raw: unknown): PublicMarketAsset | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const slug = typeof item.slug === 'string' ? item.slug.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!slug && !name) return null;
  // 公开接口只该返回 active；若上游混入草稿 / 待审 / 下架，这里也不展示。
  if (typeof item.status === 'string' && item.status !== 'active') return null;
  const rawType = typeof item.type === 'string' ? item.type.trim() : '';
  const uuid = typeof item.uuid === 'string' ? item.uuid.trim() : '';
  const description =
    typeof item.description === 'string'
      ? item.description
      : typeof item.desc === 'string'
        ? item.desc
        : '';
  return {
    uuid: uuid || slug || name,
    type: rawType || 'app',
    slug: slug || name,
    name: name || slug,
    description,
    author: typeof item.author === 'string' ? item.author.trim() : '',
    version: typeof item.version === 'string' ? item.version.trim() : '',
    category: typeof item.category === 'string' ? item.category.trim() : '',
    tags: Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
    icon: typeof item.icon === 'string' ? item.icon : '',
    projectUuid: typeof item.projectUuid === 'string' && item.projectUuid ? item.projectUuid : null,
  };
}

function assetPageUrl(page: number): string {
  const base = getAccountBaseUrl().replace(/\/+$/, '');
  return `${base}/api/v1/marketplace/asset?page=${page}&pageSize=${MARKETPLACE_ASSET_PAGE_SIZE}&sort=latest`;
}

export async function fetchPublicMarketplaceAssets(): Promise<PublicMarketAsset[]> {
  const collected: PublicMarketAsset[] = [];
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && page <= MAX_PAGES) {
    const result = await accountFetch({
      url: assetPageUrl(page),
      method: 'GET',
    });
    if (result.status === 0) {
      throw new Error(result.error || '连不上市场服务，请稍后重试');
    }
    const payload = (result.json as Envelope<AssetPage | unknown[]> | null) ?? null;
    if (result.status < 200 || result.status >= 300 || !payload) {
      throw new Error('已发布内容暂时取不到，请稍后重试');
    }
    if (payload.status !== 0) {
      throw new Error(
        payload.msg || payload.message || payload.error || '已发布内容暂时取不到，请稍后重试',
      );
    }
    const data = payload.data;
    const rawItems = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
    for (const raw of rawItems) {
      const normalized = normalizePublicMarketAsset(raw);
      if (normalized) collected.push(normalized);
    }
    const reportedPages =
      data && !Array.isArray(data) && typeof data.totalPages === 'number'
        ? data.totalPages
        : 1;
    totalPages = Number.isFinite(reportedPages) && reportedPages > 0 ? reportedPages : 1;
    if (rawItems.length === 0) break;
    page += 1;
  }

  return collected;
}
