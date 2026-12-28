/**
 * ProjectCard 按钮矩阵回归测试
 *
 * 回归目标（本批修复的 bug）：声明了 HTTP 能力的应用，运行中必须出现
 * 「主页」按钮。此前因 Rust struct 丢弃 ports 字段 + 卡片本地假状态，
 * 主页按钮在运行态也不出现。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
// v1.0.29 (fix-01 / W4) — ProjectCard now uses `useAppDispatch`
// for the dockOpener pipeline. Wrap renders in a Provider so
// the hook can find a store. We use a no-op store (no slices)
// because every ProjectCard-relevant slice is mocked above.
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

// ── 可控 mock ────────────────────────────────────────────────

const mockRuntime = {
  runState: 'stopped' as 'stopped' | 'starting' | 'running' | 'error',
  pid: null as number | null,
  entryUrl: null as string | null,
  error: null as string | null,
  start: vi.fn(async () => true),
  stop: vi.fn(async () => undefined),
};

let mockCaps: {
  kind: string;
  lifecycle: 'declared' | 'detected' | 'none';
  http: { port: number; healthPath?: string } | null;
  declaredPorts: number[];
  cli: boolean;
  startCommand: string | null;
} = { kind: 'app', lifecycle: 'declared', http: { port: 5180 }, declaredPorts: [5180], cli: false, startCommand: 'bun run dev' };

let mockMeta: unknown = {
  status: 'ok',
  meta: {
    schemaVersion: 1,
    description: '视频工厂',
    tags: ['video'],
    version: '1.0.0',
    kind: 'app',
    ports: { web: 5180 },
    protocol: { lifecycle: { start: ['bun', 'run', 'dev'] } },
    sourceManifests: [],
    generatedAt: '2026-07-20T00:00:00Z',
    generatorVersion: '1.0.30-pi',
  },
};

vi.mock('../hooks/useProjectMeta', () => ({
  useProjectMeta: () => ({ state: mockMeta, refresh: vi.fn() }),
}));

vi.mock('../../../services/project/useProjectRuntime', () => ({
  useProjectRuntime: () => mockRuntime,
}));

vi.mock('../../../services/project/projectInspector', async (importOriginal) => ({
  // 只桩探测；canStartApp / canOpenHomepage 用真货 —— 按钮矩阵就是它们算的。
  ...(await importOriginal<typeof import('../../../services/project/projectInspector')>()),
  inspectProject: async () => mockCaps,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(),
  revealItemInDir: vi.fn(),
}));

import { ProjectCard } from './ProjectCard';
import type { Project } from '../types';
import { revealItemInDir } from '@tauri-apps/plugin-opener';

const project: Project = {
  id: 'p1',
  name: '短视频自动生产系统',
  description: '',
  path: '/tmp/clawdao-video-factory',
  sourceType: 'local',
  tags: [],
  version: '1.0.0',
  createdAt: '2026-07-20T00:00:00Z',
  updatedAt: '2026-07-20T00:00:00Z',
  pinned: false,
  status: 'active',
};

function renderCard() {
  const store = configureStore({ reducer: {} });
  return render(
    <Provider store={store}>
      <ProjectCard
        project={project}
        onOpen={() => {}}
        onSettings={() => {}}
        onDelete={() => {}}
        onTogglePin={() => {}}
      />
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRuntime.runState = 'stopped';
  mockRuntime.pid = null;
  mockRuntime.entryUrl = null;
  mockRuntime.error = null;
  mockCaps = { kind: 'app', lifecycle: 'declared', http: { port: 5180 }, declaredPorts: [5180], cli: false, startCommand: 'bun run dev' };
});

describe('ProjectCard 按钮矩阵', () => {
  it('HTTP 应用运行中 → 必须出现「主页」按钮（回归 bug）', async () => {
    mockRuntime.runState = 'running';
    mockRuntime.pid = 12345;
    mockRuntime.entryUrl = 'http://localhost:5180/';
    renderCard();

    expect(await screen.findByText('主页')).toBeInTheDocument();
    expect(screen.getByText('停止')).toBeInTheDocument();
    expect(screen.getByText('运行中 → http://localhost:5180/')).toBeInTheDocument();
  });

  it('HTTP 应用未运行 → 「主页」仍显示（能力驱动，不依赖运行态），点击区显示「运行」', async () => {
    renderCard();
    expect(await screen.findByText('主页')).toBeInTheDocument();
    expect(screen.getByText('运行')).toBeInTheDocument();
  });

  it('纯 CLI 工具 → 显示「请在会话中调用」，无运行/主页按钮', async () => {
    mockCaps = { kind: 'node', lifecycle: 'none', http: null, declaredPorts: [], cli: true, startCommand: null };
    mockMeta = { status: 'absent' };
    renderCard();
    expect(await screen.findByText('请在会话中调用')).toBeInTheDocument();
    expect(screen.queryByText('运行')).not.toBeInTheDocument();
    expect(screen.queryByText('主页')).not.toBeInTheDocument();
  });

  it('空项目：声明了端口但没有任何启动脚本 → 无「运行」、无「主页」', async () => {
    // 用户报告的形状：项目只当工作目录用，设置里填过一个端口（所以 http
    // 非空、cli 也是 false），但 manifest 没声明 lifecycle.start、文件里也
    // 没探到启动命令。此时「运行」点下去必然失败、「主页」指向一个永远
    // 没人服务的端口 —— 两个都不该出现。
    mockCaps = { kind: 'unknown', lifecycle: 'none', http: { port: 3000 }, declaredPorts: [3000], cli: false, startCommand: null };
    mockMeta = { status: 'absent' };
    renderCard();

    expect(await screen.findByText('请在会话中调用')).toBeInTheDocument();
    expect(screen.queryByText('运行')).not.toBeInTheDocument();
    expect(screen.queryByText('主页')).not.toBeInTheDocument();
  });

  it('只提供终端服务的项目 → 同上', async () => {
    mockCaps = { kind: 'unknown', lifecycle: 'none', http: null, declaredPorts: [], cli: true, startCommand: null };
    mockMeta = { status: 'absent' };
    renderCard();

    expect(await screen.findByText('请在会话中调用')).toBeInTheDocument();
    expect(screen.queryByText('运行')).not.toBeInTheDocument();
    expect(screen.queryByText('主页')).not.toBeInTheDocument();
  });

  it('运行中但无 HTTP 端口 → 显示真实 pid，不显示主页', async () => {
    mockCaps = { kind: 'node', lifecycle: 'detected', http: null, declaredPorts: [], cli: false, startCommand: 'npm run dev' };
    mockRuntime.runState = 'running';
    mockRuntime.pid = 54321;
    mockRuntime.entryUrl = null;
    renderCard();
    expect(await screen.findByText('运行中 — pid: 54321')).toBeInTheDocument();
    expect(screen.queryByText('主页')).not.toBeInTheDocument();
  });

  it('进程退出错误 → 显示失败条', async () => {
    mockRuntime.runState = 'error';
    mockRuntime.error = '进程退出，退出码 1';
    renderCard();
    expect(await screen.findByText(/运行失败/)).toBeInTheDocument();
  });

  it('终端与详情按钮始终可用', async () => {
    renderCard();
    expect(await screen.findByText('终端')).toBeInTheDocument();
    expect(screen.getByText('详情')).toBeInTheDocument();
  });

  it('右上角 ⋯ 菜单 →「打开目录」调用 revealItemInDir（Finder 中显示）', async () => {
    renderCard();
    // 菜单按钮：卡片右上角绝对定位的 EllipsisVertical 按钮
    const menuButton = document.querySelector('.absolute.top-2.right-2 button');
    expect(menuButton).toBeTruthy();
    fireEvent.click(menuButton as HTMLElement);
    fireEvent.click(await screen.findByText('打开目录'));
    expect(vi.mocked(revealItemInDir)).toHaveBeenCalledWith(project.path);
  });
});
