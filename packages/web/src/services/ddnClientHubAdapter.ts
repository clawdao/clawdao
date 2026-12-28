/**
 * DDN Client Hub 适配器
 *
 * @deprecated since v1.0.30 — 本适配器函数层不实质化，返回占位数据。
 * 整个模块标记 deprecated（参见 plan 050 §8 D-16/D-17）。
 *
 * 替代关系：
 * - 员工模板 → `apps/desktop/src/employees/publish.ts` + `install.ts`（本地 YAML）
 * - ddn-hub webview/iframe 桥接（`MarketplaceInstallHandler`、
 *   `openDdnHubMarketplaceWindow`、`getDdnHubBaseUrl`）继续使用，**不**依赖本适配器
 *
 * @since v1.0.0 (占位)
 * @deprecated since v1.0.30 — 整个文件已 deprecated
 */

export interface DdnClientHubProduct {
  id: string;
  name: string;
  description?: string;
  iconUrl?: string;
  url?: string;
}

export interface DdnClientGuideEntry {
  id: string;
  title: string;
  url: string;
}

export interface DdnClientHubAboutSummary {
  version: string;
  currentVersion: string;
  latestVersion?: string;
  description: string;
  homeUrl: string;
  productsUrl: string;
  helpUrl: string;
  feedbackUrl: string;
  links: Array<{ label: string; url: string }>;
}

export interface DdnClientHubProductFeed {
  items: DdnClientHubProduct[];
  products?: DdnClientHubProduct[];
  guides?: DdnClientGuideEntry[];
  updatedAt: string;
}

export const buildDdnClientHubAboutSummary = (_opts?: unknown): DdnClientHubAboutSummary => ({
  version: '1.0.0',
  currentVersion: '0.5.1',
  description: '觉知岛智能操控终端',
  homeUrl: 'https://limschain.com',
  productsUrl: 'https://limschain.com/products',
  helpUrl: 'https://limschain.com/helps',
  feedbackUrl: 'https://limschain.com/feedback',
  links: [],
});

export const getDdnClientHubProductFeed = (): DdnClientHubProductFeed => ({
  items: [],
  products: [],
  guides: [],
  updatedAt: new Date().toISOString(),
});

export const buildDdnClientHubUpdateSummary = (_opts?: unknown): { version: string; currentVersion: string; latestVersion?: string; url: string } => ({
  version: '1.0.0',
  currentVersion: '0.5.1',
  url: 'https://limschain.com/download',
});

export const DEFAULT_DDN_CLIENT_HUB_LINKS = {
  about: 'https://limschain.com/about',
  help: 'https://limschain.com/helps',
  feedback: 'https://limschain.com/feedback',
};