/**
 * orgCanvasEmployeeBinding.test.ts — 组织编排必须绑定真实员工
 *
 * v1.0.33 / plan 052 §0.2.4 + plan 053 §0.2.10
 *
 * ⚠️ 这条测试防的是**两处真实缺陷**（用户 2026-10-12 实测）：
 *   ① 画布首次进入直接套 `orgTemplates[0]`（一人公司演示图），
 *      与 `employees` 表毫无关系 ⇒ 用户看到的是一套不存在的团队，
 *      而右栏明明有 5 名真实员工。
 *   ② 「添加员工」造一个假 id（`node-${Date.now()}`），
 *      既不写 employees 表、也永远查不到真实字段
 *      ⇒ 点开详情只有「运行状态(只读) / idle」这类占位信息。
 *
 * 两者合起来 = **又一套幽灵员工体系**，正是本卷 B-8 要消灭的东西。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '../OrgEditorCanvas.tsx'),
  'utf-8',
);
/**
 * ⭐ 引导逻辑（真实员工名册 / 演示模板兜底）已抽到 hooks/useOrgCanvasBootstrap.ts
 *   —— `OrgEditorCanvas.tsx` 越过 800 行**硬**阈值（check-file-length.mjs）。
 *   ⇒ 判据分两处：画布**必须调用**这个 hook（否则等于逻辑丢了），
 *     分支顺序/文案判在 hook 里。
 */
const BOOT_HOOK = readFileSync(
  resolve(__dirname, '../../hooks/useOrgCanvasBootstrap.ts'),
  'utf-8',
);
const BOOT_CODE = BOOT_HOOK
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');


/**
 * 剥掉行/块注释，只留代码。
 *
 * ⚠️ 第一版守卫直接对整个源码做正则，结果被**注释里引用的旧代码片段**命中：
 *   我在解释「旧实现造了个假员工」时写了 `name: '新员工'`，
 *   守卫就以为假代码还在 —— **测的是我的说明文字，不是产品代码**。
 * ⇒ 这类「禁止某物存在」的判据必须先剥注释，否则会被文档本身绊倒。
 */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const CODE = codeOnly(SRC);

describe('组织编排 ↔ 真实员工绑定（plan 052 §0.2.4）', () => {
  it('① ⭐⭐ 必须读 employees（画布不该与真实团队脱节）', () => {
    expect(SRC).toMatch(/selectAllEmployees/);
    expect(SRC).toMatch(/selectCurrentOrg/);
    // 员工表没拉过时先拉一次，否则画布永远是空的
    expect(SRC).toMatch(/fetchEmployees\(/);
  });

  it('② ⭐⭐⭐ 默认引导必须是真实员工，演示模板只作无员工时的退路', () => {
    // 画布必须真的调用这个 hook，否则逻辑抽走后等于丢了
    expect(CODE, '画布没有调用引导 hook').toMatch(/useOrgCanvasBootstrap\(/);
    // ⭐ 判据是**顺序**：先员工名册，再演示模板。
    //   只断言「两个都在」会放过「模板优先」的错误顺序。
    // ⚠️ 锚点必须落在**分支体**上：`fallbackTemplate` 这个名字在 interface 里
    //   先出现过一次，用它当锚点会把顺序判反（第一版就这么红了一次）。
    const empIdx = BOOT_CODE.indexOf('if (employeeNodes.length > 0)');
    const tplIdx = BOOT_CODE.indexOf('if (fallbackTemplate)');
    expect(empIdx, '找不到「用真实员工铺画布」的分支').toBeGreaterThan(-1);
    expect(tplIdx, '找不到「退回演示模板」的分支').toBeGreaterThan(-1);
    expect(
      empIdx,
      '真实员工分支必须排在演示模板之前',
    ).toBeLessThan(tplIdx);
  });

  it('③ ⭐⭐ 退到演示模板时必须明确说「这是示例」', () => {
    // 空组织退到演示图是合理的，但**不能让用户以为那是自己的团队**
    expect(BOOT_CODE).toMatch(/这是示例数据，不是你的团队/);
  });

  it('④ ⭐⭐⭐ 画布节点的 employeeId 必须是真实员工 id', () => {
    // ⭐ 反向判据：假 id 前缀 `node-` 不该再出现在 employeeId 上
    // ⭐ 只在 **handleAddNode / bootstrap** 两处判：别处出现假 id 是合理的 ——
    //   `handleDuplicateNode` 复制节点时本来就要造新 id（副本不是员工）。
    //   一刀切禁掉 `node-` 会把「复制节点」这个正常功能也判死。
    // ⚠️ 锚点必须用**代码里稳定存在**的串：`// 自动布局` 是注释，
    //   而本测试已经把注释剥掉了 ⇒ indexOf 返回 -1 ⇒ slice 会一直取到文件尾，
    //   把后面的 `handleDuplicateNode` 也圈进来（它造假 id 是合理的）。
    // ⚠️ 真正构造节点的是 handlePickEmployee（handleAddNode 只负责开选择器）
    const addStart = CODE.indexOf('const handlePickEmployee');
    const addEnd = CODE.indexOf('const handleAutoLayout', addStart);
    expect(addStart, '找不到 handlePickEmployee').toBeGreaterThan(-1);
    expect(addEnd, '找不到 handleAutoLayout（边界锚点）').toBeGreaterThan(addStart);
    const addBlock = CODE.slice(addStart, addEnd);
    expect(
      addBlock,
      '「添加员工」里又出现假 employeeId ⇒ 节点永远查不到真实字段',
    ).not.toMatch(/employeeId:\s*`node-/);
    expect(addBlock).toMatch(/employeeId: e\.id/);
    // bootstrap（已抽到 hook）也必须用真实 id，不能造 `emp-node-` 以外的假 id
    expect(BOOT_CODE).toMatch(/employeeId: e\.id/);
    expect(BOOT_CODE).not.toMatch(/employeeId:\s*`node-/);
  });

  it('⑤ ⭐⭐⭐ 添加节点必须从真实员工里选，且没有员工时如实告知', () => {
    // ⚠️ 选择器 UI 已抽到 EmployeePickerModal（不抽会推破 800 行软阈值），
    //   所以判据分两处：canvas 的入口 + picker 的列表。
    const PICKER = readFileSync(
      resolve(__dirname, '../EmployeePickerModal.tsx'),
      'utf-8',
    );
    const start = CODE.indexOf('const handleAddNode');
    const end = CODE.indexOf('const handleAutoLayout', start);
    const block = CODE.slice(start, end);
    // 入口：没员工时如实告知，不凭空造人
    expect(block, '没有员工时应如实告知').toMatch(/当前组织还没有员工/);
    expect(block, '入口应打开选择器').toMatch(/setPickerOpen\(true\)/);
    // 选择器：只列真实员工、禁用已在画布上的人
    expect(PICKER, '选择器没列 employees').toMatch(/employees\.map/);
    expect(PICKER, '未提示「已在画布上」').toMatch(/已在画布上/);
    // ⚠️ 同样先剥注释：文件头解释「旧实现造了个假员工」时引用了
    //   `name: '新员工'` 这段字面量，直接判会把**说明文字**当成残留代码。
    const pickerCode = PICKER.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(pickerCode, '选择器不该造假员工').not.toMatch(
      /name:\s*'新员工'/,
    );
  });

  it('⑥ ⭐ 旧的「造一个假员工」逻辑必须已删除', () => {
    expect(CODE, '旧的「造一个假员工」逻辑还在').not.toMatch(
      /name:\s*'新员工'/,
    );
  });
});