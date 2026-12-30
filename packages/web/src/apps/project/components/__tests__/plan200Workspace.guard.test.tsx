/**
 * plan 200 守卫测试 —— 应⽤即项⽬：项⽬⼯作区与删除治理
 *
 * G-200-1 侧栏仍 7 项且无「项⽬」；应⽤页可从卡⽚进⼊项⽬⼯作区页
 * G-200-2 ⼯作区四页签顺序 任务/计划/资产/成员；右侧三卡存在；操作可⽤
 * G-200-3 远端项⽬ status=1/2 ⾮管理员：删除锁定 +「仅平台管理员可删除」+ 可提交申请；403 ⽂案透传
 * G-200-4 新建弹窗含指令/连接器/员⼯，空名称/超⻓不允许提交
 * G-200-5 语义 slug 校验（⼤写/空格/过短/过⻓/重复拒绝）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const mocks = vi.hoisted(() => ({
  accountFetch: vi.fn(),
  invoke: vi.fn(),
  showAppToast: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => mocks.accountFetch(...args),
}));
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer test-token', 'X-Dao-Id': 'dao-1' }),
  accountBridgeService: {
    getSession: async () => ({ daoId: 'dao-1' }),
    handleAuthFailure: async () => undefined,
  },
}));
vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAdminBaseUrl: () => 'https://ddn.test',
}));
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
  isTauriMode: () => true,
}));
vi.mock('@/services/toast', () => ({
  showAppToast: (...args: unknown[]) => mocks.showAppToast(...args),
}));

// ProjectCreateModal 依赖
vi.mock('@/apps/project/services/projectDiscovery', () => ({
  getDefaultProjectsDir: async () => '/tmp/projects',
}));
vi.mock('@/apps/project/services/manifestSniffer', () => ({
  sniffManifests: async () => ({ meta: { description: '', tags: [], author: '', version: '1.0.0' } }),
  buildProjectMeta: () => ({}),
}));
vi.mock('@/apps/project/services/metadataGenerator', () => ({
  generateMetadata: async () => null,
}));
vi.mock('@/apps/project/services/projectMeta', () => ({
  writeProjectMeta: async () => true,
}));

// ProjectCard 依赖
vi.mock('@/apps/project/hooks/useProjectMeta', () => ({
  useProjectMeta: () => ({ state: { status: 'absent' }, refresh: vi.fn() }),
}));
vi.mock('@/services/project/useProjectRuntime', () => ({
  useProjectRuntime: () => ({
    runState: 'stopped',
    pid: null,
    entryUrl: null,
    error: null,
    start: vi.fn(async () => true),
    stop: vi.fn(async () => undefined),
  }),
}));
vi.mock('@/services/project/projectInspector', () => ({
  inspectProject: async () => ({
    kind: 'unknown',
    lifecycle: 'none',
    http: null,
    declaredPorts: [],
    cli: true,
    startCommand: null,
  }),
  canStartApp: () => false,
  canOpenHomepage: () => false,
}));
vi.mock('@/services/project/useProjectCapabilities', () => ({
  useProjectCapabilities: () => null,
}));
vi.mock('@/services/appVersion', () => ({
  getAppVersionOnce: async () => '1.0.41',
}));
vi.mock('@/services/project/revealProjectInFinder', () => ({
  revealProjectInFinder: vi.fn(),
}));
vi.mock('@/services/appDock/dockOpener', () => ({
  openProductTarget: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(),
  revealItemInDir: vi.fn(),
}));

import { ProjectWorkspace } from '../ProjectWorkspace';
import { ProjectDeleteGate } from '../ProjectDeleteGate';
import { ProjectCard } from '../ProjectCard';
import { ProjectCreateModal, DEFAULT_EXECUTION_INSTRUCTION } from '../ProjectCreateModal';
import { validateAppSlug, deriveAppFolderName } from '../../services/projectSlug';
import {
  normalizeWorkspace,
  onlineInfoFromWorkspace,
} from '../../services/projectWorkspaceApi';
import type { Project } from '../../types';

const REMOTE_UUID = 'proj-uuid-1';

const PROJECT: Project = {
  id: 'p-200',
  name: '创意应用',
  description: '测试应用',
  path: '/tmp/clawdao-app',
  sourceType: 'local',
  tags: [],
  version: '1.0.0',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  pinned: false,
  status: 'active',
};

const WORKSPACE = {
  project: {
    uuid: REMOTE_UUID,
    name: '创意应用',
    status: 1,
    sourceType: 'implementation_claim',
    ownerUuid: 'user-1',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T00:00:00Z',
  },
  executionConfig: {
    instruction: '按计划推进',
    connectors: ['github'],
    employees: [{ id: 'e1', name: '小爪' }],
  },
  tasks: [
    { uuid: 'task-1', name: '搭建首页', status: 0, description: '完成首页骨架' },
    { uuid: 'task-2', name: '联调接口', status: 2 },
  ],
  planItems: [
    { uuid: 'plan-1', title: '完成需求梳理', status: 'done', sortOrder: 0 },
    { uuid: 'plan-2', title: '开发联调', status: 'todo', sortOrder: 1 },
  ],
  assets: [{ uuid: 'asset-1', name: '需求文档', type: 'doc', url: 'https://docs.example.com/1' }],
  members: [
    { uuid: 'member-1', userUuid: 'user-1', name: '张三', role: 'admin', metadata: { duty: '产品' } },
  ],
  app: {
    uuid: 'app-1',
    name: '创意应用',
    status: 'active',
    pages: [{ stage: 'prod', slug: 'idea-app', url: 'https://apps.example.com/idea-app' }],
  },
  timeline: [],
};

type Handler = (opts: { url: string; method?: string; body?: unknown }) => unknown;

function okResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    body: JSON.stringify({ status: 0, msg: 'ok', data }),
    json: { status: 0, msg: 'ok', data },
  };
}

function failResponse(status: number, msg: string, code?: string) {
  const payload = { status: 1, msg, data: code ? { code } : null };
  return {
    ok: false,
    status,
    body: JSON.stringify(payload),
    json: payload,
  };
}

function route(handlers: Record<string, Handler | unknown>) {
  mocks.accountFetch.mockImplementation(async (opts: any) => {
    const path = String(opts.url || '').replace('https://ddn.test', '');
    const key = `${String(opts.method || 'GET').toUpperCase()} ${path}`;
    if (!(key in handlers)) throw new Error(`未 mock 的请求: ${key}`);
    const handler = handlers[key];
    return typeof handler === 'function' ? (handler as Handler)(opts) : handler;
  });
}

function workspaceHandlers(ws: unknown, extra: Record<string, Handler | unknown> = {}) {
  return {
    [`GET /api/v1/project/projects/${REMOTE_UUID}/workspace`]: okResponse(ws),
    [`GET /api/v1/project/projects/${REMOTE_UUID}/delete-requests`]: okResponse([]),
    ...extra,
  };
}

let bindingMode: 'remote' | 'none' = 'remote';

beforeEach(() => {
  mocks.accountFetch.mockReset();
  mocks.showAppToast.mockReset();
  bindingMode = 'remote';
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'read_text_file') {
      if (bindingMode === 'none') throw new Error('source.json not found');
      return JSON.stringify({ kind: 'ddn-hub-idea-claim', remoteProjectUuid: REMOTE_UUID });
    }
    return null;
  });
});

afterEach(() => {
  cleanup();
});

function codeOnly(src: string): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, '');
  out = out.replace(/^\s*\/\/.*$/gm, '');
  return out;
}

// ============================================================
// G-200-1
// ============================================================

describe('G-200-1 侧栏仍 7 项且无「项目」；应用页可进入项目工作区页', () => {
  it('侧栏导航 7 项且不含「项目」', () => {
    const appSrc = codeOnly(
      readFileSync(join(__dirname, '../../../../App.tsx'), 'utf-8'),
    );
    const start = appSrc.indexOf('data-testid="app-sidebar"');
    expect(start).toBeGreaterThan(-1);
    const end = appSrc.indexOf('</nav>', start);
    const navBlock = appSrc.slice(start, end);
    const labels = Array.from(
      navBlock.matchAll(/label:\s*(?:'([^']+)'|t\('([^']+)'\))/g),
    ).map((m) => m[1] || m[2]);
    expect(labels).toEqual([
      '老板',
      '员工',
      '任务',
      '空间',
      '能力',
      'app.tabApps',
      'app.tabDiscover',
    ]);
    expect(labels).not.toContain('项目');
    expect(navBlock).not.toContain("'project'");
  });

  it('应用页把卡片「详情」接到项目工作区页（源码接线）', () => {
    const pageSrc = readFileSync(join(__dirname, '../ProjectsPage.tsx'), 'utf-8');
    expect(pageSrc).toContain('<ProjectWorkspace');
    expect(pageSrc).toContain('onOpenWorkspace={handleOpenWorkspace}');
    expect(pageSrc).toContain('setWorkspaceTarget(project)');
  });

  it('点击卡片「详情」进入项目工作区页，并可返回列表', async () => {
    route(workspaceHandlers(WORKSPACE));
    const store = configureStore({ reducer: {} });

    const Harness: React.FC = () => {
      const [target, setTarget] = React.useState<Project | null>(null);
      if (target) {
        return <ProjectWorkspace project={target} onBack={() => setTarget(null)} />;
      }
      return (
        <ProjectCard project={PROJECT} onOpen={() => undefined} onOpenWorkspace={setTarget} />
      );
    };

    render(
      <Provider store={store}>
        <Harness />
      </Provider>,
    );

    fireEvent.click(screen.getByTestId('project-open-workspace'));
    expect(await screen.findByTestId('project-workspace')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-title').textContent).toBe('创意应用');

    fireEvent.click(screen.getByTestId('workspace-back'));
    expect(screen.queryByTestId('project-workspace')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-open-workspace')).toBeInTheDocument();
  });
});

// ============================================================
// G-200-2
// ============================================================

describe('G-200-2 工作区四页签顺序与右侧三卡；计划/资产/成员/执行配置操作', () => {
  it('四页签顺序 任务/计划/资产/成员，右侧三卡存在，执行配置可保存', async () => {
    let savedBody: any = null;
    route(
      workspaceHandlers(WORKSPACE, {
        [`PUT /api/v1/project/projects/${REMOTE_UUID}/execution-config`]: (opts: any) => {
          savedBody = opts.body;
          return okResponse({
            instruction: opts.body.instruction,
            connectors: opts.body.connectors,
            employees: opts.body.employees,
          });
        },
      }),
    );

    render(<ProjectWorkspace project={PROJECT} onBack={() => undefined} />);

    const tabs = await screen.findByTestId('workspace-tabs');
    const tabButtons = Array.from(tabs.querySelectorAll('button'));
    expect(tabButtons.map((b) => b.getAttribute('data-testid'))).toEqual([
      'workspace-tab-tasks',
      'workspace-tab-plans',
      'workspace-tab-assets',
      'workspace-tab-members',
    ]);
    expect(tabButtons.map((b) => b.textContent)).toEqual(['任务', '计划', '资产', '成员']);
    expect(screen.getByTestId('workspace-tab-tasks').getAttribute('data-active')).toBe('true');

    // 右侧三卡
    expect(screen.getByTestId('workspace-card-app')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-card-exec')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-card-info')).toBeInTheDocument();

    // 头部 + 来源 + 在线状态
    expect(screen.getByTestId('workspace-status').textContent).toBe('进行中');
    expect(screen.getByTestId('workspace-source-line').textContent).toContain('创意认领');
    expect(screen.getByTestId('workspace-source').textContent).toBe('创意认领');
    expect(screen.getByTestId('workspace-app-status').textContent).toBe('已上线');
    expect(screen.getByTestId('workspace-app-url').textContent).toContain(
      'https://apps.example.com/idea-app',
    );

    // 统计
    expect(screen.getByTestId('workspace-stat-tasks').textContent).toContain('1/2');
    expect(screen.getByTestId('workspace-stat-plans').textContent).toContain('1/2');
    expect(screen.getByTestId('workspace-stat-assets').textContent).toContain('1');
    expect(screen.getByTestId('workspace-stat-members').textContent).toContain('1');
    expect(screen.getByTestId('workspace-completion').textContent).toContain('50%');

    // 任务行按钮
    expect(screen.getAllByTestId('workspace-task-row')).toHaveLength(2);
    expect(screen.getAllByText('交给 ClawDao 执行')).toHaveLength(2);
    expect(screen.getAllByText('验收通过')).toHaveLength(2);
    expect(screen.getAllByText('详情')).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId('workspace-task-delegate')[0]);
    expect(screen.getByTestId('workspace-task-notice').textContent).toContain('搭建首页');
    fireEvent.click(screen.getAllByTestId('workspace-task-detail')[0]);
    expect(screen.getByTestId('workspace-task-detail-body').textContent).toContain('完成首页骨架');

    // 计划页签：列表 + 新增
    route(
      workspaceHandlers(WORKSPACE, {
        [`POST /api/v1/project/projects/${REMOTE_UUID}/plans`]: (opts: any) =>
          okResponse({
            uuid: 'plan-3',
            title: opts.body.title,
            status: 'todo',
            sortOrder: 2,
          }),
        [`PUT /api/v1/project/projects/${REMOTE_UUID}/execution-config`]: (opts: any) => {
          savedBody = opts.body;
          return okResponse({
            instruction: opts.body.instruction,
            connectors: opts.body.connectors,
            employees: opts.body.employees,
          });
        },
      }),
    );
    fireEvent.click(screen.getByTestId('workspace-tab-plans'));
    expect(screen.getAllByTestId('workspace-plan-row')).toHaveLength(2);
    fireEvent.change(screen.getByTestId('workspace-plan-input'), {
      target: { value: '新增事项' },
    });
    fireEvent.click(screen.getByTestId('workspace-plan-add'));
    await waitFor(() =>
      expect(screen.getAllByTestId('workspace-plan-row')).toHaveLength(3),
    );

    // 资产页签
    fireEvent.click(screen.getByTestId('workspace-tab-assets'));
    expect(screen.getAllByTestId('workspace-asset-row')).toHaveLength(1);
    expect(screen.getByTestId('workspace-asset-row').textContent).toContain('需求文档');

    // 成员页签
    fireEvent.click(screen.getByTestId('workspace-tab-members'));
    expect(screen.getAllByTestId('workspace-member-row')).toHaveLength(1);
    expect(screen.getByTestId('workspace-member-row').textContent).toContain('张三');
    expect(
      (screen.getByTestId('workspace-member-duty-member-1') as HTMLInputElement).value,
    ).toBe('产品');

    // 执行配置编辑：保存走 PUT，键名是 employees（不是 experts）
    fireEvent.click(screen.getByTestId('workspace-exec-edit'));
    fireEvent.change(screen.getByTestId('workspace-exec-instruction'), {
      target: { value: '新的指令' },
    });
    fireEvent.click(screen.getByTestId('workspace-exec-save'));
    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody.instruction).toBe('新的指令');
    expect(savedBody.connectors).toEqual(['github']);
    expect(savedBody.employees).toEqual([{ id: 'e1', name: '小爪' }]);
    expect(JSON.stringify(savedBody)).not.toContain('experts');
    await waitFor(() =>
      expect(screen.getByTestId('workspace-exec-instruction-text').textContent).toBe('新的指令'),
    );
  });

  it('无绑定 / 字段缺失的响应安全降级（不崩）', () => {
    const empty = normalizeWorkspace({ executionConfig: { connectors: 'bad' } });
    expect(empty.planItems).toEqual([]);
    expect(empty.assets).toEqual([]);
    expect(empty.members).toEqual([]);
    expect(empty.app).toBeNull();
    expect(empty.executionConfig).toEqual({ instruction: '', connectors: [], employees: [] });

    const online = onlineInfoFromWorkspace({
      app: { status: 'active', pages: [{ slug: 'lead-audit', url: 'https://apps.test/lead-audit' }] },
    });
    expect(online).toEqual({
      online: true,
      url: 'https://apps.test/lead-audit',
      slug: 'lead-audit',
    });
    expect(onlineInfoFromWorkspace({ app: null })).toEqual({ online: false });
  });
});

// ============================================================
// G-200-3
// ============================================================

describe('G-200-3 远端项目 status=1/2 删除锁定 + 申请删除 + 403 透传', () => {
  it('工作区：status=1 删除按钮禁用，显示「仅平台管理员可删除」，可提交申请', async () => {
    let requestBody: any = null;
    route(
      workspaceHandlers(WORKSPACE, {
        [`POST /api/v1/project/projects/${REMOTE_UUID}/delete-requests`]: (opts: any) => {
          requestBody = opts.body;
          return okResponse({ uuid: 'dr-1', status: 'pending' });
        },
      }),
    );

    render(<ProjectWorkspace project={PROJECT} onBack={() => undefined} />);

    expect(await screen.findByTestId('workspace-delete-lock-hint')).toBeTruthy();
    expect(screen.getByTestId('workspace-delete-lock-hint').textContent).toBe(
      '仅平台管理员可删除',
    );
    const deleteBtn = screen.getByTestId('workspace-delete-btn') as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId('workspace-request-delete'));
    fireEvent.change(screen.getByTestId('workspace-delete-request-reason'), {
      target: { value: '项目不再需要了' },
    });
    fireEvent.click(screen.getByTestId('workspace-delete-request-submit'));

    await waitFor(() => expect(requestBody).not.toBeNull());
    expect(requestBody.reason).toBe('项目不再需要了');
    expect(
      await screen.findByTestId('workspace-delete-request-pending'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('workspace-delete-request-pending').textContent).toContain(
      '已提交删除申请',
    );
  });

  it('工作区：status=2（已完成）同样锁定', async () => {
    const doneWs = { ...WORKSPACE, project: { ...WORKSPACE.project, status: 2 } };
    route(workspaceHandlers(doneWs));
    render(<ProjectWorkspace project={PROJECT} onBack={() => undefined} />);
    expect(await screen.findByTestId('workspace-delete-lock-hint')).toBeTruthy();
    expect((screen.getByTestId('workspace-delete-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('workspace-status').textContent).toBe('已完成');
  });

  it('删除门：status=1 渲染锁定弹窗并可申请删除', async () => {
    let requestBody: any = null;
    route(
      workspaceHandlers(WORKSPACE, {
        [`POST /api/v1/project/projects/${REMOTE_UUID}/delete-requests`]: (opts: any) => {
          requestBody = opts.body;
          return okResponse({ uuid: 'dr-1', status: 'pending' });
        },
      }),
    );
    const onProceedLocal = vi.fn();
    render(
      <ProjectDeleteGate
        project={PROJECT}
        onCancel={() => undefined}
        onProceedLocal={onProceedLocal}
      />,
    );

    const locked = await screen.findByTestId('delete-project-locked');
    expect(locked.textContent).toContain('仅平台管理员可删除');
    fireEvent.click(screen.getByTestId('delete-request-submit'));
    await waitFor(() => expect(requestBody).not.toBeNull());
    expect(screen.getByTestId('delete-request-success').textContent).toContain('已提交删除申请');
    expect(onProceedLocal).not.toHaveBeenCalled();
  });

  it('删除门：status=0 调平台删除返回 403 时透传服务端文案并锁定', async () => {
    const draftWs = { ...WORKSPACE, project: { ...WORKSPACE.project, status: 0 } };
    route(
      workspaceHandlers(draftWs, {
        [`DELETE /api/v1/project/projects/${REMOTE_UUID}`]: () =>
          failResponse(
            403,
            '项目已启动或已完成，仅平台管理员可删除；如需删除请提交申请',
            'PROJECT_DELETE_ADMIN_ONLY',
          ),
      }),
    );
    const onProceedLocal = vi.fn();
    render(
      <ProjectDeleteGate
        project={PROJECT}
        onCancel={() => undefined}
        onProceedLocal={onProceedLocal}
      />,
    );

    fireEvent.click(await screen.findByTestId('delete-project-remove'));
    const locked = await screen.findByTestId('delete-project-locked');
    expect(locked.textContent).toContain('仅平台管理员可删除');
    expect(screen.getByTestId('delete-request-error').textContent).toContain(
      '项目已启动或已完成，仅平台管理员可删除',
    );
    expect(onProceedLocal).not.toHaveBeenCalled();
  });

  it('本地应用（无远端绑定）：仍走现有删除弹窗', async () => {
    bindingMode = 'none';
    route({});
    const onProceedLocal = vi.fn();
    render(
      <ProjectDeleteGate
        project={PROJECT}
        onCancel={() => undefined}
        onProceedLocal={onProceedLocal}
      />,
    );
    expect(await screen.findByTestId('delete-project-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('delete-project-remove'));
    expect(onProceedLocal).toHaveBeenCalledWith('remove');
    expect(mocks.accountFetch).not.toHaveBeenCalled();
  });
});

// ============================================================
// G-200-4
// ============================================================

describe('G-200-4 新建项目弹窗含指令/连接器/员工，空名称不允许提交', () => {
  const employeeOptions = [
    { id: 'e1', name: '小爪' },
    { id: 'e2', name: '小美' },
  ];
  const connectorOptions = ['github', 'feishu'];

  function renderModal(onCreate = vi.fn()) {
    render(
      <ProjectCreateModal
        open
        onClose={() => undefined}
        onCreate={onCreate}
        employeeOptions={employeeOptions}
        connectorOptions={connectorOptions}
      />,
    );
    return onCreate;
  }

  it('渲染指令默认模板 / 连接器 / 员工选项', async () => {
    renderModal();
    expect(await screen.findByTestId('project-create-exec')).toBeInTheDocument();
    const instruction = screen.getByTestId('project-create-instruction') as HTMLTextAreaElement;
    expect(instruction.value).toBe(DEFAULT_EXECUTION_INSTRUCTION);
    expect(screen.getByTestId('project-create-connector-github')).toBeInTheDocument();
    expect(screen.getByTestId('project-create-connector-feishu')).toBeInTheDocument();
    expect(screen.getByTestId('project-create-employee-e1')).toBeInTheDocument();
    expect(screen.getByTestId('project-create-employee-e2')).toBeInTheDocument();
  });

  it('空名称 / 超长名称 / 非法 slug 均不允许提交', async () => {
    const onCreate = renderModal();
    await screen.findByTestId('project-create-exec');

    // 空名称
    fireEvent.click(screen.getByText('project.create.submit'));
    expect(onCreate).not.toHaveBeenCalled();

    // 超过 15 字
    fireEvent.change(screen.getByPlaceholderText('project.create.namePlaceholder'), {
      target: { value: '一二三四五六七八九十一二三四五六' },
    });
    fireEvent.click(screen.getByText('project.create.submit'));
    expect(onCreate).not.toHaveBeenCalled();

    // 非法 slug（大写 / 空格）
    fireEvent.change(screen.getByPlaceholderText('project.create.namePlaceholder'), {
      target: { value: '我的应用' },
    });
    fireEvent.change(screen.getByTestId('project-create-slug'), {
      target: { value: 'Lead Audit' },
    });
    fireEvent.click(screen.getByText('project.create.submit'));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('合法提交带上执行配置（键名 employees 不是 experts）', async () => {
    const onCreate = renderModal();
    await screen.findByTestId('project-create-exec');
    fireEvent.change(screen.getByPlaceholderText('project.create.namePlaceholder'), {
      target: { value: 'video factory' },
    });
    fireEvent.change(screen.getByTestId('project-create-instruction'), {
      target: { value: '按里程碑推进视频应用' },
    });
    fireEvent.click(screen.getByTestId('project-create-connector-github'));
    fireEvent.click(screen.getByTestId('project-create-employee-e1'));
    fireEvent.click(screen.getByText('project.create.submit'));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    const input = onCreate.mock.calls[0][0];
    expect(input.name).toBe('video factory');
    expect(input.path).toBe('/tmp/projects/video-factory');
    expect(input.instruction).toBe('按里程碑推进视频应用');
    expect(input.connectors).toEqual(['github']);
    expect(input.employees).toEqual([{ id: 'e1', name: '小爪' }]);
    expect(JSON.stringify(input)).not.toContain('experts');
  });

  it('显式合法 slug 作为目录名', async () => {
    const onCreate = renderModal();
    await screen.findByTestId('project-create-exec');
    fireEvent.change(screen.getByPlaceholderText('project.create.namePlaceholder'), {
      target: { value: 'Lead Audit' },
    });
    fireEvent.change(screen.getByTestId('project-create-slug'), {
      target: { value: 'lead-audit' },
    });
    fireEvent.click(screen.getByText('project.create.submit'));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    const input = onCreate.mock.calls[0][0];
    expect(input.slug).toBe('lead-audit');
    expect(input.path).toBe('/tmp/projects/lead-audit');
  });

  it('执行配置键名不含 experts；文案为「应用（项目）」口径', () => {
    const files = [
      '../../services/projectWorkspaceApi.ts',
      '../ProjectWorkspace.tsx',
      '../ProjectWorkspaceSide.tsx',
      '../ProjectCreateModal.tsx',
    ];
    for (const rel of files) {
      const code = codeOnly(readFileSync(join(__dirname, rel), 'utf-8'));
      expect(code).not.toContain('experts');
    }
    const modalSrc = readFileSync(join(__dirname, '../ProjectCreateModal.tsx'), 'utf-8');
    expect(modalSrc).toContain('应用（项目）');
  });
});

// ============================================================
// G-200-5
// ============================================================

describe('G-200-5 语义 slug 校验与卡片在线状态', () => {
  it('合法的语义 slug', () => {
    expect(validateAppSlug('lead-audit').ok).toBe(true);
    expect(validateAppSlug('ab').ok).toBe(true);
    expect(validateAppSlug('a1-b2-c3').ok).toBe(true);
    expect(validateAppSlug('a'.repeat(29)).ok).toBe(true);
  });

  it('非法 slug 被拒绝（大写 / 空格 / 过短 / 过长 / 重复 / 非法字符）', () => {
    expect(validateAppSlug('Lead-Audit').ok).toBe(false);
    expect(validateAppSlug('lead audit').ok).toBe(false);
    expect(validateAppSlug('a').ok).toBe(false);
    expect(validateAppSlug('').ok).toBe(false);
    expect(validateAppSlug('a'.repeat(30)).ok).toBe(false);
    expect(validateAppSlug('-lead').ok).toBe(false);
    expect(validateAppSlug('lead_audit').ok).toBe(false);
    expect(validateAppSlug('中文应用').ok).toBe(false);
    expect(validateAppSlug('lead-audit', ['lead-audit']).ok).toBe(false);
  });

  it('目录名推导：英文转 slug，中文保持既有命名', () => {
    expect(deriveAppFolderName('My App')).toBe('my-app');
    expect(deriveAppFolderName('测试应用')).toBe('测试应用');
    expect(deriveAppFolderName('Lead Audit', 'lead-audit')).toBe('lead-audit');
  });

  it('应用卡片显示在线徽章 / 在线地址 /「同步状态」', () => {
    const onSyncStatus = vi.fn();
    const store = configureStore({ reducer: {} });
    render(
      <Provider store={store}>
        <ProjectCard
          project={PROJECT}
          onOpen={() => undefined}
          onlineInfo={{ online: true, url: 'https://apps.example.com/idea-app' }}
          onSyncStatus={onSyncStatus}
        />
      </Provider>,
    );
    expect(screen.getByTestId('project-online-badge').textContent).toBe('已上线');
    expect(screen.getByTestId('project-online-badge').getAttribute('data-online')).toBe('true');
    expect(screen.getByTestId('project-online-url').textContent).toBe(
      'https://apps.example.com/idea-app',
    );
    fireEvent.click(screen.getByTestId('project-sync-status'));
    expect(onSyncStatus).toHaveBeenCalledWith(PROJECT);
  });

  it('未绑定平台的项目不显示在线徽章', () => {
    const store = configureStore({ reducer: {} });
    render(
      <Provider store={store}>
        <ProjectCard project={PROJECT} onOpen={() => undefined} />
      </Provider>,
    );
    expect(screen.queryByTestId('project-online-badge')).not.toBeInTheDocument();
  });
});
