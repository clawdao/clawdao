/**
 * ProductLink.test.tsx — Plan fix-01 (v1.0.29) · ADR-039 · R15
 *
 * Verifies the R15 contract: the rendered anchor is still a real
 * <a> (so middle-click / cmd-click still work), but a plain left
 * click on a URL or absolute path goes through `dockOpener` and
 * never opens a system browser / file manager.
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { ProductLink } from './ProductLink';

// Mock dockOpener to record calls without actually dispatching
// into a real store / Tauri runtime.
const openProductTargetMock = vi.fn().mockResolvedValue({
  raw: { kind: 'url', url: 'https://x' },
  owner: 'unknown',
  pending: { url: 'https://x' },
});

vi.mock('../../services/appDock/dockOpener', async () => {
  const actual = await vi.importActual<typeof import('../../services/appDock/dockOpener')>(
    '../../services/appDock/dockOpener',
  );
  return {
    ...actual,
    openProductTarget: (...args: unknown[]) => openProductTargetMock(...args),
  };
});

// Lightweight stub of the slices ProductLink reads from.
function makeStore() {
  return configureStore({
    reducer: {
      project: () => ({
        projects: [{ id: 'app-1', path: '/Users/me/app' }],
        activeProjectId: 'app-1',
      }),
      file: () => ({
        // W2 scope-split shape: selectFileState projects
        // scopes[activeScope], so the test mock must include
        // the per-scope slots. We only need `space` because
        // `currentAppPath` for ownership resolution reads the
        // `space` scope root.
        activeScope: 'space',
        scopes: {
          space: {
            rootPath: '/Users/me/space',
            currentPath: '.',
            entries: [],
            viewMode: 'reader',
            listMode: 'list',
            selectedFiles: [],
            expandedDirs: [],
            previewFile: null,
            previewFullscreen: false,
            loading: false,
            error: null,
          },
          'current-app': {
            rootPath: '',
            currentPath: '.',
            entries: [],
            viewMode: 'reader',
            listMode: 'list',
            selectedFiles: [],
            expandedDirs: [],
            previewFile: null,
            previewFullscreen: false,
            loading: false,
            error: null,
          },
        },
        sortBy: 'name',
        sortOrder: 'asc',
        filterType: null,
        searchQuery: '',
      }),
    },
  });
}

function renderWith(ui: React.ReactElement) {
  return render(<Provider store={makeStore()}>{ui}</Provider>);
}

beforeEach(() => {
  openProductTargetMock.mockClear();
  // The component doesn't actually open windows, but we want a
  // safety net so a regression doesn't accidentally trigger the
  // default browser.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).windowOpen = window.open;
  vi.spyOn(window, 'open').mockImplementation(() => null);
});

describe('ProductLink', () => {
  it('renders an anchor with the href preserved (cmd/middle-click still work)', () => {
    renderWith(<ProductLink href="https://example.com">link</ProductLink>);
    const a = screen.getByTestId('product-link');
    expect(a.tagName).toBe('A');
    expect(a.getAttribute('href')).toBe('https://example.com');
  });

  it('classifies a URL and routes left-click through dockOpener', () => {
    renderWith(<ProductLink href="https://example.com">link</ProductLink>);
    const a = screen.getByTestId('product-link');
    fireEvent.click(a, { button: 0 });
    expect(openProductTargetMock).toHaveBeenCalledTimes(1);
    expect(openProductTargetMock).toHaveBeenCalledWith(
      'https://example.com',
      expect.objectContaining({
        currentAppPath: '/Users/me/app',
        spaceRootPath: '/Users/me/space',
      }),
    );
  });

  it('classifies an absolute path and routes left-click through dockOpener', () => {
    renderWith(<ProductLink href="/Users/me/app/src/index.ts">file</ProductLink>);
    const a = screen.getByTestId('product-link');
    fireEvent.click(a, { button: 0 });
    expect(openProductTargetMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT route a cmd-click (preserves the system-browser intent)', () => {
    renderWith(<ProductLink href="https://example.com">link</ProductLink>);
    const a = screen.getByTestId('product-link');
    fireEvent.click(a, { button: 0, metaKey: true });
    expect(openProductTargetMock).not.toHaveBeenCalled();
  });

  it('does NOT route a middle-click', () => {
    renderWith(<ProductLink href="https://example.com">link</ProductLink>);
    const a = screen.getByTestId('product-link');
    fireEvent.click(a, { button: 1 });
    expect(openProductTargetMock).not.toHaveBeenCalled();
  });

  it('marks unclassifiable input as such (still renders an anchor)', () => {
    renderWith(<ProductLink href="hello world">link</ProductLink>);
    const a = screen.getByTestId('product-link-unclassified');
    expect(a.getAttribute('data-product-kind')).toBe('unknown');
    fireEvent.click(a, { button: 0 });
    // No opener for unclassifiable input.
    expect(openProductTargetMock).not.toHaveBeenCalled();
  });

  it('default title hints "在右侧 Dock 打开"', () => {
    renderWith(<ProductLink href="https://example.com">link</ProductLink>);
    const a = screen.getByTestId('product-link');
    expect(a.getAttribute('title')).toBe('在右侧 Dock 打开');
  });
});
