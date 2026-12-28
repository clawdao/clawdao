/**
 * orgCanvasSaveIntegrity.test.ts — 画布保存的**数据完整性**守卫
 *
 * v1.0.33（用户 2026-10-12 实测：「显示保存成功，但协作关系仍然没有保存成功」）
 *
 * ⚠️ 这次为什么「提示成功却没保存」——三个叠加缺陷，全都是**静默**的：
 *   ① **主键对不上**：`org_canvas_node_create` 在服务端 `Uuid::new_v4()`
 *      丢弃客户端 id，而边的 source/target 引用的是客户端 id
 *      ⇒ 实测 DB 里 nodes.id 是裸 UUID、edges.source_id 是 `emp-node-*`，全对不上。
 *   ② **纯追加**：逐条 create 语义下，用户删掉的关系删不掉；
 *      每保存一次多插一轮（实测 25 行节点 / 20 行边 = 5 轮累积）。
 *   ③ **提示用本地推算**：显示「已保存 N 条」而库里实际条数不同。
 *
 * 「点了有提示、但数据不对」比「报错」更难发现 —— 这条测试守的就是它。
 *
 * ⭐ plan 076 W6：Rust 的 `commands/org_canvas.rs` 已**退役**
 *   （sidecar 注册表 100% 覆盖 ⇒ 整族摘掉）⇒ 守卫的权威实现搬到 **sidecar**。
 *   ⚠️ 之前这里读 Rust 文件 ⇒ Rust 一退役，这条守卫就 ENOENT ⇒ 守卫跟着实现搬家。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const THUNK = readFileSync(
  resolve(__dirname, '../../../../store/slices/orgEditor.thunks.ts'),
  'utf-8',
);
const IMPL_CMD = readFileSync(
  resolve(
    __dirname,
    '../../../../../../../packages/clawdao/src/server/commands/org-canvas.ts',
  ),
  'utf-8',
);
const REGISTRY = readFileSync(
  resolve(
    __dirname,
    '../../../../../../../packages/clawdao/src/server/commands/registry.ts',
  ),
  'utf-8',
);
const CANVAS = readFileSync(
  resolve(__dirname, '../OrgEditorCanvas.tsx'),
  'utf-8',
);
const LOAD_HOOK = readFileSync(
  resolve(__dirname, '../../hooks/useOrgCanvasLoad.ts'),
  'utf-8',
);
const HOOK = readFileSync(
  resolve(__dirname, '../../hooks/useOrgCanvasSave.ts'),
  'utf-8',
);
/** 引导逻辑（含竞态闸门）已抽到 hooks/useOrgCanvasBootstrap.ts */
const BOOT_HOOK = readFileSync(
  resolve(__dirname, '../../hooks/useOrgCanvasBootstrap.ts'),
  'utf-8',
);
/** 剥注释：守卫的注释里常引用旧命令名，直接判会被自己的说明文字绊倒。 */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const THUNK_CODE = codeOnly(THUNK);
const IMPL_CODE = codeOnly(IMPL_CMD);

const CANVAS_CODE = codeOnly(CANVAS);

const LIB = readFileSync(
  resolve(__dirname, '../../../../../../../apps/desktop/src-tauri/src/lib.rs'),
  'utf-8',
);

