// @ts-nocheck
import {
  DEFAULT_DDN_CLIENT_HUB_LINKS,
  type DdnClientProductEntry,
} from '@clawdao/ddn-client-hub';
import {
  buildDdnClientHubAboutSummary,
  getDdnClientHubProductFeed,
  type DdnClientGuideEntry,
  type DdnClientHubAboutSummary,
  type DdnClientHubProductFeed,
} from './ddnClientHubAdapter';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from './http/accountFetch';

const OFFICIAL_SITE_BASE_URL = 'https://limschain.com';

type ApiEnvelope<T> = {
  status?: number;
  code?: number;
  success?: boolean;
  msg?: string;
  message?: string;
  data?: T;
};

type ProductCatalogListResponse = {
  items?: Array<Record<string, unknown>>;
};

type PublicConfigCategoryResponse = {
  values?: Record<string, unknown>;
  currentDao?: {
    name?: string;
    domain?: string;
  };
};

type ContactCreateResponse = {
  id?: number | string;
};

export interface OfficialFeedbackPayload {
  name: string;
  email: string;
  phone: string;
  companyName?: string;
  companySize?: 'SMALL' | 'MEDIUM' | 'LARGE' | 'VERY_LARGE' | 'ENTERPRISE';
  companyType?: string;
  requirements: string;
  priority?: 'high' | 'medium' | 'low';
  contactTime?: 'morning' | 'afternoon' | 'anytime';
}

const normalizeText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim();
};

const normalizeStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeText(item))
    .filter(Boolean);
};

const stripHtml = (value: string): string => value
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const truncateText = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength - 1).trimEnd()}...`;
};

const isApiSuccess = <T>(payload: ApiEnvelope<T> | null | undefined): payload is ApiEnvelope<T> => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  return payload.success === true || payload.status === 0 || payload.code === 0;
};

const getApiMessage = (payload: unknown, fallback: string): string => {
  if (!payload || typeof payload !== 'object') {
    return fallback;
  }

  const record = payload as Record<string, unknown>;
  return normalizeText(record.msg) || normalizeText(record.message) || fallback;
};

/**
 * ⭐⭐⭐ 2026-11-13（plan 119）：实现已**收敛到 `services/http/accountFetch`** ——
 * 本仓曾有**四份逐字相同**的 `proxyFetch` 副本 ⇒ 改一处忘三处 ⇒
 * 新写的调用点又用了裸 fetch ⇒ 真机上被 CORS 打脸。现在**只有一份**传输实现。
 */
const proxyFetch = async (options: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ ok: boolean; data: unknown }> => {
  const res = await accountFetch({
    url: options.url,
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    body: options.body ? JSON.parse(options.body) : undefined,
  });

  let data: unknown = null;
  if (res.body) {
    try {
      data = JSON.parse(res.body);
    } catch {
      data = null;
    }
  }
  if (res.error) {
    console.error('[proxyFetch] Failed:', res.error);
  }
  return { ok: res.ok, data };
};

const fetchOfficialApi = async <T>(options: {
  path: string;
  method?: 'GET' | 'POST';
  body?: Record<string, unknown>;
  fallbackMessage: string;
}): Promise<T> => {
  const response = await proxyFetch({
    url: `${OFFICIAL_SITE_BASE_URL}${options.path}`,
    method: options.method ?? 'GET',
    headers: options.body ? {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    } : {
      Accept: 'application/json',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const payload = (response.data ?? null) as ApiEnvelope<T> | null;
  if (!response.ok || !isApiSuccess(payload)) {
    throw new Error(getApiMessage(payload, options.fallbackMessage));
  }

  return (payload.data ?? null) as T;
};

const mapOfficialProduct = (item: Record<string, unknown>): DdnClientProductEntry | null => {
  const key = normalizeText(item.productKey) || normalizeText(item.slug);
  const name = normalizeText(item.name);
  if (!key || !name) {
    return null;
  }

  const audience = normalizeText(item.audience).toLowerCase();
  const status: DdnClientProductEntry['status'] = audience === 'enterprise'
    ? 'enterprise'
    : normalizeText(item.status).toLowerCase() === 'draft'
      ? 'preview'
      : 'available';
  const slug = normalizeText(item.slug) || key;
  const downloadUrl = normalizeText(item.downloadLink) || `${DEFAULT_DDN_CLIENT_HUB_LINKS.homeUrl}/download#${slug}`;
  const detailUrl = normalizeText(item.detailLink) || `${DEFAULT_DDN_CLIENT_HUB_LINKS.productsUrl}`;
  const supportsDownload = item.supportsDownload !== false;

  return {
    key,
    name,
    shortName: normalizeText(item.shortName) || name,
    category: normalizeText(item.categoryName) || normalizeText(item.productType) || normalizeText(item.category) || '产品',
    tagline: normalizeText(item.tagline) || name,
    summary: normalizeText(item.summary) || normalizeText(item.licenseHint) || name,
    platforms: normalizeStringArray(item.platforms).map((name) => ({ name, url: '' })),
    status,
    primaryLabel: normalizeText(item.actionLabel) || (supportsDownload ? '下载产品' : '查看详情'),
    primaryUrl: supportsDownload ? downloadUrl : detailUrl,
    secondaryLabel: supportsDownload ? '查看产品页' : undefined,
    secondaryUrl: supportsDownload ? detailUrl : undefined,
  };
};

