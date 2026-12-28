/**
 * DDN Client Hub — 觉知岛对接 SDK
 *
 * @deprecated since v1.0.30 — 本 SDK 函数层不实质化。员工模板请用本地
 * `~/.clawdao/employee-templates/*.yaml`（参见 plan 051 §1.1）。
 *
 * 替代关系：
 * - 员工模板导出/导入 → `packages/web/src/employees/publish.ts` + `install.ts`
 * - ddn-hub webview/iframe 桥接（`MarketplaceInstallHandler`、
 *   `openDdnHubMarketplaceWindow`、`getDdnHubBaseUrl`）继续使用，**不**依赖本 SDK
 * - 远程提示词模板数据 → 复用 plan 36 已 ship 的 marketplace API 桥接（决策 D-17）
 *
 * 决策依据：[plan 050 §8 D-16/D-17](./docs/plans/v1/v1.0.30/50-master-plan.md#8-决策记录)
 *
 * @since v1.0.0 (占位)
 * @deprecated since v1.0.30
 */

/** @deprecated since v1.0.30 — 模块整体已 deprecated，参见文件顶部注释 */
export interface DdnHubClientConfig {
  baseUrl: string;
  authToken?: string;
}

/** @deprecated since v1.0.30 — 函数层未实质化，返回占位数据 */
export class DdnHubClient {
  /** @deprecated since v1.0.30 */
  constructor(_config: { baseUrl: string; authToken?: string }) {}

  /** @deprecated since v1.0.30 — 始终返回 null */
  async getAccountInfo(): Promise<{ displayName: string; email?: string } | null> {
    return null;
  }

  /** @deprecated since v1.0.30 — 始终返回空数组 */
  async getProductList(): Promise<Array<{ id: string; name: string }>> {
    return [];
  }
}

export interface DdnClientProductEntry {
  key: string;
  id: string;
  name: string;
  description?: string;
  iconUrl?: string;
  url?: string;
  status?: string;
  platforms?: Array<{ name: string; url: string }>;
}

export interface DdnClientGuideEntry {
  id: string;
  title: string;
  url: string;
  summary?: string;
  tone?: string;
}

export interface DdnClientHubProductFeed {
  items: DdnClientProductEntry[];
  products?: DdnClientProductEntry[];
  guides?: DdnClientGuideEntry[];
  featuredProducts?: DdnClientProductEntry[];
  updatedAt: string;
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
  relationship?: string;
  privacySummary?: string;
  supportSummary?: string;
  links: Array<{ label: string; url: string }>;
}

export type DdnClientHubMenuItemKey = 'account' | 'products' | 'settings' | 'feedback' | 'about' | 'quit' | 'login' | 'clear' | 'update';

export interface DdnClientHubMenuItem {
  key: DdnClientHubMenuItemKey | string;
  label: string;
  icon?: string;
  highlight?: boolean;
  description?: string;
  action: () => void;
}

export const createDdnClientHubMenuItems = (
  handlers: Partial<Record<DdnClientHubMenuItemKey | string, () => void>>
): DdnClientHubMenuItem[] => {
  const items: DdnClientHubMenuItem[] = [
    { key: 'account', label: '账号', action: handlers.account || (() => {}) },
    { key: 'products', label: '产品', action: handlers.products || (() => {}) },
    { key: 'settings', label: '设置', action: handlers.settings || (() => {}) },
    { key: 'feedback', label: '反馈', action: handlers.feedback || (() => {}) },
    { key: 'about', label: '关于', action: handlers.about || (() => {}) },
    { key: 'quit', label: '退出', action: handlers.quit || (() => {}) },
  ];
  return items;
};

export const DEFAULT_DDN_CLIENT_HUB_LINKS = {
  about: 'https://limschain.com/about',
  help: 'https://limschain.com/helps',
  helpUrl: 'https://limschain.com/helps',
  feedback: 'https://limschain.com/feedback',
  feedbackUrl: 'https://limschain.com/feedback',
  homeUrl: 'https://limschain.com',
  productsUrl: 'https://limschain.com/products',
};
