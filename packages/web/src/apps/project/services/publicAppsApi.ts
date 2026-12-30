/**
 * apps/project/services/publicAppsApi.ts —— 发现 › 应用（已上架应用公开列表）
 *
 * 消费 ddn-hub v1.8.19 plan 061 W3：`GET /api/v1/public/apps`
 * （`app_instances.status='active'` 且项目未删除；字段 slug/name/desc/ideaId/projectUuid/url/online）。
 *
 * ⚠️ 取数唯一出口 = `accountFetch`（sidecar 代理，绕开 CORS；见 services/http/accountFetch.ts）。
 * 传输失败 / 非 2xx / 业务错误一律抛出**人话**，由发现页显式显示失败态（不静默当空列表）。
 * 字段缺失的行在归一化时丢弃或降级（`online` 缺失按未上线处理，不假装已上架）。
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
    // 契约要求服务端显式给出 online=true 才算已上架；缺失/非布尔值按未上线处理。
    online: item.online === true,
  };
}

export async function fetchPublicApps(): Promise<PublicApp[]> {
  const result = await accountFetch({
    url: `${getAccountBaseUrl()}/api/v1/public/apps?limit=200`,
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });
  if (result.status === 0) {
    throw new Error(result.error || '连不上应用服务，请稍后重试');
  }
  const payload = (result.json as Envelope<{ items?: unknown[]; list?: unknown[] } | unknown[]> | null) ?? null;
  if (result.status < 200 || result.status >= 300 || !payload) {
    throw new Error('应用列表暂时取不到，请稍后重试');
  }
  if (payload.status !== 0) {
    throw new Error(payload.msg || payload.message || payload.error || '应用列表暂时取不到，请稍后重试');
  }
  const data = payload.data;
  const rawItems = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.list) ? data.list : [];
  return rawItems.map(normalizePublicApp).filter((item): item is PublicApp => Boolean(item));
}
