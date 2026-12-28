/**
 * employeeFieldParity.test.ts — 「员工模板」与「员工设置·个性」字段必须一致
 *
 * v1.0.33 / plan 052 D-9（用户 2026-10-12 实测反馈：
 *   「员工的设置按钮对应的弹窗仍然是旧的弹窗…内容与员工模板有出入，
 *    请把「个性」按照「员工模板」的设计对比修改」）
 *
 * ⚠️ 防的是 B-8「两套员工管理并存」的**UI 面**：
 *   两个入口改的是同一份 `employees` 数据，但**字段集不同** ——
 *   用户在画布面板能设「类别 / 调度开关」，在设置弹窗里却找不到
 *   ⇒ 同一件事有两个说法，配置必然漂移。
 *
 * 守卫方式：抽出两边的**字段标签**，断言前者是后者的超集/一致。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TEMPLATE_PANE = readFileSync(
  resolve(__dirname, '../../../features/org-editor/components/NodeDetailPanel.tsx'),
  'utf-8',
);
const SETTINGS_MODAL = readFileSync(
  resolve(__dirname, '../CharacterSettingsModal.tsx'),
  'utf-8',
);
const CHAR_EMP = readFileSync(
  resolve(__dirname, '../../../services/characterEmployee.ts'),
  'utf-8',
);
const CHARACTER_TS = readFileSync(
  resolve(__dirname, '../../../services/character.ts'),
  'utf-8',
);

/** 只取「个性」Tab 那一段（到下一个 Tab 分支为止）。 */
function personalityPane(src: string): string {
  const start = src.indexOf("settingsTab === 'character_card'");
  const end = src.indexOf("settingsTab === 'modules'", start);
  return start === -1 ? '' : src.slice(start, end === -1 ? undefined : end);
}

const TEMPLATE_FIELDS = [
  '名称',
  '类别',
  '角色',
  '职位',
  '系统提示词',
  '兜底员工',
  '工具权限',
  '允许向下级委派',
  '允许向上级上报',
];

describe('员工模板 ↔ 员工设置·个性 字段一致（plan 052 D-9）', () => {
  it('① ⭐⭐ 员工模板侧必须真的提供这 9 个字段（判据前提）', () => {
    for (const f of TEMPLATE_FIELDS) {
      expect(TEMPLATE_PANE, `员工模板缺字段「${f}」`).toContain(f);
    }
  });

  it('② ⭐⭐⭐ 设置弹窗的「个性」Tab 必须逐个对齐', () => {
    const pane = personalityPane(SETTINGS_MODAL);
    expect(pane, '取不到「个性」Tab 区间').not.toBe('');
    for (const f of TEMPLATE_FIELDS) {
      expect(pane, `员工设置·个性缺字段「${f}」`).toContain(f);
    }
  });

  it('③ ⭐⭐ 旧的「工具」字段必须已清掉（与「工具权限」语义冲突、易混）', () => {
    const pane = personalityPane(SETTINGS_MODAL);
    // 「工具权限」保留；裸的「工具」标签（旧的 node 级字段）应删除
    expect(pane).not.toMatch(/>工具</);
    expect(pane).toMatch(/工具权限/);
  });
});

