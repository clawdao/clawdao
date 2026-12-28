/**
 * orgCanvasLoadOrgId.test.tsx — 「保存用的 org id」必须等于「加载用的 org id」
 *
 * v1.0.33 / plan 052 §0.2.4（2026-10-12 用户实测，本轮真根因）
 *
 * ⚠️ 用户症状：连了线 → 点保存 → 提示「✅ 已保存 5 个节点 / 2 条关系到本地数据库」
 *   → 关掉弹窗重开 → **线全没了**。实测 DB（`clawdao.db`）里 2 条边**确实在**，
 *   所以不是"没写进去"，是**重开时没读出来**。
 *
 * ⚠️ 根因：两处用了**不同来源**的 org id ——
 *   · 保存：`org.slice.currentOrg.id`（DB 真实组织，实测 `163b5759-…`）
 *   · 加载：`orgEditor.currentOrgId`（localStorage 本地组织结构）
 *   而后者在"直接从 CEO 右栏/舞台打开弹窗"时**恒为 null**
 *   ⇒ `useOrgCanvasLoad` 第一行 `if (!orgId) return` 直接短路，
 *   `org_canvas_node_list` **一次都没调用**（渲染级实测：0 次）。
 *
 * ⇒ 守卫必须验证**两个 id 相等**，而不是各自存在。
 *   既有 `orgCanvasSaveIntegrity ⑦⑧` 只断言了"接上了 hook / 有闸门"，
 *   没覆盖 id 来源一致性 —— 这正是它漏掉真根因的地方。
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { ReactFlowProvider } from '@xyflow/react';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock('../OrgChatPanel', () => ({ OrgChatPanel: () => null }));
vi.mock('../OrgMonitorPanel', () => ({ OrgMonitorPanel: () => null }));
vi.mock('../OrgManagerPanel', () => ({ OrgManagerPanel: () => null }));
vi.mock('../NodeDetailPanel', () => ({ NodeDetailPanel: () => null }));
vi.mock('../NodeContextMenu', () => ({ NodeContextMenu: () => null }));
vi.mock('../EmployeePickerModal', () => ({ EmployeePickerModal: () => null }));
vi.mock('../../task-center/OrgTaskPanel', () => ({ OrgTaskPanel: () => null }));

import { OrgEditorCanvas } from '../OrgEditorCanvas';

/** 实测 DB 里那条组织：`organizations.id` */
const REAL_DB_ORG_ID = '163b5759-fbcb-4a09-a002-e2cf5c8c64fe';

/**
 * 造一个最小可渲染的 store：`org.currentOrg` 有值、`orgEditor.currentOrgId` 为 null。
 *
 * ⚠️ 必须用 `configureStore`（自带 thunk 中间件）：第一版用裸 `createStore`,
 *   结果 `dispatch(loadCanvasData(...))` 直接被 redux 拒了
 *   （"Actions must be plain objects … actual type was: 'function'"）——
 *   于是「node_list 一次没调用」看起来像复现了 bug，其实是**测试台自己坏的**。
 *   教训：反向判据（"某调用没发生"）只有在**正向路径确实能跑通**时才有意义。
 */
function makeStore() {
  const initial = {
    org: { currentOrg: { id: REAL_DB_ORG_ID, name: '直播组织' }, organizations: [] },
    orgEditor: {
      currentOrgId: null, // ⭐ 直接从舞台打开弹窗时就是这个状态 —— 本 bug 的触发条件
      savedOrgs: [],
      nodes: [],
      edges: [],
      selectedNodeId: null,
    },
    employee: { items: [{ id: 'e1', name: 'Alex', role: 'director' }], activeEmployeeId: null },
    teamRuntime: { activities: [], nodeStatuses: {}, delegationChains: [] },
  } as any;
  return configureStore({
    reducer: (state: any = initial) => state,
    preloadedState: initial,
  });
}

function renderCanvas(store = makeStore()) {
  const utils = render(
    <Provider store={store}>
      <ReactFlowProvider>
        <OrgEditorCanvas />
      </ReactFlowProvider>
    </Provider>,
  );
  return { store, ...utils };
}

/** 从 invoke 调用记录里取某命令的 orgId 参数（两种入参形状：{orgId} / {input:{orgId}}） */
function orgIdOf(call: any[] | undefined): unknown {
  const args = call?.[1] as any;
  return args?.orgId ?? args?.input?.orgId;
}