export const loadOfficialSiteProductFeed = async (): Promise<DdnClientHubProductFeed> => {
  const fallback = getDdnClientHubProductFeed();

  try {
    const payload = await fetchOfficialApi<ProductCatalogListResponse>({
      path: '/api/v1/product/catalogs?page=1&pageSize=20',
      fallbackMessage: '获取官网产品目录失败',
    });
    const products = (payload.items ?? [])
      .map(mapOfficialProduct)
      .filter((item): item is DdnClientProductEntry => Boolean(item));

    if (products.length === 0) {
      return fallback;
    }

    // Merge logic:
    // 1. Convert fallback (local) products to a map by key
    // 2. Override with remote products if keys match
    // 3. Keep local-only products that are not present online
    const localProducts = fallback.products;
    const mergedProducts = [...products];
    const remoteKeys = new Set(products.map(p => p.key));

    for (const localProduct of localProducts) {
      if (!remoteKeys.has(localProduct.key)) {
        mergedProducts.push(localProduct);
      }
    }

    const guides: DdnClientGuideEntry[] = [
      {
        id: 'products',
        title: '亿检链产品目录',
        summary: '查看完整产品矩阵、下载入口与延伸能力说明。',
        url: DEFAULT_DDN_CLIENT_HUB_LINKS.productsUrl,
        tone: 'sky',
      },
      {
        id: 'feedback',
        title: '反馈与联系入口',
        summary: '直接在应用内提交反馈，或继续前往官网联系页。',
        url: DEFAULT_DDN_CLIENT_HUB_LINKS.feedbackUrl,
        tone: 'amber',
      },
      {
        id: 'help',
        title: '帮助与引导',
        summary: '查看帮助中心、发布说明和产品上手入口。',
        url: DEFAULT_DDN_CLIENT_HUB_LINKS.helpUrl,
        tone: 'emerald',
      },
      {
        id: 'download',
        title: '下载与更新',
        summary: '继续前往官网查看 ClawDao 与相关产品下载页。',
        url: `${DEFAULT_DDN_CLIENT_HUB_LINKS.homeUrl}/download`,
        tone: 'sky',
      },
    ];

    return {
      products: mergedProducts,
      featuredProducts: mergedProducts.slice(0, 3),
      guides,
    };
  } catch (error) {
    console.error('Failed to load official site product feed:', error);
    return fallback;
  }
};

export const loadOfficialSiteAboutSummary = async (input: {
  currentVersion: string;
  latestVersion?: string | null;
}): Promise<DdnClientHubAboutSummary> => {
  const fallback = buildDdnClientHubAboutSummary(input);

  try {
    const [siteConfig, privacyConfig] = await Promise.all([
      fetchOfficialApi<PublicConfigCategoryResponse>({
        path: '/api/v1/public/configs/form-values/site',
        fallbackMessage: '获取官网站点信息失败',
      }),
      fetchOfficialApi<PublicConfigCategoryResponse>({
        path: '/api/v1/public/configs/form-values/privacy',
        fallbackMessage: '获取官网隐私信息失败',
      }),
    ]);

    const website = (siteConfig.values?.website ?? {}) as Record<string, unknown>;
    const privacy = (privacyConfig.values?.privacy ?? {}) as Record<string, unknown>;
    const websiteName = normalizeText(website.name) || 'DDN Hub';
    const websiteDescription = normalizeText(website.description);
    const specialDisclaimer = normalizeText(website.special_disclaimer);
    const privacyContent = stripHtml(normalizeText(privacy.content));
    const daoName = normalizeText(siteConfig.currentDao?.name);

    return {
      ...fallback,
      relationship: websiteDescription
        ? truncateText(websiteDescription, 150)
        : `${websiteName} 当前由 ${daoName || '亿检链'} 提供官网产品面。ClawDao 在桌面端复用同一套账号、产品与支持入口。`,
      privacySummary: privacyContent
        ? truncateText(privacyContent, 150)
        : fallback.privacySummary,
      supportSummary: specialDisclaimer
        ? truncateText(specialDisclaimer, 150)
        : `${websiteName} 的帮助、反馈、下载和版本说明统一由官网维护，桌面端直接复用这些公开入口。`,
    };
  } catch (error) {
    console.error('Failed to load official site about summary:', error);
    return fallback;
  }
};

export const submitOfficialSiteFeedback = async (
  payload: OfficialFeedbackPayload,
): Promise<ContactCreateResponse> => fetchOfficialApi<ContactCreateResponse>({
  path: '/api/v1/sys/contacts',
  method: 'POST',
  body: { ...payload },
  fallbackMessage: '提交产品反馈失败',
});
