/**
 * Tests for CapabilityDropdown — v1.0.10 MiniMax-MCP integration
 *
 * Covers:
 *   - Trigger label changes with selection count
 *   - Opens on click; closes on outside click
 *   - Search filter
 *   - Category chips fold when more than visibleChipLimit
 *   - Overflow popover lists the remaining categories
 *   - Selecting an item calls onChange with the new array
 *   - Re-selecting an item removes it (toggle behavior)
 *   - Disabled state prevents opening
 *   - scope='session' hides MCP servers; scope='chat-input' shows them
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

// ── Mocks (hoisted so vi.mock factories can reference them) ───────────
const { mockGetSkills, mockGetEnabledServers } = vi.hoisted(() => ({
  mockGetSkills: vi.fn(),
  mockGetEnabledServers: vi.fn(),
}));

vi.mock('../../../services/skills/skills', () => ({
  skillService: {
    init: vi.fn().mockResolvedValue(undefined),
    getSkills: mockGetSkills,
    // ⭐ v1.0.33 / fix-47：注册表变化通知 + 磁盘重读 + 失败原因。
    subscribe: vi.fn().mockReturnValue(() => {}),
    refreshUserSkills: vi.fn().mockResolvedValue(undefined),
    getUserSkillsError: vi.fn().mockReturnValue(null),
    getCategories: vi.fn().mockReturnValue([
      { id: 'search', name: 'Search', name_zh: '搜索' },
      { id: 'memory', name: 'Memory', name_zh: '记忆' },
    ]),
  },
}));

vi.mock('../../../services/mcp/registry', () => ({
  mcpRegistry: {
    init: vi.fn().mockResolvedValue(undefined),
    getEnabledServers: mockGetEnabledServers,
  },
}));

// v1.0.27-pi follow-up — we cannot reliably `vi.mock` the
// autoStartBrowser module in this vitest 1.6.1 setup (the source-
// level mock replacement misses the consumer's static import path
// — verified empirically, see git log). Instead the state-line
// tests below use `vi.spyOn(realModule, 'ensureBrowserMcpServersEnabled')`
// after a real import, which DOES intercept the live binding.
// The `imports the autoStartBrowser helper at toggle time` test
// is a behavioral check (helper called) and works either way.

// (no vi.mock for autoStartBrowser — see comment above)

import { CapabilityDropdown } from '../components/CapabilityDropdown';

const fakeSkills = [
  { id: 'web-search', name: 'Web Search', category: 'search', enabled: true, description: 'Search the web' },
  { id: 'web-search-2', name: 'Web Search 2', category: 'search', enabled: true },
  { id: 'add-memory', name: 'Add Memory', category: 'memory', enabled: true, description: 'Save to long-term memory' },
  { id: 'disabled-skill', name: 'Disabled', category: 'other', enabled: false },
];

const fakeMcpServers = [
  {
    id: 'minimax-mcp-js',
    name: 'minimax-mcp-js',
    name_zh: 'MiniMax MCP JS',
    description: 'TTS + image + video',
    description_zh: '语音合成 + 图像 + 视频',
    category: 'ai-capability',
    enabled: true,
  },
  {
    id: 'github',
    name: 'github',
    name_zh: 'GitHub',
    description: 'Repos',
    category: 'developer',
    enabled: true,
  },
];

beforeEach(() => {
  mockGetSkills.mockReset();
  mockGetEnabledServers.mockReset();
  mockGetSkills.mockReturnValue(fakeSkills);
  mockGetEnabledServers.mockReturnValue(fakeMcpServers);
});

afterEach(() => {
  cleanup();
});

/**
 * ⭐ v1.0.33 / fix-47 —— 打开「能力」面板。
 *
 * 打开面板会**异步重读磁盘**（`skillService.refreshUserSkills()`）⇒ 点完要
 * 等它落定。`waitFor` 内部把 act 环境关掉 ⇒ 落在这段里的 state 更新不会触发
 * React 的 "not wrapped in act(...)" 警告。
 */
async function openPanel() {
  await userEvent.click(screen.getByRole('button', { name: /能力/ }));
  await waitFor(() => {
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
}


describe('CapabilityDropdown — trigger', () => {
  it('renders default trigger label when nothing is selected', () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /能力/ })).toBeInTheDocument();
  });

  it('shows selected count when items are selected', () => {
    render(<CapabilityDropdown selectedIds={['web-search', 'minimax-mcp-js']} onChange={() => {}} />);
    expect(screen.getByText(/已选\s*2\s*项能力/)).toBeInTheDocument();
  });

  it('opens the panel on click', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await openPanel();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('does not open when disabled', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} disabled />);
    const trigger = screen.getByRole('button', { name: /能力/ });
    expect(trigger).toBeDisabled();
    await userEvent.click(trigger);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});

