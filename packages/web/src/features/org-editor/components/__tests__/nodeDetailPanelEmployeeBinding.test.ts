/**
 * nodeDetailPanelEmployeeBinding.test.ts — 画布面板必须编辑**真实员工**
 *
 * v1.0.33 / plan 052 §0.2.4（用户 2026-10-12 实测反馈：
 *   「组织编排里的员工编辑，字段与员工模板里的员工字段不一致」）
 *
 * ⚠️ 防的是 B-8「两套员工管理并存」的**最后一处漏网**：
 *   `NodeDetailPanel` 原本编辑的是**画布节点自己的 `data`**
 *   （岗位/角色目标/角色背景/技能/工具/行为开关），
 *   既与 `CharacterSettingsModal` 字段不同，
 *   也与 `employees` 表**没有连接** ——
 *   在这里改完，只动画布节点；关掉重开、或去「员工模板」里看，
 *   那边**一个字都不会变**。
 *
 * 现在：语义字段一律回落到真实 Employee（dispatch updateEmployee），
 * 画布只保留「位置 + 连线 + 运行态」。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PANEL = readFileSync(
  resolve(__dirname, '../NodeDetailPanel.tsx'),
  'utf-8',
);
const CANVAS = readFileSync(
  resolve(__dirname, '../OrgEditorCanvas.tsx'),
  'utf-8',
);

/** 剥注释：守卫注释里会引用旧字段名，直接判会被自己的说明绊倒。 */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const CODE = codeOnly(PANEL);

describe('画布节点面板 · 字段必须与员工模板一致（plan 052 §0.2.4）', () => {
  it('① ⭐⭐⭐ 面板必须按 employeeId 查真实员工', () => {
    expect(CODE).toMatch(/selectAllEmployees/);
    expect(CODE).toMatch(/employees\.find\(\(e\) => e\.id === node\?\.data\?\.employeeId\)/);
  });

  it('② ⭐⭐⭐ 编辑必须走 updateEmployee 落库（不能只动画布节点）', () => {
    // ⭐ 判据要**正向且精确**：保存函数里必须真的 dispatch updateEmployee。
    //   （第一版写成「反向禁止某个形态」，结果把语义改成
    //    `saveNodeOnly(patch)` 这种变体就漏过去了 —— 变异存活。）
    const i = CODE.indexOf('const saveEmployee = async');
    expect(i, '找不到 saveEmployee').toBeGreaterThan(-1);
    const j = CODE.indexOf('const saveNodeOnly', i);
    const body = CODE.slice(i, j);
    expect(body, '保存没走 updateEmployee ⇒ 只动画布节点、员工资料不变')
      .toMatch(/dispatch\(updateEmployee\(/);
    expect(body, '保存没用到真实员工 id').toMatch(/id: employee\.id/);
  });

  it('③ ⭐⭐⭐ 字段必须与「员工模板 → 个性」的前 5 个高频字段对齐', () => {
    for (const label of ['名称', '类别', '角色', '系统提示词', '兜底员工']) {
      expect(CODE, `面板缺少字段「${label}」`).toContain(label);
    }
  });

  it('④ ⭐⭐ 旧的那套节点专属字段必须删干净', () => {
    // 这些是「第三套字段」的产物，与 employees 表无关
    // ⚠️ 只删「节点专属」那套；canDelegate/canEscalate 两个开关**要保留**
    //   （用户 2026-10-12 明确要求留在员工面板）
    for (const old of ['角色目标', '角色背景', '行为开关']) {
      expect(CODE, `旧字段「${old}」还在`).not.toContain(old);
    }
  });

  it('⑤ ⭐⭐ 没有绑定真实员工时要如实告知，不能拿节点 data 冒充', () => {
    expect(CODE).toMatch(/未绑定真实员工/);
    expect(CODE).toMatch(/请删除该节点后/);
  });

  it('⑥ ⭐ 工具权限仍要是结构化字段（安全边界，不能交给提示词）', () => {
    expect(CODE).toMatch(/toolAccess/);
    expect(CODE).toMatch(/readwrite/);
  });

  it('⑦b ⭐⭐ 调度开关两个都必须在员工面板（用户 2026-10-12 拍板）', () => {
    // 用户明确否掉了「把 canDelegate 移出员工面板」的建议 —— 两个开关都留在这里。
    expect(CODE).toMatch(/允许向下级委派/);
    expect(CODE).toMatch(/允许向上级上报/);
    expect(CODE).toMatch(/canDelegate/);
    expect(CODE).toMatch(/canEscalate/);
  });

  it('⑦c ⭐⭐ 运行状态必须走 i18n，不许显示裸值 idle', () => {
    // 用户反馈：「运行状态显示 idle，最好显示中文，不然用户看不懂」
    expect(CODE).toMatch(/orgEditor\.nodeStatuses\./);
  });

  it('⑦ ⭐⭐ 画布展示字段要跟随员工变更（面板改完画布得变）', () => {
    const CANVAS_CODE = codeOnly(CANVAS);
    expect(
      CANVAS_CODE,
      '画布没有按 employeeId 同步员工的 name/icon/color',
    ).toMatch(/employees\.find\(\(e\) => e\.id === n\.data\?\.employeeId\)/);
  });
});