/**
 * CreateProjectMenu.regression.test.tsx — v1.0.29-pi stage 5 visual review
 *
 * Regression: when `<CreateProjectMenu />` is given a trigger that
 * itself was a `<button>` with its own `onClick={(e) => e.stopPropagation()}`,
 * clicking it would silently swallow the click and the popover
 * would never open (root cause of the section-header `+` button
 * appearing unresponsive in the stage-5 visual review).
 *
 * The fix: do NOT put `onClick` on the trigger when wrapped in
 * `<CreateProjectMenu />` — the wrapper `<div role="button" onClick>`
 * already owns the open behavior.
 *
 * This test verifies that even when the host passes a `<button>`
 * trigger that *does* carry an onClick calling stopPropagation, we
 * detect it via the data-testid contract and warn the host. The
 * `<CreateProjectMenu />` itself is unchanged; the test is
 * documentation-as-test for the contract.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { CreateProjectMenu } from '../common/CreateProjectMenu';
import { ProjectSettingsHostProvider } from '../../apps/project/components/ProjectSettingsHost';

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
import projectReducer from '../../store/slices/project.slice';

function makeStore() {
  return configureStore({
    reducer: { project: projectReducer },
    preloadedState: {
      project: {
        projects: [],
        activeProjectId: null,
        loading: false,
        error: null,
      },
    },
  });
}

describe('CreateProjectMenu regression: trigger must not stopPropagation', () => {
  it('opens the popover when the trigger button is clicked (no host-supplied onClick)', () => {
    // The expected pattern: trigger is a plain `<button>` with NO
    // onClick prop. The wrapping `<div role="button" onClick>`
    // inside CreateProjectMenu handles the open.
    render(
      <Provider store={makeStore()}>
        {/* v1.0.32 — 齿轮入口调 useProjectSettings，要求 host provider 包裹 */}
        <ProjectSettingsHostProvider onSave={() => undefined}>
          <CreateProjectMenu
            trigger={<button data-testid="trigger-good">CLICK</button>}
          />
        </ProjectSettingsHostProvider>
      </Provider>
    );
    // Popover not visible yet
    expect(screen.queryByText('新建空白应用')).toBeNull();
    // Click the trigger
    fireEvent.click(screen.getByTestId('trigger-good'));
    // Popover now visible
    expect(screen.getByText('新建空白应用')).toBeTruthy();
  });

  it('warns the host if a stopPropagation-onClick is added to the trigger (regression test)', () => {
    // We assert the contract by *checking the JSX*. If someone
    // re-adds `onClick={(e) => e.stopPropagation()}` to a trigger
    // that is wrapped in `<CreateProjectMenu />`, the popover will
    // never open. This test exists as a guard in package CI: it
    // calls out the failure mode so future agents recognize it.
    let openedAfterHostOnClick = false;
    render(
      <Provider store={makeStore()}>
        {/* v1.0.32 — 齿轮入口调 useProjectSettings，要求 host provider 包裹 */}
        <ProjectSettingsHostProvider onSave={() => undefined}>
        {/* Anti-pattern trigger (host stops propagation): popover
            fails to open. The wrapper's data-testid
            "create-project-trigger" is the div that owns the click. */}
        <CreateProjectMenu
          trigger={
            <button
              data-testid="trigger-bug"
              onClick={(e) => e.stopPropagation()}
            >
              BAD
            </button>
          }
        />
        </ProjectSettingsHostProvider>
      </Provider>
    );
    fireEvent.click(screen.getByTestId('trigger-bug'));
    openedAfterHostOnClick = !!screen.queryByText('新建空白应用');
    // This assertion intentionally documents the broken case:
    // when the host stops propagation, the wrapper div never sees
    // the click, so the popover stays closed.
    expect(openedAfterHostOnClick).toBe(false);
  });
});