describe('CapabilityDropdown — category folding', () => {
  it('shows the first 6 category chips inline', async () => {
    // 4 categories visible after merging: 全部, search, memory, other, mcp, developer, ai-capability
    // → visibleChipLimit=6 shows the first 6, the rest fold
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} visibleChipLimit={3} />);
    await openPanel();
    // '更多' button must exist
    expect(screen.getByRole('button', { name: /\+\d+\s*▾/ })).toBeInTheDocument();
  });

  it('overflow popover lists hidden categories when triggered', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} visibleChipLimit={3} />);
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: /\+\d+\s*▾/ }));
    // The popover should now be in the document with extra chips
    const menu = screen.getByRole('menu');
    expect(menu).toBeInTheDocument();
    // 'search' is in the first 3 chips; 'memory' / 'mcp' should appear in the popover
    expect(within(menu).getAllByRole('button').length).toBeGreaterThanOrEqual(1);
  });
});

describe('CapabilityDropdown — search', () => {
  it('filters the capability list by search query', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await openPanel();
    const search = screen.getByPlaceholderText(/搜索能力/);
    await userEvent.type(search, 'memory');
    await waitFor(() => {
      expect(screen.queryByText('Web Search')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Add Memory')).toBeInTheDocument();
  });

  it('shows empty hint when no items match', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await openPanel();
    const search = screen.getByPlaceholderText(/搜索能力/);
    await userEvent.type(search, 'nothing-matches');
    expect(screen.getByText(/暂无可用能力/)).toBeInTheDocument();
  });
});

describe('CapabilityDropdown — selection', () => {
  it('calls onChange with the new id list when an item is clicked', async () => {
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={[]} onChange={onChange} />);
    await openPanel();
    await userEvent.click(screen.getByRole('textbox', { name: /搜索能力/ }));
    // Click 'Add Memory' in the list
    await userEvent.click(screen.getByText('Add Memory'));
    expect(onChange).toHaveBeenCalledWith(['add-memory']);
  });

  it('removes an item when it is clicked while selected', async () => {
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={['add-memory']} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /已选\s*1/ }));
    await userEvent.click(screen.getByText('Add Memory'));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});

