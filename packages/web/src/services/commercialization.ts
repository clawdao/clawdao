// @ts-nocheck
import type { DdnHubAccountSession } from './accountBridge';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from './http/accountFetch';

const DEFAULT_DDN_HUB_API_BASE_URL = 'https://limschain.com';
const DEFAULT_PRODUCT_KEY = 'clawdao';

interface ApiEnvelope<T> {
  status?: number;
  msg?: string;
  data?: T;
}

export interface ClawDaoCommercialSession {
  status: 'connected';
  displayName: string;
  apiBaseUrl?: string;
  accessToken?: string;
  daoId?: string;
  activeProductKey?: string;
}

export interface ClawDaoEntitlementCheckResultItem {
  featureKey: string;
  granted: boolean;
  reason?: string;
  sourcePackageKey?: string;
  expiresAt?: string;
}

export interface ClawDaoEntitlementCheckItem {
  productKey: string;
  granted: boolean;
  checks: ClawDaoEntitlementCheckResultItem[];
}

const normalizeText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim();
};

const getCommercialApiBaseUrl = (session: ClawDaoCommercialSession): string => {
  return normalizeText(session.apiBaseUrl) || DEFAULT_DDN_HUB_API_BASE_URL;
};

const getCommercialProductKey = (session: ClawDaoCommercialSession): string => {
  return normalizeText(session.activeProductKey) || DEFAULT_PRODUCT_KEY;
};

const normalizeCommercialTransportError = (error: unknown, fallback: string): string => {
  const detail = error instanceof Error ? error.message.trim() : String(error ?? '').trim();
  if (!detail) {
    return fallback;
  }

  const normalized = detail.toLowerCase();
  if (
    normalized === 'load failed' ||
    normalized === 'typeerror: load failed' ||
    normalized.includes('failed to fetch') ||
    normalized.includes('networkerror') ||
    normalized.includes('network request failed') ||
    normalized.includes('fetch failed')
  ) {
    return '无法连接到亿检链服务，请稍后重试';
  }

  return detail;
};

export const hasClawDaoCommercialCredentials = (
  session: ClawDaoCommercialSession | null | undefined,
): boolean => {
  return Boolean(session && normalizeText(session.apiBaseUrl) && normalizeText(session.accessToken));
};

export const toClawDaoCommercialSession = (
  session: DdnHubAccountSession | null | undefined,
): ClawDaoCommercialSession | null => {
  if (!session) {
    return null;
  }

  return {
    status: 'connected',
    displayName: session.displayName,
    apiBaseUrl: normalizeText(session.baseUrl) || DEFAULT_DDN_HUB_API_BASE_URL,
    accessToken: normalizeText(session.authToken) || undefined,
    daoId: normalizeText(session.daoId) || undefined,
    activeProductKey: DEFAULT_PRODUCT_KEY,
  };
};

const requestClawDaoCommercialApi = async <T>(input: {
  session: ClawDaoCommercialSession;
  path: string;
  method?: 'GET' | 'POST';
  body?: Record<string, unknown>;
}): Promise<T> => {
  const { session, path, method = 'POST', body } = input;
  const token = normalizeText(session.accessToken);

  if (!token) {
    throw new Error('DDN Hub access token is missing.');
  }

  let response: Awaited<ReturnType<typeof accountFetch>>;
  try {
    // ⭐⭐⭐ 2026-11-13（plan 119）：走 sidecar 代理，**不**直接 fetch。
    //   桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在
    //   `https://limschain.com` ⇒ 跨源 ⇒ 带 `Authorization` 头的请求必须先过
    //   CORS 预检 ⇒ 账号服务不回 `Access-Control-Allow-Origin` ⇒ 预检就挂了。
    response = await accountFetch({
      url: new URL(path, getCommercialApiBaseUrl(session)).toString(),
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(session.daoId ? { 'X-Dao-Id': session.daoId } : {}),
      },
      body: method === 'POST' ? body || {} : undefined,
    });
  } catch (error) {
    throw new Error(normalizeCommercialTransportError(error, 'DDN Hub 请求失败'));
  }

  const payload = (response.json as ApiEnvelope<T> | null) ?? null;
  if (!response.ok || !payload || payload.status !== 0 || payload.data === undefined) {
    throw new Error(
      payload?.msg
      || response.error
      || `Request failed with status ${response.status}`,
    );
  }

  return payload.data;
};

export const checkClawDaoEntitlement = async (
  session: ClawDaoCommercialSession,
  featureKeys: string[],
): Promise<ClawDaoEntitlementCheckItem> => {
  return await requestClawDaoCommercialApi<ClawDaoEntitlementCheckItem>({
    session,
    path: '/api/v1/entitlement/check',
    method: 'POST',
    body: {
      productKey: getCommercialProductKey(session),
      daoId: session.daoId,
      featureKeys,
    },
  });
};