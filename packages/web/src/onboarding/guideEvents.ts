/** Window event used by product surfaces to trigger a specific guide. */
export const SHOW_GUIDE_EVENT = 'clawdao:show-guide';

export interface ShowGuideDetail {
  featureKey: string;
  /** Reserved for future deep-link flows; currently the host always forces. */
  force?: boolean;
}

export function requestGuide(featureKey: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<ShowGuideDetail>(SHOW_GUIDE_EVENT, {
      detail: { featureKey, force: true },
    }),
  );
}