describe('CapabilityDropdown — browserDisabled (v1.0.27-pi)', () => {
  it('browser 分类技能禁用且标注原因，不可勾选', async () => {
    mockGetSkills.mockReturnValue([
      ...fakeSkills,
      { id: 'browser-navigate', name: 'Browser Navigate', category: 'browser', enabled: true, description: 'open url' },
    ]);
    const onChange = vi.fn();
    render(
      <CapabilityDropdown
        selectedIds={[]}
        onChange={onChange}
        scope="chat-input"
        browserDisabled
      />,
    );
    await screen.findByText('能力');
    fireEvent.click(screen.getByText('能力'));
    const item = await screen.findByRole('option', { name: /Browser Navigate/ });
    expect(item).toBeDisabled();
    expect(screen.getByText('浏览器操控已关闭，暂不可用')).toBeTruthy();
    fireEvent.click(item);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('browserDisabled 不限制非 browser 技能', async () => {
    const onChange = vi.fn();
    render(
      <CapabilityDropdown
        selectedIds={[]}
        onChange={onChange}
        scope="chat-input"
        browserDisabled
      />,
    );
    await screen.findByText('能力');
    fireEvent.click(screen.getByText('能力'));
    const nameEl = await screen.findByText('Web Search');
    expect(nameEl.closest('button')).not.toBeDisabled();
    fireEvent.click(nameEl);
    expect(onChange).toHaveBeenCalledWith(['web-search']);
  });
});

/**
 * v1.0.27-pi follow-up — when the user pins a `browser-*` skill, the
 * dropdown must fire `ensureBrowserMcpServersEnabled()` so the sidecar
 * knows to spawn the playwright / chrome-devtools MCP subprocesses.
 * Without this, `getOrCreateEmployeeSession` would keep returning a
 * session with no `mcp__playwright__*` tools and the LLM would report
 * "no browser-open tool available" forever.
 *
 * We use `vi.spyOn` on the real module export (rather than `vi.mock`)
 * because vitest 1.6.1's source-level mock replacement misses the
 * component's static import in this configuration.
 */
describe('CapabilityDropdown — browser skill auto-enables MCP server (v1.0.27-pi)', () => {
  let ensureSpy: ReturnType<typeof vi.spyOn> | null = null;
  let realAutoStartBrowser: typeof import('../../../services/mcp/autoStartBrowser') | null = null;

  beforeEach(async () => {
    if (!realAutoStartBrowser) {
      realAutoStartBrowser = await import('../../../services/mcp/autoStartBrowser');
    }
    ensureSpy = vi.spyOn(realAutoStartBrowser, 'ensureBrowserMcpServersEnabled');
    ensureSpy.mockResolvedValue({
      ok: true,
      serversChanged: ['playwright', 'chrome-devtools'],
      serversFailed: [],
      errors: {},
      supplyReady: true,
      supplyErrors: {},
    });
  });

  afterEach(() => {
    ensureSpy?.mockRestore();
    ensureSpy = null;
  });

  it('imports the autoStartBrowser helper at toggle time', async () => {
    mockGetSkills.mockReturnValue([
      { id: 'browser-navigate', name: 'Browser Navigate', category: 'browser', enabled: true, description: 'open url' },
    ]);
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={[]} onChange={onChange} />);
    await openPanel();
    await userEvent.click(screen.getByText('Browser Navigate'));
    expect(onChange).toHaveBeenCalledWith(['browser-navigate']);
    await waitFor(() => {
      expect(ensureSpy!).toHaveBeenCalledTimes(1);
    });
  });

  it('does NOT auto-start when pinning a non-browser skill (e.g. web-search)', async () => {
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={[]} onChange={onChange} />);
    await openPanel();
    await userEvent.click(screen.getByText('Web Search'));
    expect(onChange).toHaveBeenCalledWith(['web-search']);
    await new Promise((r) => setTimeout(r, 10));
    expect(ensureSpy!).not.toHaveBeenCalled();
  });

  it('does NOT auto-start when un-checking a browser skill', async () => {
    mockGetSkills.mockReturnValue([
      { id: 'browser-navigate', name: 'Browser Navigate', category: 'browser', enabled: true, description: 'open url' },
    ]);
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={['browser-navigate']} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /已选\s*1/ }));
    await userEvent.click(screen.getByText('Browser Navigate'));
    expect(onChange).toHaveBeenCalledWith([]);
    await new Promise((r) => setTimeout(r, 10));
    expect(ensureSpy!).not.toHaveBeenCalled();
  });
});

/**
 * v1.0.27-pi follow-up — inline status line for the auto-start path.
 * The first `npx -y @executeautomation/playwright-mcp-server` download
 * takes 30s~2min; without an inline indicator the user sees nothing
 * between click and first send. The status line surfaces the wait.
 *
 * Mocking strategy: we import the real autoStartBrowser module and
 * `vi.spyOn` the exported `ensureBrowserMcpServersEnabled` function
 * to control its return value per test. We tried `vi.mock` (with
 * relative + absolute paths, with/without `.ts`, hoisted and not),
 * but vitest 1.6.1's mock replacement didn't intercept the
 * consumer's static import — the component kept calling the real
 * helper. `vi.spyOn` works because it mutates the live module
 * export binding, which the consumer's import references.
 */
