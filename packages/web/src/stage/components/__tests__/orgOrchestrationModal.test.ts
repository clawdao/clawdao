/**
 * orgOrchestrationModal.test.ts — 组织编排弹窗的结构守卫
 *
 * v1.0.33 / plan 052 D-6
 *
 * ⚠️ 为什么**不**做渲染测试（对比 `EmployeeTemplateLibraryModal` 做了）：
 * `OrgEditorCanvas` 依赖 `@xyflow/react` + 周边 11 个组件 + i18n + 四个 slice，
 * 在 jsdom 里全mock 起来的复杂度**会超过被测对象本身**，
 * 测出来的性质大半属于 mock 而不属于弹窗。
 *
 * ⇒ 这里钉**外壳该保证的事**，且都是**真实风险点**：
 *   1. 只包画布，不重写画布（重写 = 回归 638 行的既有实现）
 *   2. 必须有高度 —— ⭐ 这是真风险：画布用 `h-full`，
 *      父容器不给高度时 ReactFlow 高度为 0 ⇒ **整块白屏且不报错**
 *   3. 可关闭
 *   4. open=false 时不挂载（否则画布白跑一轮订阅）
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '../OrgOrchestrationModal.tsx'),
  'utf-8',
);

describe('OrgOrchestrationModal（plan 052 D-6）', () => {
  it('① ⭐⭐ 必须复用既有画布，不许自己重写', () => {
    expect(SRC).toMatch(/import \{ OrgEditorCanvas \} from/);
    // ⭐ 画布本身 638 行；重写它 = 把已 ship 的实现推倒
    expect(SRC).not.toMatch(/useNodesState/);
  });

  it('①b ⭐⭐⭐ 必须包 ReactFlowProvider（2026-10-12 用户实测报错）', () => {
    // ⚠️ ReactFlow 的 store 由该 Provider 建立，缺它时
    //   `useStore` 抛 "have not used zustand provider as an ancestor"
    //   ⇒ 整块画布挂掉。员工 tab 原用法（EmployeeTab.tsx:104）就包了它，
    //   本弹窗第一版漏抄了这一层。
    expect(SRC).toMatch(
      /import \{ ReactFlowProvider \} from '@xyflow\/react'/,
    );
    expect(SRC, '画布没有被 ReactFlowProvider 包裹').toMatch(
      /<ReactFlowProvider>[\s\S]{0,120}<OrgEditorCanvas \/>[\s\S]{0,40}<\/ReactFlowProvider>/,
    );
  });

  it('② ⭐⭐ 画布容器必须给高度（ReactFlow 用 h-full，父级无高度 ⇒ 白屏）', () => {
    // ⭐⭐ 这条是**真风险**：OrgEditorCanvas 内部是 h-full 布局，
    // 若这里写 `flex-1 min-h-0` 之外的布局或忘了高度，
    // ReactFlow 计算出 0 高度 ⇒ 整块空白且**不抛错**。
    expect(SRC, '画布容器缺少高度约束').toMatch(/flex-1[\s\S]{0,40}min-h-0/);
    // 弹窗自身必须有固定高度
    expect(SRC).toMatch(/max-h-\[92vh\]/);
  });

  it('③ ⭐⭐ 弹窗必须有大尺寸（组织画布需要空间）', () => {
    expect(SRC).toMatch(/w-\[1180px\]/);
  });

  it('④ ⭐ open=false 时不渲染（否则画布空跑一轮订阅/事件）', () => {
    expect(SRC).toMatch(/if \(!open\) return null/);
  });

  it('⑤ ⭐ 关闭按钮 + 遮罩都能触发 onClose', () => {
    expect(SRC).toMatch(/onClick=\{onClose\}/);
    expect(SRC).toMatch(/aria-label="关闭"/);
  });

  it('⑥ ⭐ 标题与说明必须点明与「任务依赖链」的区别', () => {
    expect(SRC).toMatch(/组织编排/);
    // ⚠️ plan 052 §0.2.10：组织关系 ≠ 任务依赖（parentId），
    //   两者视觉上都叫「编排」，必须让用户看得懂区别。
    expect(SRC).toMatch(/汇报关系/);
    expect(SRC).toMatch(/任务/);
  });
});