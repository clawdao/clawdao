/**
 * Tests for McpServerForm — v1.0.10 MiniMax-MCP integration (round 3)
 *
 * Round-3 changes (per user feedback):
 *   - No more comma-separated KEYS text inputs in either mode.
 *   - install-system: per-key rows pre-filled from registry; custom rows
 *     added via "添加自定义环境变量" button.
 *   - create-enterprise / edit-enterprise: empty rows initially, user
 *     uses the button to add key-value pairs (collected into
 *     requiredEnvKeys on save).
 *   - Optional env vars: directly editable, NO toggle checkbox.
 *
 * Covers:
 *   - install-system reads-only server fields + editable required env
 *   - install-system pre-fills env values from the store
 *   - install-system: required env block prevents submit if any value empty
 *   - install-system: persists env + calls startServer + triggers onSubmitted
 *   - install-system: skips empty optional env keys when calling startServer
 *   - install-system: includes optional env keys when filled in
 *   - install-system: "添加自定义环境变量" adds editable rows
 *   - create-enterprise: empty rows initially, add custom env vars, save
 *   - edit-enterprise: shows initial server fields + can add custom env vars
 *   - stdio vs http/sse branches
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

// ── Mocks (hoisted) ────────────────────────────────────────────────────
const { mockStartServer, mockStopServer, mockStoreGet, mockStoreSet, mockStoreSave } = vi.hoisted(() => ({
  mockStartServer: vi.fn(),
  mockStopServer: vi.fn(),
  mockStoreGet: vi.fn(),
  mockStoreSet: vi.fn(),
  mockStoreSave: vi.fn(),
}));

// In-memory store so get/set round-trips during tests.
const storeBacking = new Map<string, unknown>();
mockStoreGet.mockImplementation((async (key: string) => {
  return storeBacking.has(key) ? (storeBacking.get(key) as unknown) : null;
}) as never);
mockStoreSet.mockImplementation((async (key: string, value: unknown) => {
  storeBacking.set(key, value);
}) as never);
mockStoreSave.mockImplementation((async () => {}) as never);

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: mockStoreGet,
      set: mockStoreSet,
      save: mockStoreSave,
      delete: async (k: string) => {
        storeBacking.delete(k);
      },
    }),
  },
}));

vi.mock('../../../services/mcp/tauri-bridge', () => ({
  mcpBridge: {
    startServer: mockStartServer,
    stopServer: mockStopServer,
  },
}));

import { McpServerForm } from '../components/McpServerForm';

const systemStdioServer = {
  id: 'github',
  name: 'github',
  name_zh: 'GitHub',
  description: 'GitHub platform integration',
  description_zh: 'GitHub 平台集成',
  category: 'developer',
  transportType: 'stdio' as const,
  command: 'npx',
  defaultArgs: ['-y', '@modelcontextprotocol/server-github'],
  authType: 'api_key' as const,
  requiredEnvKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
  optionalEnvKeys: ['GITHUB_API_URL'],
  type: 'system' as const,
  enabled: false,
};

const enterpriseServer = {
  id: 'enterprise-my-mcp',
  name: 'my-mcp',
  name_zh: '我的 MCP',
  description: 'My enterprise MCP',
  description_zh: '我的企业 MCP',
  category: 'enterprise',
  transportType: 'http' as const,
  url: 'https://example.com/mcp',
  authType: 'bearer_token' as const,
  requiredEnvKeys: ['API_TOKEN'],
  optionalEnvKeys: [],
  type: 'enterprise' as const,
  enabled: true,
};

beforeEach(() => {
  storeBacking.clear();
  mockStartServer.mockReset();
  mockStartServer.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe('McpServerForm — install-system', () => {
  it('renders server info editable and per-key env inputs editable', () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    expect(screen.getByRole('heading', { name: /安装 GitHub/ })).toBeInTheDocument();
    // 服务名称 / 命令 fields are editable since a5a2cbc3 ("editable system
    // MCPs"): only mode === 'view' is read-only now.
    const nameInput = screen.getByDisplayValue('github') as HTMLInputElement;
    expect(nameInput).not.toHaveAttribute('readonly');
    const cmdInput = screen.getByDisplayValue('npx') as HTMLInputElement;
    expect(cmdInput).not.toHaveAttribute('readonly');
    // No comma-separated KEYS input (round-3 change)
    expect(screen.queryByPlaceholderText('API_KEY, API_SECRET')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('OPTIONAL_KEY')).not.toBeInTheDocument();
    // Required env var LABEL is shown (per-key form)
    expect(screen.getByText('GITHUB_PERSONAL_ACCESS_TOKEN')).toBeInTheDocument();
    // Optional env var LABEL is shown
    expect(screen.getByText('GITHUB_API_URL')).toBeInTheDocument();
    // Required env value input is password and editable
    const reqInput = screen.getByPlaceholderText('输入必填值') as HTMLInputElement;
    expect(reqInput.type).toBe('password');
    expect(reqInput).not.toHaveAttribute('readonly');
    // Optional env value input is plain text and editable
    const optInput = screen.getByPlaceholderText('输入可选值') as HTMLInputElement;
    expect(optInput.type).toBe('text');
    expect(optInput).not.toHaveAttribute('readonly');
  });

  it('blocks submit when required env var is empty', async () => {
    const onSubmitted = vi.fn();
    render(
      <McpServerForm
        mode="install-system"
        initial={systemStdioServer}
        onSubmitted={onSubmitted}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /^安装/ }));
    await waitFor(() => {
      expect(screen.getByText(/请填写所有必需环境变量/)).toBeInTheDocument();
    });
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(mockStartServer).not.toHaveBeenCalled();
  });

  it('persists env, calls startServer, and triggers onSubmitted on valid submit', async () => {
    const onSubmitted = vi.fn();
    render(
      <McpServerForm
        mode="install-system"
        initial={systemStdioServer}
        onSubmitted={onSubmitted}
      />,
    );
    await userEvent.type(screen.getByPlaceholderText('输入必填值'), 'ghp_secret123');
    await userEvent.click(screen.getByRole('button', { name: /^安装/ }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(mockStartServer).toHaveBeenCalledWith(
      'github',
      'npx',
      ['-y', '@modelcontextprotocol/server-github'],
      expect.objectContaining({ GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_secret123' }),
    );
    expect(storeBacking.get('mcp_env::github')).toEqual({
      GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_secret123',
    });
  });

  it('pre-fills env values from the store on mount', async () => {
    storeBacking.set('mcp_env::github', {
      GITHUB_PERSONAL_ACCESS_TOKEN: 'preset_value',
    });
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    const envInput = screen.getByPlaceholderText('输入必填值') as HTMLInputElement;
    await waitFor(() => {
      expect(envInput.value).toBe('preset_value');
    });
  });

  it('does not pass empty optional env keys to startServer', async () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    await userEvent.type(screen.getByPlaceholderText('输入必填值'), 'ghp_required');
    await userEvent.click(screen.getByRole('button', { name: /^安装/ }));
    await waitFor(() => expect(mockStartServer).toHaveBeenCalled());
    const envArg = mockStartServer.mock.calls[0]?.[3] as Record<string, string>;
    expect(envArg).toHaveProperty('GITHUB_PERSONAL_ACCESS_TOKEN');
    expect(envArg).not.toHaveProperty('GITHUB_API_URL');
  });

  it('includes optional env keys when the user fills them in', async () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    await userEvent.type(screen.getByPlaceholderText('输入必填值'), 'ghp_required');
    await userEvent.type(screen.getByPlaceholderText('输入可选值'), 'https://api.github.com');
    await userEvent.click(screen.getByRole('button', { name: /^安装/ }));
    await waitFor(() => expect(mockStartServer).toHaveBeenCalled());
    const envArg = mockStartServer.mock.calls[0]?.[3] as Record<string, string>;
    expect(envArg).toHaveProperty('GITHUB_API_URL', 'https://api.github.com');
  });

  // v1.0.37 —— 亿检链（limschain）的凭证获取指引。
  // 为什么要有：plan 159 后签发的是**用户级令牌**（不绑组织，一张跨全部组织）⇒
  //   用户**只填一项**就能用；组织切换由 select_tenant 在对话中处理，
  //   limschain_dao_id 在显式模式下被忽略 ⇒ 提示里要明确「不用填」。
  it('shows the credential setup hint for the limschain MCP', () => {
    render(
      <McpServerForm
        mode="install-system"
        initial={{
          ...systemStdioServer,
          id: 'limschain',
          name: 'LimsChain',
          name_zh: '亿检链 LimsChain',
          requiredEnvKeys: ['limschain_api_key'],
          optionalEnvKeys: ['limschain_base_url'],
        }}
      />,
    );
    expect(screen.getByText(/lims_/)).toBeInTheDocument();
    // ⭐ plan 159：旧文案「令牌自带 DAO 绑定 / 会话 token 须填 dao_id」已废弃；
    //   limschain_dao_id 不应作为可选项出现，提示里只说明它被忽略。
    expect(screen.queryByText('limschain_dao_id')).not.toBeInTheDocument();
    expect(screen.getByText(/select_tenant/)).toBeInTheDocument();
    // 必填项只有一项
    expect(screen.getByText('limschain_api_key')).toBeInTheDocument();
  });

  it('does not show a setup hint for MCPs without one', () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    expect(screen.queryByText(/lims_/)).not.toBeInTheDocument();
  });

  it('has a "添加自定义环境变量" button that adds editable rows', async () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    expect(screen.queryByPlaceholderText('EXTRA_KEY')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /添加自定义环境变量/ }));
    expect(screen.getByPlaceholderText('EXTRA_KEY')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('value')).toBeInTheDocument();
  });

  it('passes custom env vars through to startServer when filled', async () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    // Fill required
    await userEvent.type(screen.getByPlaceholderText('输入必填值'), 'ghp_x');
    // Add a custom env row
    await userEvent.click(screen.getByRole('button', { name: /添加自定义环境变量/ }));
    await userEvent.type(screen.getByPlaceholderText('EXTRA_KEY'), 'NODE_ENV');
    await userEvent.type(screen.getByPlaceholderText('value'), 'production');
    await userEvent.click(screen.getByRole('button', { name: /^安装/ }));
    await waitFor(() => expect(mockStartServer).toHaveBeenCalled());
    const envArg = mockStartServer.mock.calls[0]?.[3] as Record<string, string>;
    expect(envArg).toHaveProperty('NODE_ENV', 'production');
  });
});

describe('McpServerForm — create-enterprise', () => {
  it('starts with empty form (no env var rows by default)', () => {
    render(<McpServerForm mode="create-enterprise" />);
    expect(screen.getByRole('heading', { name: /新建 MCP 服务器/ })).toBeInTheDocument();
    // No env inputs by default — user must add via button
    expect(screen.queryByPlaceholderText('输入值')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('EXTRA_KEY')).not.toBeInTheDocument();
  });

  it('exposes a "添加自定义环境变量" button that adds rows', async () => {
    render(<McpServerForm mode="create-enterprise" />);
    await userEvent.click(screen.getByRole('button', { name: /添加自定义环境变量/ }));
    expect(screen.getByPlaceholderText('EXTRA_KEY')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('value')).toBeInTheDocument();
  });

  it('collects added env vars into requiredEnvKeys on submit', async () => {
    const onSubmitted = vi.fn();
    render(
      <McpServerForm mode="create-enterprise" onSubmitted={onSubmitted} />,
    );
    // Fill in the required base fields
    await userEvent.type(screen.getByPlaceholderText('My Enterprise MCP'), 'new-mcp');
    // Fill in the stdio fields (command + args)
    const cmdInputs = screen.getAllByPlaceholderText('npx');
    await userEvent.type(cmdInputs[0], 'my-cmd');
    // Add two custom env rows
    await userEvent.click(screen.getByRole('button', { name: /添加自定义环境变量/ }));
    const extraKeys = screen.getAllByPlaceholderText('EXTRA_KEY');
    const extraVals = screen.getAllByPlaceholderText('value');
    await userEvent.type(extraKeys[0], 'API_KEY');
    await userEvent.type(extraVals[0], 'secret');
    await userEvent.click(screen.getByRole('button', { name: /添加自定义环境变量/ }));
    const extraKeys2 = screen.getAllByPlaceholderText('EXTRA_KEY');
    const extraVals2 = screen.getAllByPlaceholderText('value');
    await userEvent.type(extraKeys2[1], 'DEBUG');
    await userEvent.type(extraVals2[1], 'true');
    await userEvent.click(screen.getByRole('button', { name: /创建/ }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    const saved = onSubmitted.mock.calls[0]?.[0];
    expect(saved?.requiredEnvKeys).toEqual(expect.arrayContaining(['API_KEY', 'DEBUG']));
    expect(saved?.optionalEnvKeys).toEqual([]);
  });
});

describe('McpServerForm — edit-enterprise', () => {
  it('lets the user edit the service name field', async () => {
    const onSubmitted = vi.fn();
    render(
      <McpServerForm
        mode="edit-enterprise"
        initial={enterpriseServer}
        onSubmitted={onSubmitted}
      />,
    );
    const nameInput = screen.getByDisplayValue('my-mcp') as HTMLInputElement;
    expect(nameInput).not.toHaveAttribute('readonly');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'renamed-mcp');
    await userEvent.click(screen.getByRole('button', { name: /保存/ }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    const saved = onSubmitted.mock.calls[0]?.[0];
    expect(saved?.name).toBe('renamed-mcp');
  });

  it('shows the "添加自定义环境变量" button (no toggle, no comma-separated keys)', () => {
    render(<McpServerForm mode="edit-enterprise" initial={enterpriseServer} />);
    expect(screen.queryByPlaceholderText('API_KEY, API_SECRET')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('OPTIONAL_KEY')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox').length).toBe(0);
    expect(screen.getByRole('button', { name: /添加自定义环境变量/ })).toBeInTheDocument();
  });
});

describe('McpServerForm — transport branches', () => {
  it('shows command + args textarea for stdio transport', () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    expect(screen.getByDisplayValue('npx')).toBeInTheDocument();
    const textareas = screen.getAllByRole('textbox').filter(
      (el) => el.tagName.toLowerCase() === 'textarea',
    ) as HTMLTextAreaElement[];
    const argsArea = textareas.find((t) => t.value.includes('server-github'));
    expect(argsArea, 'args textarea not found').toBeDefined();
    expect(argsArea!.value).toContain('-y');
    expect(argsArea!.value).toContain('@modelcontextprotocol/server-github');
  });

  it('shows URL field for http transport', () => {
    render(<McpServerForm mode="edit-enterprise" initial={enterpriseServer} />);
    const urlInput = screen.getByDisplayValue('https://example.com/mcp') as HTMLInputElement;
    expect(urlInput).toBeInTheDocument();
    expect(urlInput.tagName).toBe('INPUT');
  });

  it('does not render http fields when stdio', () => {
    render(<McpServerForm mode="install-system" initial={systemStdioServer} />);
    expect(screen.queryByPlaceholderText(/your-mcp-server\.example\.com/)).not.toBeInTheDocument();
  });
});
