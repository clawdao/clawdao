// App.tsx type definitions
// Extracted from App.tsx to reduce file size

export type ViewType =
  | 'stage'
  | 'employees'
  | 'sessions'
  | 'tools'
  | 'files'
  | 'capabilities'
  | 'apps'
  | 'discover'
  | 'settings'
  | 'fireworks'
  | 'taskCenter'
  | 'appBrowser'
  // ⭐ v1.0.41 / plan 204 —— 统一发布页（`/publish` 独立路由，不是弹窗）
  | 'publish';

export type ScreenshotMode = 'idle' | 'selecting' | 'analyzing';

export interface AppState {
  activeView: ViewType;
  screenshotMode: ScreenshotMode;
  accountSession: unknown | null;
  loginModalOpen: boolean;
  feedbackModalOpen: boolean;
  aboutModalOpen: boolean;
  updateModalOpen: boolean;
  handoverModalOpen: boolean; // ponytail: deprecated — kept for legacy callers until plan 063 sweeps the AppState surface.
  memberBenefitsOpen: boolean;
  productsModalOpen: boolean;
  updateInfo: unknown | null;
  latestVersion: string | null;
  accountMenuOpen: boolean;
  showOnboarding: boolean;
}

export interface ProcessingRefs {
  processingRef: React.MutableRefObject<boolean>;
  lastProcessedTextRef: React.MutableRefObject<string>;
  processedRequestIdsRef: React.MutableRefObject<Set<string>>;
  voiceSeqRef: React.MutableRefObject<number>;
}

export const CURRENT_VERSION = '1.0.0';