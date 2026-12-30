/**
 * apps/project/services/publicAppsApi.ts —— 发现 › 应用（已上架应用公开列表）
 *
 * 消费 ddn-hub v1.8.19 plan 061 W3：`GET /api/v1/public/apps`
 * （`app_instances.status='active'` 且项目未删除；字段 slug/name/desc/ideaId/projectUuid/url/online）。
 *
 * ⚠️ 取数唯一出口 = `accountFetch`（sidecar 代理，绕开 CORS；见 services/http/accountFetch.ts）。
 * 只做形状归一化，接口缺失 / 非法字段返回空列表，不抛错（发现页不因应用段崩）。
 *
 * @module apps/project/services/publicAppsApi
 */
import { accountFetch } from '../../../services/http/accountFetch';
import { getAccountBaseUrl } from '../../../services/ddnHubConfig';

export interface PublicApp {
  slug: string;
  name: string;
  desc: string;
  ideaId: number | null;
  projectUuid: string | null;
  url: string;
  online: boolean;
}

interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
  error?: string;
}

export function normalizePublicApp(raw: unknown): PublicApp | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const slug = typeof item.slug === 'string' ? item.slug.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!slug && !name) return null;
  const ideaId = Number(item.ideaId);
  return {
    slug: slug || name,
    name: name || slug,
    desc: typeof item.desc === 'string' ? item.desc : '',
    ideaId: Number.isFinite(ideaId) && item.ideaId !== null && item.ideaId !== undefined ? ideaId : null,
    projectUuid: typeof item.projectUuid === 'string' && item.projectUuid ? item.projectUuid : null,
    url: typeof item.url === 'string' ? item.url : '',
    online: item.online !== false,
  };
}

export async function fetchPublicApps(): Promise<PublicApp[]> {
  let result;
  try {
    result = await accountFetch({
      url: `${getAccountBaseUrl()}/api/v1/public/apps?limit=200`,
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    return [];
  }
  const payload = (result.json as Envelope<{ items?: unknown[]; list?: unknown[] } | unknown[]> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    throw new Error(payload?.msg || payload?.message || payload?.error || result.error || `HTTP ${result.status}`);
  }
  const data = payload.data;
  const rawItems = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.list) ? data.list : [];
  return rawItems.map(normalizePublicApp).filter((item): item is PublicApp => Boolean(item));
}
