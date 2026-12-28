/**
 * DdnHubBridge — unified interface for 觉知岛 (DDN Hub) integration.
 *
 * v1.0.20 — Agent 生态 / 觉知岛深度集成。
 * 见 `docs/plans/v1/07-agent-ecosystem.md` §v1.0.20。
 *
 * Replaces the 3 separate adapters (ddnClientHubAdapter / ddnHubCompatActions /
 * cowork handoff slice) with a single Bridge that exposes all sub-APIs.
 */
export interface AccountInfo {
  userId: string;
  userName: string;
  email: string;
  tier: 'free' | 'pro' | 'enterprise';
  createdAt: number;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  category: string;
  url: string;
  /** Whether the user has installed/used this product. */
  installed: boolean;
}

export interface Feedback {
  id: string;
  type: 'bug' | 'feature' | 'question';
  title: string;
  body: string;
  status: 'open' | 'in-progress' | 'resolved' | 'closed';
  createdAt: number;
}

export interface UpdateInfo {
  version: string;
  releaseNotes: string;
  releaseDate: number;
  mandatory: boolean;
}

export interface Recommendation {
  productId: string;
  score: number;       // 0~1
  reason: string;
}

export interface PrivacyConfig {
  /** Whether to send anonymous usage data. */
  shareUsage: boolean;
  /** Whether to receive product recommendations. */
  recommendations: boolean;
  /** Whether to receive push notifications. */
  push: boolean;
  /** Whether telemetry is enabled. */
  telemetry: boolean;
}

export interface DdnHubBridge {
  account: AccountApi;
  products: ProductsApi;
  feedback: FeedbackApi;
  updates: UpdatesApi;
  recommendations: RecommendationsApi;
  push: PushApi;
  sync: SyncApi;
  privacy: PrivacyApi;
}

export interface AccountApi {
  getCurrent(): Promise<AccountInfo | null>;
  signIn(email: string, password: string): Promise<AccountInfo>;
  signOut(): Promise<void>;
}

export interface ProductsApi {
  list(filter?: { category?: string }): Promise<Product[]>;
  get(id: string): Promise<Product | null>;
}

export interface FeedbackApi {
  submit(feedback: Omit<Feedback, 'id' | 'status' | 'createdAt'>): Promise<Feedback>;
  list(): Promise<Feedback[]>;
}

export interface UpdatesApi {
  getLatest(): Promise<UpdateInfo | null>;
  /** Whether the running app is up to date. */
  isUpToDate(): Promise<boolean>;
}

export interface RecommendationsApi {
  /** Fetch personalised recommendations from the hub. */
  fetch(): Promise<Recommendation[]>;
  /** Record that the user clicked a recommendation. */
  trackClick(productId: string): Promise<void>;
}

export interface PushApi {
  /** Subscribe to push notifications. */
  subscribe(): Promise<void>;
  /** Unsubscribe. */
  unsubscribe(): Promise<void>;
  /** Whether subscribed. */
  isSubscribed(): Promise<boolean>;
}

export interface SyncApi {
  /** Sync local config to the hub. */
  push(): Promise<void>;
  /** Pull config from the hub. */
  pull(): Promise<void>;
  /** Resolve conflicts (last-write-wins by default). */
  resolve(): Promise<void>;
}

export interface PrivacyApi {
  get(): Promise<PrivacyConfig>;
  set(config: Partial<PrivacyConfig>): Promise<PrivacyConfig>;
}

const DEFAULT_PRIVACY: PrivacyConfig = {
  shareUsage: false,
  recommendations: true,
  push: true,
  telemetry: true,
};

let _privacyConfig: PrivacyConfig = { ...DEFAULT_PRIVACY };
let _accountCache: AccountInfo | null = null;
let _recommendations: Recommendation[] = [];
let _feedbackList: Feedback[] = [];

/**
 * In-memory mock implementation — sufficient for v1.0.20. The real
 * bridge wires up `ddnClientHubAdapter` via the constructor; the
 * historical `ddnHubCompatActions` adapter was retired alongside the
 * 工作区交接 → 我的权益 UI swap (the popup now lives locally and pulls
 * from `membershipService`).
 */
export function createDdnHubBridge(): DdnHubBridge {
  return {
    account: {
      async getCurrent() {
        return _accountCache;
      },
      async signIn(email) {
        _accountCache = {
          userId: `u-${email}`,
          userName: email.split('@')[0] || 'user',
          email,
          tier: 'free',
          createdAt: Date.now(),
        };
        return _accountCache;
      },
      async signOut() {
        _accountCache = null;
      },
    },
    products: {
      async list(filter) {
        const all: Product[] = [
          { id: 'pi', name: 'Pi Agent', description: 'AI coding agent', category: 'agent', url: '', installed: true },
        ];
        return filter?.category ? all.filter((p) => p.category === filter.category) : all;
      },
      async get(id) {
        const all = await this.list();
        return all.find((p) => p.id === id) || null;
      },
    },
    feedback: {
      async submit(input) {
        const fb: Feedback = {
          ...input,
          id: `fb-${Date.now()}`,
          status: 'open',
          createdAt: Date.now(),
        };
        _feedbackList.push(fb);
        return fb;
      },
      async list() {
        return _feedbackList;
      },
    },
    updates: {
      async getLatest() {
        return {
          version: '1.0.0',
          releaseNotes: 'Latest',
          releaseDate: Date.now(),
          mandatory: false,
        };
      },
      async isUpToDate() {
        return true;
      },
    },
    recommendations: {
      async fetch() {
        return _recommendations;
      },
      async trackClick(productId) {
        // No-op in mock
      },
    },
    push: {
      async subscribe() { /* mock */ },
      async unsubscribe() { /* mock */ },
      async isSubscribed() { return true; },
    },
    sync: {
      async push() { /* mock */ },
      async pull() { /* mock */ },
      async resolve() { /* mock */ },
    },
    privacy: {
      async get() {
        return { ..._privacyConfig };
      },
      async set(partial) {
        _privacyConfig = { ..._privacyConfig, ...partial };
        return { ..._privacyConfig };
      },
    },
  };
}

export { DEFAULT_PRIVACY };
