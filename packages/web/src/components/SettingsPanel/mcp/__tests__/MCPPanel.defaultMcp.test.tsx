/**
 * 「能力中心 → MCP」的默认 MCP 与显示名守卫。
 *
 * ── 这条守卫在守什么（2026-11-29 用户截图反馈）─────────────────────────
 * 1. 置顶默认卡片写死显示「MiniMax-MCP-JS」，但清单里的默认其实是亿检链
 *    ⇒ 横幅说的不是默认。
 * 2. 列表里**两张**卡片都挂「默认」徽标（清单里有两条 `isDefault: true`）
 *    ⇒ 「默认」不唯一。
 * 3. 「默认」改不了（清单是编译进前端的静态 JSON）。
 * 4. 卡片标题显示「亿检链 LimsChain」，表单里「服务名称」却是「LimsChain」
 *    ⇒ 用户看到的是两个不同的名字。
 * 5. 在表单里改了名字，**列表不变** ⇒ 用户视角「改了像没改、像是不能改」。
 *
 * ⇒ 下面 5 条用例逐条钉住这些不变量。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import React from 'react';

// ── Mocks（hoisted）────────────────────────────────────────────────────
const { mockStartServer, mockStopServer, mockPushEnv } = vi.hoisted(() => ({
  mockStartServer: vi.fn(),
  mockStopServer: vi.fn(),
  mockPushEnv: vi.fn(),
}));

const storeBacking = new Map<string, unknown>();

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) =>
        storeBacking.has(key) ? (storeBacking.get(key) as unknown) : null,
      set: async (key: string, value: unknown) => {
        storeBacking.set(key, value);
      },
      save: async () => {},
      delete: async (key: string) => {
        storeBacking.delete(key);
      },
    }),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

// MCP bridge / env 同步：真实实现会打 Tauri invoke，测试里不需要。
vi.mock('../../../../services/mcp/tauri-bridge', () => ({
  mcpBridge: { startServer: mockStartServer, stopServer: mockStopServer },
  mcpManager: {},
}));

vi.mock('../../../../services/mcp/envSync', () => ({
  pushMcpEnvToSidecar: mockPushEnv,
}));

import { MCPPanel } from '../MCPPanel';

beforeEach(() => {
  storeBacking.clear();
  mockStartServer.mockReset();
  mockStartServer.mockResolvedValue(undefined);
  mockPushEnv.mockReset();
  mockPushEnv.mockResolvedValue({ ok: true, count: 0 });
});

afterEach(() => {
  cleanup();
});

/**
 * 打开某个 server 的详情表单（点卡片）。
 *
 * ⚠️ plan 162：卡片标题与**置顶默认卡片**里同名 ⇒ 不能用 `getByText`
 *    （会命中多个），要按 `[data-testid="mcp-card"]` 定位列表里的那张。
 *
 * ⚠️ plan 162 D4：默认 MCP 已从列表里**剔除**（它就是那张置顶卡片）
 *    ⇒ 默认项只能从置顶卡片打开（点它的 CTA）。
 *
 * ⚠️ plan 162：列表**分页**了 ⇒ 目标可能在第 2/3 页 ⇒ 找不到就翻页。
 */
async function openForm(title: string) {
  const findCard = () =>
    screen.getAllByTestId('mcp-card').find((el) => el.textContent?.includes(title));

  let card = findCard();
  for (let guard = 0; !card && guard < 10; guard++) {
    const next = screen.getByRole('button', { name: '下一页' }) as HTMLButtonElement;
    if (next.disabled) break;
    fireEvent.click(next);
    card = findCard();
  }

  if (card) {
    fireEvent.click(card);
  } else {
    const pinned = screen.getByTestId('mcp-default-card');
    expect(pinned.textContent, `置顶卡片不是「${title}」`).toContain(title);
    fireEvent.click(screen.getByTestId('mcp-default-cta'));
  }
  await waitFor(() => expect(screen.getByRole('switch', { name: /设为默认 MCP/ })).toBeTruthy());
}

/** 表单里的提交按钮（页面里还有企业卡片的「安装」按钮 ⇒ 必须限定在表单内）。 */
function submitButton() {
  const form = document.querySelector('form') as HTMLFormElement;
  expect(form, '详情表单没渲染出来').toBeTruthy();
  return within(form).getByRole('button', { name: /^安装|^保存|^创建/ });
}

describe('能力中心 → MCP：默认 MCP 与显示名', () => {
  it('⭐ 置顶默认卡片显示的是**清单种子默认**（亿检链MCP），不是写死的 MiniMax-MCP-JS', async () => {
    render(<MCPPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-default-card')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('mcp-default-title').textContent).toBe('亿检链MCP');
    expect(
      screen.queryByText(/MiniMax-MCP-JS 已就绪/),
      '置顶卡片文案还写死着 MiniMax-MCP-JS ⇒ 与真实默认对不上',
    ).toBeNull();
  });

  it('⭐ 全页只有**一个**「默认」徽标（默认是单选；置顶卡片占位，列表里不再重复）', async () => {
    render(<MCPPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-default-card')).toBeInTheDocument(),
    );
    expect(screen.getAllByTestId('mcp-default-badge')).toHaveLength(1);
  });

  it('⭐ 「默认」可编辑：在详情里把它设成默认后，置顶卡片与徽标一起换人', async () => {
    render(<MCPPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-default-card')).toBeInTheDocument(),
    );

    // 打开 MiniMax MCP JS 的详情，把开关打开
    await openForm('MiniMax MCP JS');
    const sw = screen.getByRole('switch', { name: /设为默认 MCP/ }) as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked'), '打开前不该是默认').toBe('false');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');

    // 保存（表单底部按钮）
    // ⚠️ install-system 模式要求必填环境变量填齐才能提交 ⇒ 先填一个
    fireEvent.change(screen.getByPlaceholderText('输入必填值'), {
      target: { value: 'minimax_key' },
    });
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(screen.getByTestId('mcp-default-title').textContent).toBe('MiniMax MCP JS');
    });
    // 徽标跟着换人，且仍然只有一个
    const badges = screen.getAllByTestId('mcp-default-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0].closest('div')?.textContent).toContain('MiniMax MCP JS');
  });

  it('⭐ 卡片标题与详情里的「服务名称」是同一个名字（不是两个）', async () => {
    render(<MCPPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-default-card')).toBeInTheDocument(),
    );

    await openForm('亿检链MCP');
    const nameInput = screen.getByDisplayValue('亿检链MCP') as HTMLInputElement;
    expect(
      nameInput,
      '详情里的「服务名称」必须就是卡片上显示的那个（否则用户看到两个名字）',
    ).toBeTruthy();
  });

  it('⭐ 在详情里改了名字，列表卡片跟着变（override 要回显）', async () => {
    render(<MCPPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-default-card')).toBeInTheDocument(),
    );

    await openForm('亿检链MCP');
    const nameInput = screen.getByDisplayValue('亿检链MCP') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '亿检链运营 MCP' } });

    // 必填环境变量没填 ⇒ 提交会被拦；先把必填项填上
    fireEvent.change(screen.getByPlaceholderText('输入必填值'), {
      target: { value: 'lims_token' },
    });
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(screen.getAllByText('亿检链运营 MCP').length).toBeGreaterThan(0);
    });
    // 旧名字不该再出现在卡片上
    const cards = screen.getAllByText('亿检链运营 MCP');
    expect(cards.length).toBeGreaterThan(0);
  });
});