describe('画布保存 · 数据完整性（plan 052 §0.2.4）', () => {
  it('① ⭐⭐⭐ 保存必须走「整组织覆盖」，不能是逐条追加', () => {
    // 逐条 create ⇒ 删掉的关系删不掉，且每保存一次多插一轮
    expect(THUNK_CODE).toMatch(/org_canvas_save_all/);
    expect(THUNK_CODE, '不该再逐条 create 节点').not.toMatch(
      /org_canvas_node_create/,
    );
    expect(THUNK_CODE, '不该再逐条 create 边').not.toMatch(
      /org_canvas_edge_create/,
    );
  });

  it('② ⭐⭐⭐ 覆盖保存必须先按 org 清空（否则旧数据累积）', () => {
    expect(IMPL_CMD).toMatch(/DELETE FROM org_canvas_edges WHERE org_id = \?/);
    expect(IMPL_CMD).toMatch(/DELETE FROM org_canvas_nodes WHERE org_id = \?/);
    // ⭐ 顺序承重：必须**先删边再删节点**，反了会先孤立节点
    const eIdx = IMPL_CMD.indexOf('DELETE FROM org_canvas_edges WHERE org_id = ?');
    const nIdx = IMPL_CMD.indexOf('DELETE FROM org_canvas_nodes WHERE org_id = ?');
    expect(eIdx, '没找到清边').toBeGreaterThan(-1);
    expect(nIdx, '没找到清节点').toBeGreaterThan(-1);
    expect(eIdx, '必须先删边再删节点（反了会先孤立节点）').toBeLessThan(nIdx);
  });

  it('③ ⭐⭐⭐ 节点与边的 id 必须原样透传到服务端', () => {
    // 边的 source/target 引用节点 id，服务端自造主键 ⇒ 边全部悬空
    expect(THUNK, '节点 id 没透传').toMatch(/id:\s*n\.id/);
    expect(THUNK, '边 id 没透传').toMatch(/id:\s*e\.id/);
    expect(IMPL_CODE, '节点 id 必须原样透传').toMatch(/id: resolveId\(node\.id\)/);
    expect(IMPL_CODE, 'id 为空时才回落随机').toMatch(
      /function resolveId\(id: unknown\)[\s\S]{0,200}?randomUUID\(\)/,
    );
  });

  it('④ ⭐⭐ 不能再无条件随机主键', () => {
    // 有客户端 id 就用它，没有才退回随机
    const i = IMPL_CODE.indexOf('export function orgCanvasSaveAll');
    const block = IMPL_CODE.slice(i, i + 2000);
    expect(block, '客户端 id 有值就必须用它').toMatch(/id: resolveId\(node\.id\)/);
    expect(block, '边也要原样透传 id').toMatch(/id: resolveId\(edge\.id\)/);
  });

  it('⑤ ⭐⭐⭐ 成功提示必须用服务端返回的真实计数', () => {
    // 用本地推算 ⇒ 「库里只有 2 条、本地有 4 条」也照样报成功
    expect(HOOK).toMatch(/action\.payload\?\.edgeCount/);
    expect(HOOK).toMatch(/action\.payload\?\.nodeCount/);
  });

  it('⑥ ⭐⭐ 命令必须在 sidecar 注册表里（漏注册 = 运行时报 unknown command）', () => {
    expect(REGISTRY, 'sidecar 注册表里必须有 org_canvas_save_all').toMatch(
      /org_canvas_save_all:/,
    );
    expect(IMPL_CMD).toMatch(/export function orgCanvasSaveAll/);
    // ⭐ Rust 侧已退役 ⇒ lib.rs 里**不该**再有这条命令
    expect(LIB, 'Rust 已退役，不该再注册 org_canvas::org_canvas_save_all').not.toMatch(
      /org_canvas::org_canvas_save_all/,
    );
  });

  it('⑦ ⭐⭐⭐ ⭐ 加载结果必须灌进画布的**本地 state**，不是只进 Redux', () => {
    // ⚠️ 2026-10-12 用户实测的**真正根因**：
    //   画布节点来自 `useNodesState` 的本地 state，
    //   而 loadCanvasData 只 dispatch 进 Redux ⇒ 两者从未连通，
    //   数据库里的关系永远进不了画布（保存成功、重开就没）。
    // ⚠️ 加载逻辑已抽到 hooks/useOrgCanvasLoad.ts（不抽会推破 800 行软阈值）
    expect(CANVAS_CODE, '画布没用加载 hook').toMatch(/useOrgCanvasLoad\(/);
    const HOOK_CODE = codeOnly(LOAD_HOOK);
    expect(HOOK_CODE, '加载后没 setNodes ⇒ 画布仍是空的').toMatch(/setNodes\(/);
    expect(HOOK_CODE, '加载后没 setEdges ⇒ 关系丢失').toMatch(/setEdges\(/);
    // 并且必须把 fulfilled 的 payload 解包出来（不能只 dispatch 就完事）
    expect(HOOK_CODE).toMatch(/loadCanvasData\.fulfilled\.match\(action\)/);
  });

  it('⑧ ⭐⭐⭐ ⭐ bootstrap 必须等异步加载结束，否则盖掉库里的关系', () => {
    // 竞态：加载是异步的，bootstrap 同步跑就会抢在它前面铺员工名册，
    // 把存好的协作关系整个盖掉。
    expect(CANVAS_CODE).toMatch(/const \[canvasLoaded, setCanvasLoaded\]/);
    // ⚠️ 引导逻辑已抽到 hooks/useOrgCanvasBootstrap.ts（越过 800 行硬阈值）
    const BOOT_CODE = codeOnly(BOOT_HOOK);
    expect(CANVAS_CODE, '画布没有调用引导 hook').toMatch(/useOrgCanvasBootstrap\(/);
    expect(CANVAS_CODE, '没有把 canvasLoaded 传给引导 hook').toMatch(
      /useOrgCanvasBootstrap\(\{[\s\S]{0,200}?canvasLoaded,/,
    );
    const bi = BOOT_CODE.indexOf('didBootstrapRef.current) return');
    const block = BOOT_CODE.slice(bi, bi + 400);
    expect(block, 'bootstrap 未等待 canvasLoaded').toMatch(/if \(!canvasLoaded\) return/);
  });

  it('⑨ ⭐⭐ 旧的逐条创建命令仍保留（向后兼容，不破坏既有调用方）', () => {
    expect(IMPL_CODE).toMatch(/export function orgCanvasNodeCreate/);
    expect(IMPL_CODE).toMatch(/export function orgCanvasEdgeCreate/);
    // 但它们也认客户端 id，不破坏旧调用（缺省 → 随机）
    expect(IMPL_CODE).toMatch(/id: resolveId\(input\.id\)/);
  });
});
