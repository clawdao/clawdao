/**
 * orgToolbarFunctional.test.ts — 组织编排工具栏：按钮必须真干活
 *
 * v1.0.33（用户 2026-10-12 实测反馈：「保存按钮不成功，也没有任何提示」）
 *
 * ⚠️ 这条测试防的是**「按钮存在但什么都不做」**：
 *   · `saveCurrentOrg` 是**纯 Redux reducer**（orgEditor.slice.ts:158），
 *     只改内存 `savedOrgs`，**从不写 SQLite**；
 *     真正落盘的是另一个 thunk `saveCanvasData`
 *     （orgEditor.thunks.ts → `org_canvas_node_create` / `edge_create`）。
 *   · 按钮原本调错了函数 ⇒ 点了等于没点；
 *   · 且**没有 pending / 成功 / 失败提示** ⇒ 用户完全无从判断。
 *
 * 「一个看起来能点、实际不落库的按钮」比「没有这个按钮」更糟。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '../OrgEditorCanvas.tsx'),
  'utf-8',
);
const SAVE_HOOK = readFileSync(
  resolve(__dirname, '../../hooks/useOrgCanvasSave.ts'),
  'utf-8',
);

/** 剥注释，避免判据被文档里引用的旧代码绊倒。 */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const CODE = codeOnly(SRC);

/** 取某个 handler 的函数体区间。 */
function handlerBody(name: string): string {
  const start = CODE.indexOf(`const ${name}`);
  expect(start, `找不到 ${name}`).toBeGreaterThan(-1);
  const next = CODE.indexOf('const handle', start + 10);
  return CODE.slice(start, next === -1 ? undefined : next);
}

describe('组织编排工具栏 · 每个按钮都必须真干活（plan 052/053）', () => {
  it('① ⭐⭐⭐ 保存必须调真正落盘的 thunk，而不是纯内存 reducer', () => {
    // ⚠️ 保存逻辑已抽到 hooks/useOrgCanvasSave.ts（别让它涨破 800 行软阈值）
    expect(SAVE_HOOK, '保存 hook 没有走 saveCanvasData').toMatch(/saveCanvasData\(/);
    // ⭐ 反向判据：**不许**只调 saveCurrentOrg 就完事（那是纯内存 reducer）
    const bareSave = SAVE_HOOK.replace(
      /dispatch\(\s*saveCurrentOrg[\s\S]*?\}\)\)?/g,
      '',
    );
    expect(
      bareSave,
      'hook 里出现了不带 saveCanvasData 的保存路径 ⇒ 点了不落库',
    ).not.toMatch(/dispatch\(saveCurrentOrg/);
    // 画布必须真的用了这个 hook，而不是自己又写了一遍
    expect(SRC).toMatch(/useOrgCanvasSave\(/);
  });

  it('② ⭐⭐⭐ 保存必须有 pending / 成功 / 失败三态反馈', () => {
    expect(SAVE_HOOK, '保存没有 pending 状态').toMatch(/isSaving/);
    expect(SAVE_HOOK, '保存没有成功提示').toMatch(/message\.success\(/);
    expect(SAVE_HOOK, '保存没有失败提示').toMatch(/message\.error\(/);
    // 按钮上要能看到「保存中…」，否则用户不知道点了没生效
    expect(SRC).toMatch(/保存中/);
  });

  it('③ ⭐⭐ 失败原因必须真的取得到（rejected 的 payload 是字符串）', () => {
    // ⚠️ slice 里写的是 `action.payload as string` —— 写成 `payload?.error`
    //   会永远拿到 undefined，失败提示变成「保存失败：undefined」
    expect(SAVE_HOOK).toMatch(/typeof action\.payload === 'string'/);
  });

  it('④ ⭐⭐ 没有当前组织时要明确拒绝，不能闷头失败', () => {
    expect(SAVE_HOOK).toMatch(/if \(!orgId\)/);
    expect(SAVE_HOOK).toMatch(/没有当前组织/);
  });

  it('⑤ ⭐⭐ 导出必须有成功反馈（原先下载完一声不吭）', () => {
    const body = handlerBody('handleExportOrg');
    expect(body, '导出无反馈').toMatch(/message\.success\(/);
  });

  it('⑥ ⭐⭐⭐ 导入必须校验文件结构 + 报错 + 标脏', () => {
    const body = handlerBody('handleFileImport');
    expect(body, '导入未校验 nodes 形状').toMatch(/Array\.isArray\(data\.nodes\)/);
    expect(body, '导入未校验 edges 形状').toMatch(/Array\.isArray\(data\.edges\)/);
    expect(body, '导入结构不对时未报错').toMatch(/message\.error\(/);
    expect(body, '导入成功后没告诉用户要保存').toMatch(/尚未保存到数据库/);
    // ⭐ 导入后必须标脏：否则「保存」按钮是灰的，用户不知道要存
    expect(body).toMatch(/setHasChanges\(true\)/);
  });

  it('⑦ ⭐ 读文件失败也要有反馈', () => {
    const body = handlerBody('handleFileImport');
    expect(body).toMatch(/reader\.onerror/);
  });

  it('⑧ ⭐⭐⭐ 面板类按钮必须真接数据源，不是静态展示', () => {
    // 这四个面板都接了真实 store/thunk；一旦退化成占位，测试就该红。
    // ⚠️ 两种挂载形式都算：条件渲染 `{showX && <Panel/>}`
    //   与常驻渲染 `<Panel isOpen={showX} />`（聊天/监控/任务用的是后者）。
    expect(CODE).toMatch(/<OrgTaskPanel\b/);
    expect(CODE).toMatch(/<OrgChatPanel\b/);
    // 聊天面板是**常驻挂载 + isOpen 属性**（自己管显隐），
    // 监控/任务/列表是**条件渲染** —— 两种形式都合法，判据要分别对上。
    expect(CODE).toMatch(/<OrgChatPanel[\s\S]{0,80}isOpen=\{showChat\}/);
    expect(CODE).toMatch(/\{showMonitor && \(/);
    expect(CODE).toMatch(/\{showTaskCenter && \(/);
    expect(CODE).toMatch(/\{showOrgManager && \(/);
  });

  it('⑨ ⭐ 每个面板按钮都要有可见的开关状态（不能点了看不出开没开）', () => {
    // 原实现已有「隐藏聊天/隐藏监控…」的条件文案，保持它
    expect(SRC).toMatch(/隐藏聊天/);
    expect(SRC).toMatch(/隐藏监控/);
    expect(SRC).toMatch(/隐藏任务/);
  });
});