/**
 * AppDockLayout.test.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Regression lock for the W1 hotfix: AppDockLayout must be
 * `h-full` (not `flex-1`) at its root, because the parent in
 * App.tsx is `<div className="ml-16 h-screen">` — a non-flex
 * container. Using `flex-1` there collapses the layout to 0
 * height and the boss stage's Top Bar disappears off-screen.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { AppDockLayout } from './AppDockLayout';

vi.mock('./AppRightDock', () => ({
  AppRightDock: () => <aside data-testid="app-right-dock-stub" />,
}));

describe('AppDockLayout — W1 hotfix regression lock', () => {
  it('root container has h-full (not flex-1) so it fills non-flex parents', () => {
    const { container } = render(
      <AppDockLayout route="stage">
        <div data-testid="child" />
      </AppDockLayout>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root).not.toBeNull();
    // The fix: include `h-full` so the layout fills 100% of the
    // parent's height. Flex-1 alone (without a flex parent)
    // collapses to 0.
    expect(root.className).toContain('h-full');
    expect(root.className).not.toContain('flex-1');
    // Defensive: still row-flex and min-h-0.
    expect(root.className).toContain('flex');
    expect(root.className).toContain('flex-row');
    expect(root.className).toContain('min-h-0');
  });

  it('root container has `relative` so the dock full-screen overlay is bounded to it', () => {
    const { container } = render(
      <AppDockLayout route="stage">
        <div />
      </AppDockLayout>,
    );
    const root = container.firstElementChild as HTMLElement;
    // hotfix 2026-09-10: without `relative`, the dock's
    // `absolute inset-0` full-screen overlay escapes to the
    // viewport and covers the global sidebar (老板 / 员工 /
    // 会话 / …). With `relative` here, the overlay is bounded
    // to this layout and the sidebar stays visible.
    expect(root.className).toContain('relative');
  });

  it('renders the children inside an h-full flex column container', () => {
    const { getByTestId } = render(
      <AppDockLayout route="stage">
        <div data-testid="child" />
      </AppDockLayout>,
    );
    const child = getByTestId('child');
    const wrapper = child.parentElement as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper.className).toContain('flex-1');
    expect(wrapper.className).toContain('flex-col');
    expect(wrapper.className).toContain('min-h-0');
  });

  it('mounts the AppRightDock on the right (always, even when closed)', () => {
    const { getByTestId } = render(
      <AppDockLayout route="stage">
        <div data-testid="child" />
      </AppDockLayout>,
    );
    expect(getByTestId('app-right-dock-stub')).toBeTruthy();
  });

  it('tags the layout with the route for testing / debugging', () => {
    const { getByTestId } = render(
      <AppDockLayout route="sessions">
        <div />
      </AppDockLayout>,
    );
    expect(getByTestId('app-dock-layout-sessions')).toBeTruthy();
  });
});
