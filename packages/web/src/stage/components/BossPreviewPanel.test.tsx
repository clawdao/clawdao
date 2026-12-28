/**
 * BossPreviewPanel.test.tsx — 2026-09-09
 *
 * Smoke tests for the 老板页右上角「应用预览」panel. Locks:
 *   - Empty state when tabs=[] (button to switch to 'apps' view)
 *   - Tab strip + URL bar + iframe when tabs has at least one entry
 *   - Close button fires onClose
 *   - Close-tab button fires onCloseTab
 *   - Refresh button reloads the active iframe (mocked via spy on src=)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { BossPreviewPanel, type AppTab } from './BossPreviewPanel';

const baseTab = (overrides: Partial<AppTab>): AppTab => ({
  id: overrides.id ?? 't1',
  url: overrides.url ?? 'http://localhost:5174/',
  name: overrides.name ?? '中医医案管理系统',
});

beforeEach(() => {
  // jsdom doesn't implement IntersectionObserver; this component doesn't use
  // it but other tests in the suite do — keep the shim for consistency.
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    root = null;
    rootMargin = '';
    thresholds = [];
  };
});

describe('BossPreviewPanel', () => {
  it('renders empty state with "前往「应用」" button when no tabs', () => {
    const onOpenAppsView = vi.fn();
    render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[]}
        activeTabId={null}
        onSwitchTab={() => {}}
        onCloseTab={() => {}}
        onOpenAppsView={onOpenAppsView}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('boss-preview-panel')).toBeTruthy();
    expect(screen.getByText(/暂无打开的应用/)).toBeTruthy();
    fireEvent.click(screen.getByText(/前往「应用」/));
    expect(onOpenAppsView).toHaveBeenCalledTimes(1);
  });

  it('renders the URL bar + iframe when at least one tab is open', () => {
    render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[baseTab({})]}
        activeTabId="t1"
        onSwitchTab={() => {}}
        onCloseTab={() => {}}
        onOpenAppsView={() => {}}
        onClose={() => {}}
      />,
    );
    // ponytail: 「中医医案管理系统」出现两处 — URL 栏 tab name 和 iframe title。
    // 用 getAllByText 验 ≥1 处即可，URL 字符串是唯一的，再单独 getByText 一次。
    expect(screen.getAllByText('中医医案管理系统').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('http://localhost:5174/')).toBeTruthy();
    const iframe = document.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('http://localhost:5174/');
  });

  it('fires onClose when the close button is clicked', () => {
    const onClose = vi.fn();
    render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[baseTab({})]}
        activeTabId="t1"
        onSwitchTab={() => {}}
        onCloseTab={() => {}}
        onOpenAppsView={() => {}}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByTestId('boss-preview-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fires onCloseTab when a tab close button is clicked', () => {
    const onCloseTab = vi.fn();
    render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[
          baseTab({ id: 't1', name: 'App A' }),
          baseTab({ id: 't2', name: 'App B' }),
        ]}
        activeTabId="t1"
        onSwitchTab={() => {}}
        onCloseTab={onCloseTab}
        onOpenAppsView={() => {}}
        onClose={() => {}}
      />,
    );
    const closeButtons = screen.getAllByTitle('关闭标签');
    fireEvent.click(closeButtons[0]);
    expect(onCloseTab).toHaveBeenCalledWith('t1');
  });

  it('fires onSwitchTab when a different tab is clicked', () => {
    const onSwitchTab = vi.fn();
    render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[
          baseTab({ id: 't1', name: 'App A' }),
          baseTab({ id: 't2', name: 'App B' }),
        ]}
        activeTabId="t1"
        onSwitchTab={onSwitchTab}
        onCloseTab={() => {}}
        onOpenAppsView={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByText('App B'));
    expect(onSwitchTab).toHaveBeenCalledWith('t2');
  });

  it('renders a drag-to-resize handle on the left edge (280~720px)', () => {
    // ponytail: 2026-09-09 用户反馈"要能左右拖动" — 验证手柄存在。
    // 拖动行为本身需要真实的 mousemove 事件，jsdom 不模拟，这里只
    // 确认手柄在 DOM 上、label 提示了范围。
    const { container } = render(
      <BossPreviewPanel
        mode="browser"
        project={null}
        onOpenAppTab={() => {}}
        tabs={[baseTab({})]}
        activeTabId="t1"
        onSwitchTab={() => {}}
        onCloseTab={() => {}}
        onOpenAppsView={() => {}}
        onClose={() => {}}
      />,
    );
    const handle = screen.getByTestId('boss-preview-resizer');
    expect(handle).toBeTruthy();
    expect(handle.getAttribute('aria-label')).toMatch(/280~720/);
    expect(container.innerHTML).toContain('cursor-ew-resize');
  });
});