describe('画布 org id · 保存与加载必须同源（plan 052 §0.2.4）', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('① ⭐⭐⭐ 重开画布必须按 currentOrg.id 读库（orgEditor.currentOrgId 为 null 时也要读）', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'org_canvas_node_list') {
        return [
          { id: 'emp-node-1', employeeId: 'e1', positionX: 0, positionY: 0, dataJson: { name: 'Alex' } },
          { id: 'emp-node-2', employeeId: 'e2', positionX: 100, positionY: 0, dataJson: { name: 'Bob' } },
        ];
      }
      if (cmd === 'org_canvas_edge_list') {
        return [
          { id: 'hierarchy-1', sourceId: 'emp-node-1', targetId: 'emp-node-2', edgeType: 'hierarchy', label: null },
        ];
      }
      return null;
    });

    renderCanvas();

    await waitFor(() => {
      expect(
        invoke.mock.calls.filter((c) => c[0] === 'org_canvas_node_list').length,
        'org_canvas_node_list 一次都没调用 ⇒ 加载被 `if (!orgId) return` 短路了' +
          '（旧代码用 orgEditor.currentOrgId=null 当 orgId，就是这个症状）',
      ).toBeGreaterThan(0);
    });

    const listCall = invoke.mock.calls.find((c) => c[0] === 'org_canvas_node_list');
    // ⭐ 反向判据：不能是 undefined / null / '' —— 那正是短路时的取值
    expect(orgIdOf(listCall), '加载用的 orgId 不是 DB 里的真实组织').toBe(REAL_DB_ORG_ID);
    const edgeCall = invoke.mock.calls.find((c) => c[0] === 'org_canvas_edge_list');
    expect(orgIdOf(edgeCall), '节点与边必须查同一个 org').toBe(REAL_DB_ORG_ID);
  });

  it('② ⭐⭐⭐ 点「保存」用的 orgId 必须与加载用的**同一个**（往返闭环）', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'org_canvas_node_list' || cmd === 'org_canvas_edge_list') return [];
      if (cmd === 'org_canvas_save_all') {
        return { nodeCount: 1, edgeCount: 1 }; // 服务端计数
      }
      return null;
    });

    renderCanvas();

    // 等加载跑完（空画布 → bootstrap 铺员工名册）
    await waitFor(() => {
      expect(
        invoke.mock.calls.filter((c) => c[0] === 'org_canvas_node_list').length,
      ).toBeGreaterThan(0);
    });

    // 画布上有 1 名真实员工（store 里只有 e1）⇒ 保存按钮可点
    const saveBtn = await screen.findByRole('button', { name: /保存/ });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(
        invoke.mock.calls.filter((c) => c[0] === 'org_canvas_save_all').length,
        '点「保存」没有走落盘的 org_canvas_save_all',
      ).toBeGreaterThan(0);
    });

    const saveCall = invoke.mock.calls.find((c) => c[0] === 'org_canvas_save_all');
    const loadCall = invoke.mock.calls.find((c) => c[0] === 'org_canvas_node_list');
    expect(
      orgIdOf(saveCall),
      `保存用的 orgId=${JSON.stringify(orgIdOf(saveCall))} 与加载用的 ` +
        `orgId=${JSON.stringify(orgIdOf(loadCall))} 不一致 —— 这正是` +
        '「显示保存成功、重开就没了」的成因',
    ).toBe(orgIdOf(loadCall));
    expect(orgIdOf(saveCall)).toBe(REAL_DB_ORG_ID);
  });

  it('③ ⭐⭐ 源码级：画布不得再把 orgEditor.currentOrgId 当读库/写库的 key', () => {
    const SRC = readFileSync(resolve(__dirname, '../OrgEditorCanvas.tsx'), 'utf-8');
    const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    // 统一来源：canvasOrgId = currentOrg?.id ?? editorOrgId
    expect(code, '没定义统一的 canvasOrgId').toMatch(
      /const canvasOrgId = currentOrg\?\.id \?\? editorOrgId/,
    );
    // 加载 / 保存 / 位置同步都必须用它
    expect(code).toMatch(/useOrgCanvasLoad\(\{\s*orgId: canvasOrgId/);
    expect(code).toMatch(/useOrgCanvasSave\(\{[\s\S]{0,200}?orgId: canvasOrgId/);
    expect(code, '位置同步仍用旧来源 ⇒ 拖拽位置静默不落盘').not.toMatch(
      /if \(!currentOrgId\) return/,
    );
  });

  it('④ ⭐⭐ 保存成功后的内存快照回写不得伪造本地组织（org-<ts> 幽灵）', () => {
    const strip = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    const HOOK = strip(readFileSync(resolve(__dirname, '../../hooks/useOrgCanvasSave.ts'), 'utf-8'));
    // 只在 localOrgId === orgId 时回写；无条件 dispatch(saveCurrentOrg({})) 会在
    // currentOrgId 为 null 时新建 `org-<Date.now()>` 并写 localStorage（实测攒出「组织 2..7」）
    expect(HOOK).toMatch(/if \(localOrgId && localOrgId === orgId\)/);
    const bareHook = HOOK.replace(/if \(localOrgId && localOrgId === orgId\)[\s\S]*?\n\s*\}/, '');
    expect(bareHook, '保存 hook 里存在无条件的 saveCurrentOrg 回写').not.toMatch(
      /dispatch\(saveCurrentOrg/,
    );

    // ⭐ 同一条纪律必须覆盖**画布里的模板应用**（handleApplyTemplate）——
    //   它同样会 `dispatch(saveCurrentOrg({ name }))`，从 CEO 右栏/舞台打开弹窗时
    //   （orgEditor.currentOrgId 为 null）会凭空造一个 `org-<ts>` 幽灵组织。
    const CANVAS = strip(
      readFileSync(resolve(__dirname, '../OrgEditorCanvas.tsx'), 'utf-8'),
    );
    if (/dispatch\(saveCurrentOrg/.test(CANVAS)) {
      expect(CANVAS, '画布里的 saveCurrentOrg 回写没有被 editorOrgId === canvasOrgId 守卫').toMatch(
        /if \(editorOrgId && editorOrgId === canvasOrgId\)[\s\S]*?dispatch\(saveCurrentOrg/,
      );
    }
  });
});
