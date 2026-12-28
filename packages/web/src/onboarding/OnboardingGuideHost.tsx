/**
 * Data-driven onboarding guide host.
 *
 * Rendering is intentionally thin: antd's built-in `Tour` is already a
 * project dependency (through antd 6) and is the same primitive ddn-hub
 * uses, so ClawDao adds no new runtime package. Guides come from JSON
 * files under `src/onboarding/tours/` and can later be swapped for a
 * remote `GET /guides/active` response without changing this component.
 *
 * Supported:
 *   - automatic first-run tour (audience.newUser)
 *   - oncePerVersion feature announcements
 *   - notice / promotion modals
 *   - manual feature tours via `requestGuide(featureKey)`
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Tour } from 'antd';
import type { TourProps } from 'antd';
import { GUIDE_DEFINITIONS, findGuideByFeatureKey } from './guideData';
import {
  canShowGuide,
  hasCompletedOnboarding,
  markGuideShown,
  matchPagePath,
} from './guideStorage';
import { SHOW_GUIDE_EVENT, type ShowGuideDetail } from './guideEvents';
import type { GuideAction, GuideDefinition, GuideStep } from './guideTypes';

interface OnboardingGuideHostProps {
  /** Current renderer route, e.g. `/stage`, `/sessions`, `/settings`. */
  pagePath: string;
  /** Used by `oncePerVersion` frequency mode. */
  appVersion?: string | null;
  /** Wait for the splash screen to finish before showing anything. */
  ready?: boolean;
  loggedIn?: boolean;
  onNavigate?: (path: string) => void;
}

function resolveStepTarget(step: GuideStep): (() => HTMLElement | null) | undefined {
  const target = step.target;
  if (!target?.value) return undefined;
  const selector =
    target.kind === 'dataGuideId'
      ? `[data-guide-id="${target.value}"]`
      : target.value;

  return () => {
    if (typeof document === 'undefined') return null;
    try {
      return document.querySelector(selector) as HTMLElement | null;
    } catch {
      return null;
    }
  };
}

function matchesAudience(
  guide: GuideDefinition,
  context: { isNewUser: boolean; loggedIn: boolean },
): boolean {
  const audience = guide.audience ?? {};
  if (audience.newUser === true && !context.isNewUser) return false;
  if (audience.newUser === false && context.isNewUser) return false;
  if (audience.loggedIn !== undefined && audience.loggedIn !== context.loggedIn) return false;
  return true;
}

const OnboardingGuideHost: React.FC<OnboardingGuideHostProps> = ({
  pagePath,
  appVersion,
  ready = true,
  loggedIn = false,
  onNavigate,
}) => {
  const [activeGuide, setActiveGuide] = useState<GuideDefinition | null>(null);
  const [tourOpen, setTourOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const evaluatedRef = useRef<string | null>(null);
  // Manual invocations (`requestGuide`) must not consume the frequency
  // budget — otherwise closing a replayed tour once blocks it for the
  // rest of the session.
  const forcedRef = useRef(false);

  const automaticGuides = useMemo(
    () =>
      GUIDE_DEFINITIONS.filter(
        (guide) =>
          guide.enabled !== false &&
          guide.status === 'published' &&
          guide.trigger !== 'manual',
      ),
    [],
  );

  const showGuide = useCallback((guide: GuideDefinition, force = false) => {
    forcedRef.current = force;
    setActiveGuide(guide);
    if (guide.type === 'tour') {
      setTourOpen(true);
      setModalOpen(false);
    } else {
      setTourOpen(false);
      setModalOpen(true);
    }
  }, []);

  const handleClose = useCallback(() => {
    if (activeGuide && !forcedRef.current) {
      markGuideShown(activeGuide, { version: appVersion ?? undefined });
    }
    forcedRef.current = false;
    setActiveGuide(null);
    setTourOpen(false);
    setModalOpen(false);
  }, [activeGuide, appVersion]);

  // Automatic guides: highest priority, page/audience/frequency eligible.
  // Runs once per (route, version) so closing a guide cannot immediately
  // re-open an `always` record in a render loop.
  useEffect(() => {
    if (!ready) return;
    const evaluationKey = `${pagePath}|${appVersion ?? ''}`;
    if (evaluatedRef.current === evaluationKey) return;

    const timer = window.setTimeout(() => {
      evaluatedRef.current = evaluationKey;
      const isNewUser = hasCompletedOnboarding();
      const next = automaticGuides.find(
        (guide) =>
          matchPagePath(guide.pagePath, pagePath) &&
          matchesAudience(guide, { isNewUser, loggedIn }) &&
          canShowGuide(guide, { version: appVersion ?? undefined }),
      );
      if (next) showGuide(next);
    }, 450);

    return () => window.clearTimeout(timer);
  }, [ready, pagePath, appVersion, loggedIn, automaticGuides, showGuide]);

  // Manual product entry point: `requestGuide('llm-setup')`.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<ShowGuideDetail>).detail;
      if (!detail?.featureKey) return;
      const guide = findGuideByFeatureKey(detail.featureKey);
      if (!guide || guide.enabled === false || guide.status !== 'published') return;
      showGuide(guide, true);
    };
    window.addEventListener(SHOW_GUIDE_EVENT, handler);
    return () => window.removeEventListener(SHOW_GUIDE_EVENT, handler);
  }, [showGuide]);

  const tourSteps = useMemo<TourProps['steps']>(
    () =>
      (activeGuide?.steps ?? []).map((step) => ({
        title: step.title,
        description: step.description,
        placement: (step.placement ?? 'bottom') as TourProps['steps'][number]['placement'],
        target: resolveStepTarget(step),
      })),
    [activeGuide],
  );

  const runAction = useCallback(
    (action?: GuideAction) => {
      if (action?.action === 'openUrl' && action.url) {
        window.open(action.url, '_blank', 'noopener,noreferrer');
      } else if (action?.action === 'navigate' && action.url) {
        onNavigate?.(action.url);
      }
      handleClose();
    },
    [handleClose, onNavigate],
  );

  const content = activeGuide?.content;
  const modalCloseable = content?.closeable !== false;

  if (!activeGuide) return null;

  return (
    <>
      {activeGuide.type === 'tour' && (
        <Tour
          open={tourOpen}
          steps={tourSteps}
          onClose={handleClose}
          zIndex={1400}
          rootClassName="clawdao-guide-tour"
        />
      )}

      {(activeGuide.type === 'notice' || activeGuide.type === 'promotion') && (
        <Modal
          open={modalOpen}
          centered
          width={520}
          title={content?.title ?? activeGuide.name}
          closable={modalCloseable}
          maskClosable={modalCloseable}
          onCancel={handleClose}
          footer={
            <div className="flex justify-end gap-2">
              {content?.secondaryAction && (
                <Button onClick={() => runAction(content.secondaryAction)}>
                  {content.secondaryAction.text}
                </Button>
              )}
              <Button type="primary" onClick={() => runAction(content?.primaryAction)}>
                {content?.primaryAction?.text ?? '知道了'}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            {content?.imageUrl && (
              <img
                src={content.imageUrl}
                alt=""
                className="w-full rounded-xl border border-claude-border object-cover"
              />
            )}
            <p className="text-sm leading-6 text-claude-textSecondary">{content?.body}</p>
          </div>
        </Modal>
      )}
    </>
  );
};

export default OnboardingGuideHost;
