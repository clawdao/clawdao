/**
 * onboarding/OnboardingGuideHost — data-driven tour host.
 *
 * Covers the two entry points from the request:
 *   - automatic first-run welcome tour (audience.newUser after the wizard)
 *   - manual feature tour via requestGuide(featureKey)
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

import OnboardingGuideHost from '../OnboardingGuideHost';
import { requestGuide } from '../guideEvents';
import { ONBOARDING_COMPLETED_KEY } from '../guideStorage';

function renderHost(overrides: Partial<React.ComponentProps<typeof OnboardingGuideHost>> = {}) {
  return render(
    <OnboardingGuideHost
      pagePath="/stage"
      appVersion="1.0.0"
      ready
      loggedIn={false}
      {...overrides}
    />,
  );
}

describe('OnboardingGuideHost', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the manual llm-setup tour on requestGuide', async () => {
    renderHost();
    await act(async () => {
      requestGuide('llm-setup');
    });
    expect(
      screen.getByText('方式一：登录 / 注册领 Token'),
    ).toBeInTheDocument();
  });

  it('runs the welcome tour for a completed first-run user', async () => {
    window.localStorage.setItem(ONBOARDING_COMPLETED_KEY, '1');
    renderHost();
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText('老板页')).toBeInTheDocument();
  });

  it('does not auto-run the welcome tour for non-new users', async () => {
    renderHost();
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByText('老板页')).toBeNull();
  });
});