describe('员工模板库弹窗 · 编辑/导入/导出（plan 052 D-9）', () => {
  const MODAL = readFileSync(
    resolve(__dirname, '../EmployeeTemplateLibraryModal.tsx'),
    'utf-8',
  );
  const PANES = readFileSync(
    resolve(
      __dirname,
      '../../../features/employee-tab/components/TemplatePanes.tsx',
    ),
    'utf-8',
  );
  const TRANSFER = readFileSync(
    resolve(
      __dirname,
      '../../../features/employee-tab/services/presetTransfer.ts',
    ),
    'utf-8',
  );
  const PANEL = readFileSync(
    resolve(
      __dirname,
      '../../../features/employee-tab/components/EmployeeTemplatePanel.tsx',
    ),
    'utf-8',
  );

  it('④ ⭐⭐⭐ 弹窗必须接上编辑 / 导入；导出只在 header 一处（不许重复）', () => {
    // 用户反馈（两轮）：
    // ①「模板库原来的编辑、导入、导出等按钮功能不见了」
    // ②「编辑按钮边上的导出按钮可以删除了，不要重复」
    //
    // ⇒ ② 推翻了 ① 里"详情面板接 onExport"的部分：header 与详情栏
    //   渲染的**是同一个 handleExport**，属重复呈现。
    //   现在导出只在 header，详情栏不接。
    expect(MODAL, '详情面板没接 onEdit').toMatch(/onEdit=\{setEditingPreset\}/);
    expect(MODAL, '没有导入按钮').toMatch(/handleImport/);
    // ⭐ 正向精确计数：导出按钮在整个弹窗里**只能有一处**。
    // 这比 not.toMatch 有牙 —— 改名、换写法都绕不过「恰好 1 处」。
    const exportBtns = MODAL.match(/onClick=\{handleExport\}/g) || [];
    expect(
      exportBtns.length,
      '导出按钮必须只有一处（header），详情栏不该再接 onExport',
    ).toBe(1);
    expect(MODAL, '详情面板不该再接 onExport').not.toMatch(/onExport=\{handleExport\}/);
    // 员工 tab 那边不受影响：面板仍要导出
    expect(PANEL, '员工 tab 面板的详情栏仍需导出').toMatch(/onExport=\{handleExport\}/);
  });

  it('⑤ ⭐⭐ TemplateDetailPane 本身要支持这四个回调', () => {
    for (const p of ['onUse', 'onEdit', 'onExport', 'onHide']) {
      expect(PANES, `TemplateDetailPane 缺 ${p}`).toContain(`${p}?:`);
    }
  });

  it('⑥ ⭐⭐ 导入导出必须是**共享实现**，两处各写一份必然漂移', () => {
    expect(MODAL).toMatch(/from .*presetTransfer/);
    expect(TRANSFER).toMatch(/export function downloadPresetsAsJson/);
    expect(TRANSFER).toMatch(/export function pickJsonFile/);
    expect(TRANSFER).toMatch(/export function parsePresetsFile/);
  });

  it('⑦ ⭐⭐⭐ 分类 / 图标 / 颜色必须**往返**（写入 ≠ 闭环）', () => {
    // ⚠️ 本轮实测发现的静默失效：设置弹窗里「类别」下拉一直都在，
    //    用户改了也「保存成功」，但值**从来没进过数据库** ——
    //    ① CharacterCard 没声明 category（而 CharacterSettingsModal 顶部是
    //       `// @ts-nocheck` ⇒ 引用一个不存在的属性**编译零报错**）
    //    ② 转换层 characterEmployee.ts 的 create/update 都没映射它
    //       （Rust update_employee 是全字段覆盖，不传 ⇒ 写 NULL）
    //    ⇒ UI 在、类型不在、映射不在，三者缺一即静默丢数据。
    //
    // 三层必须同时在场（正向断言，缺任一层都红）：
    for (const field of ['category', 'icon', 'color']) {
      expect(CHARACTER_TS, `CharacterCard 未声明 ${field}`).toMatch(
        new RegExp(`${field}\\?: string`),
      );
      // 写侧：create 与 update **各一次**（update 漏了 ⇒ 全字段覆盖会清零）
      const writeSides = CHAR_EMP.match(
        new RegExp(`${field}: card\\.${field} \\|\\| undefined,`, 'g'),
      ) || [];
      expect(
        writeSides.length,
        `${field} 写侧应出现 2 次（create + update），实际 ${writeSides.length}`,
      ).toBe(2);
      // 读侧：employeeToCharacterCard 必须回填，否则 UI 永远显示空
      expect(CHAR_EMP, `读侧未回填 ${field}`).toMatch(
        new RegExp(`${field}: emp\\.${field}`),
      );
    }
  });

  it('⑦ ⭐⭐ 编辑器/删除确认要从原面板导出复用，不许复制一份', () => {
    expect(PANEL, 'PresetEditorModal 未导出').toMatch(
      /export function PresetEditorModal/,
    );
    expect(PANEL, 'DeleteConfirmModal 未导出').toMatch(
      /export function DeleteConfirmModal/,
    );
    expect(MODAL).toMatch(/import \{[\s\S]{0,120}PresetEditorModal/);
  });

  it('⑧ ⭐ 导入要如实报错（文件形状不对时）', () => {
    expect(TRANSFER, '形状不对应抛错').toMatch(/throw new Error/);
    expect(MODAL, '导入失败要有提示').toMatch(/导入失败/);
  });
});