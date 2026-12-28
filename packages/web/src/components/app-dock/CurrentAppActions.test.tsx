/**
 * CurrentAppActions — 2026-09-10
 *
 * Dock 操作条的按钮显隐。
 *
 * 改之前这里是**无条件**渲染「启动 + 主页」的：不看应用有没有启动脚本。
 * 于是空项目、只当工作目录用的项目（以及只声明了一个端口、却没有启动
 * 命令的项目）打开 dock 就能看到两个按钮，点「启动」必然失败、「主页」
 * 指向一个永远没人服务的端口。
 *
 * 判据收敛到 projectInspector 的 `canStartApp` / `canOpenHomepage`，
 * 和 ProjectCard 用同一份 —— 这里钉的是「两个 surface 不会各说各话」。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

import type { ProjectCapabilities } from '../../services/project/projectInspector';

/** null = 探测失败（模拟 inspectProject reject）。 */
let mockCaps: ProjectCapabilities | null = declaredCaps();

function declaredCaps(): ProjectCapabilities {
  return {
    kind: 'app',
    lifecycle: 'declared',
    http: { port: 5180 },
    declaredPorts: [5180],
    cli: false,
    startCommand: 'bun run dev',
  };
}

vi.mock('../../services/project/projectInspector', async (importOriginal) => ({
  // 只桩探测；两个谓词用真货 —— 按钮显隐就是它们算出来的。
  ...(await importOriginal<typeof import('../../services/project/projectInspector')>()),
  inspectProject: async () => {
    if (!mockCaps) throw new Error('inspectProject failed');
    return mockCaps;
  },
}));

import { CurrentAppActions } from './CurrentAppActions';
import type { Project } from '../../apps/project/types';

const project: Project = {
  id: 'p1',
  name: '示例应用',
  description: '',
  path: '/tmp/clawdao-demo',
  sourceType: 'local',
  tags: [],
  version: '1.0.0',
  createdAt: '2026-09-10T00:00:00Z',
  updatedAt: '2026-09-10T00:00:00Z',
  pinned: false,
  status: 'active',
};

function fakeRuntime(runState: 'stopped' | 'running', entryUrl: string | null = null) {
  return {
    runState,
    pid: runState === 'running' ? 4242 : null,
    entryUrl,
    error: null,
    start: vi.fn(async () => true),
    stop: vi.fn(async () => undefined),
  } as unknown as ReturnType<typeof import('../../services/project/useProjectRuntime').useProjectRuntime>;
}

function renderActions(runState: 'stopped' | 'running' = 'stopped', entryUrl: string | null = null) {
  return render(
    <CurrentAppActions
      project={project}
      runtime={fakeRuntime(runState, entryUrl)}
      onOpenHomepage={vi.fn()}
      onOpenDetails={vi.fn()}
    />,
  );
}

beforeEach(() => {
  mockCaps = {
    kind: 'app',
    lifecycle: 'declared',
    http: { port: 5180 },
    declaredPorts: [5180],
    cli: false,
    startCommand: 'bun run dev',
  };
});

describe('Dock 操作条按钮显隐', () => {
  it('有启动脚本 → 启动 + 主页都在', async () => {
    renderActions();
    expect(await screen.findByTestId('dock-action-start')).toBeTruthy();
    expect(await screen.findByTestId('dock-action-homepage')).toBeTruthy();
  });

  it('空项目：只声明了端口、没有启动脚本 → 启动和主页都不出现', async () => {
    // 用户报告的形状之一。「声明了端口」让它躲过了旧的 cli 判据。
    mockCaps = {
      kind: 'unknown',
      lifecycle: 'none',
      http: { port: 3000 },
      declaredPorts: [3000],
      cli: false,
      startCommand: null,
    };
    renderActions();

    expect(await screen.findByTestId('dock-action-no-start')).toBeTruthy();
    expect(screen.queryByTestId('dock-action-start')).toBeNull();
    expect(screen.queryByTestId('dock-action-homepage')).toBeNull();
  });

  it('只提供终端服务的项目 → 启动和主页都不出现', async () => {
    mockCaps = {
      kind: 'unknown',
      lifecycle: 'none',
      http: null,
      declaredPorts: [],
      cli: true,
      startCommand: null,
    };
    renderActions();

    expect(await screen.findByTestId('dock-action-no-start')).toBeTruthy();
    expect(screen.queryByTestId('dock-action-start')).toBeNull();
    expect(screen.queryByTestId('dock-action-homepage')).toBeNull();
  });

  it('跑起来了 → 停止在，「主页」按 entryUrl 出现', async () => {
    // 没有声明端口、但 Rust 探到了真实端口的情况：entryUrl 说了算。
    mockCaps = { ...declaredCaps(), http: null };
    renderActions('running', 'http://localhost:4173/');

    expect(await screen.findByTestId('dock-action-stop')).toBeTruthy();
    expect(await screen.findByTestId('dock-action-homepage')).toBeTruthy();
  });

  it('探测还没回来（caps 未知）时不误伤 → 启动仍然在', async () => {
    // inspectProject 抛错 / 还没返回时不能把按钮藏掉 —— 探测失败不该把一个
    // 好好的应用变成不能启动。空项目最多闪一下按钮，代价可接受。
    mockCaps = null;
    renderActions();
    expect(await screen.findByTestId('dock-action-start')).toBeTruthy();
  });
});