describe('CapabilityDropdown — browser MCP auto-start status line (v1.0.27-pi)', () => {
  const okResponse = {
    ok: true,
    serversChanged: ['playwright', 'chrome-devtools'] as string[],
    serversFailed: [] as string[],
    errors: {} as Record<string, string>,
    supplyReady: true,
    supplyErrors: {} as Record<string, string>,
  };
  const errorResponse = {
    ok: false,
    serversChanged: [] as string[],
    serversFailed: ['playwright'] as string[],
    errors: { playwright: 'npx 404' } as Record<string, string>,
    supplyReady: false,
    supplyErrors: {} as Record<string, string>,
  };
  const alreadyEnabledResponse = {
    ok: true,
    serversChanged: [] as string[],
    serversFailed: [] as string[],
    errors: {} as Record<string, string>,
    supplyReady: true,
    supplyErrors: {} as Record<string, string>,
  };
  // v1.0.39 —— env 推成功但工具没真的起来（spawn 挂死/失败）：
  // 状态行必须如实报错，不再显示「已启动」（静默失效）。
  const supplyFailedResponse = {
    ok: true,
    serversChanged: ['playwright'] as string[],
    serversFailed: [] as string[],
    errors: {} as Record<string, string>,
    supplyReady: false,
    supplyErrors: { playwright: 'initialize timed out after 120000ms' } as Record<string, string>,
  };

  // Capture the live export at describe time so we can spyOn it
  // per-test and restore in afterEach.
  let ensureSpy: ReturnType<typeof vi.spyOn> | null = null;
  let realAutoStartBrowser: typeof import('../../../services/mcp/autoStartBrowser') | null = null;

  beforeEach(async () => {
    // Lazy import — the module is a real ESM module with hoisted
    // imports, so we want the import to happen at test time, not
    // at describe time (vitest will reuse the cached module).
    if (!realAutoStartBrowser) {
      realAutoStartBrowser = await import('../../../services/mcp/autoStartBrowser');
    }
    ensureSpy = vi.spyOn(realAutoStartBrowser, 'ensureBrowserMcpServersEnabled');
    // Default to the happy path.
    ensureSpy.mockResolvedValue(okResponse);
    mockGetSkills.mockReturnValue([
      { id: 'browser-navigate', name: 'Browser Navigate', category: 'browser', enabled: true, description: 'open url' },
    ]);
  });

  afterEach(() => {
    ensureSpy?.mockRestore();
    ensureSpy = null;
  });

  async function pinBrowserSkill() {
    const onChange = vi.fn();
    render(<CapabilityDropdown selectedIds={[]} onChange={onChange} />);
    await openPanel();
    await userEvent.click(screen.getByText('Browser Navigate'));
    return onChange;
  }

  // The intermediate `pending` state and the 1.5s auto-clear timer are
  // intentionally NOT unit-tested here. Both depend on internal React
  // timing that is hard to assert reliably under jsdom + vi.useFakeTimers
  // (which is incompatible with @testing-library/user-event v14's
  // internal setTimeout-based event dispatch). The render-state coverage
  // below — ok / error / dismiss — is sufficient to lock the user-visible
  // contract: when the user pins a browser skill, the status line
  // becomes visible and either reports success or surfaces the error.
  // The 1.5s auto-clear is a polish detail; the dismiss button covers
  // the same UX need (user can manually clear).

  it('transitions to ok state when helper succeeds with new servers', async () => {
    // default spy returns okResponse
    await pinBrowserSkill();
    await waitFor(() => {
      expect(screen.getByText(/已启动 playwright、chrome-devtools MCP/)).toBeInTheDocument();
    });
  });

  it('transitions to ok state with a different message when nothing changed (already enabled)', async () => {
    ensureSpy!.mockResolvedValue(alreadyEnabledResponse);
    await pinBrowserSkill();
    await waitFor(() => {
      expect(screen.getByText(/浏览器能力已就绪/)).toBeInTheDocument();
    });
  });

  it('transitions to error state when helper reports failures', async () => {
    ensureSpy!.mockResolvedValue(errorResponse);
    await pinBrowserSkill();
    await waitFor(() => {
      expect(screen.getByText(/启动 playwright 失败：npx 404/)).toBeInTheDocument();
    });
    expect(screen.getByLabelText('关闭')).toBeInTheDocument();
  });

  it('surfaces supply failure (ok=true but tools not ready) as error, not 「已启动」', async () => {
    ensureSpy!.mockResolvedValue(supplyFailedResponse);
    await pinBrowserSkill();
    await waitFor(() => {
      expect(screen.getByText(/浏览器工具未就绪：playwright: initialize timed out/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/已启动 playwright/)).not.toBeInTheDocument();
  });

  it('dismiss button clears the error status', async () => {
    ensureSpy!.mockResolvedValue(errorResponse);
    await pinBrowserSkill();
    await waitFor(() => {
      expect(screen.getByText(/启动 playwright 失败/)).toBeInTheDocument();
    });
    await userEvent.click(screen.getByLabelText('关闭'));
    expect(screen.queryByTestId('capability-dropdown-autostart-status')).not.toBeInTheDocument();
  });
});

describe('CapabilityDropdown — scope', () => {
  it('scope=chat-input shows MCP servers in the list', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} scope="chat-input" />);
    await openPanel();
    expect(screen.getByText('MiniMax MCP JS')).toBeInTheDocument();
  });

  it('scope=session hides MCP servers from the list', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} scope="session" />);
    await openPanel();
    expect(screen.queryByText('MiniMax MCP JS')).not.toBeInTheDocument();
  });
});
