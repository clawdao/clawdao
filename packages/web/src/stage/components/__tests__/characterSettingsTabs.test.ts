/**
 * characterSettingsTabs.test.ts — 个性 Tab 收敛的结构守卫
 *
 * v1.0.33 / plan 052 §0.2.4 / §0.2.8 D-4 / D-7
 *
 * ⚠️ 为什么**不**做渲染测试（而 `EmployeeTemplateLibraryModal` 做了）：
 * `CharacterSettingsModal` 有 1661 行，依赖 modelEntries /
 * 表情/记忆/应用等十来个 slice —— jsdom 里把这些全 mock 起来，
 * mock 的复杂度会超过被测对象本身，测出来的东西多半是 mock 的性质。
 *
 * ⇒ 这里改用**结构断言**：直接钉住「Tab 清单」这个唯一真相源，
 * 以及「删掉的三个分支不许复活」。
 * 渲染层由 `ceoRosterRendering.test.ts`（提示词）与
 * `EmployeeTemplateLibraryModal.test.tsx`（真挂载）分别覆盖。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '../CharacterSettingsModal.tsx'),
  'utf-8',
);

/** 员工设置的数据契约层（底层字段的真实所在）。 */
const CHARACTER_TS = readFileSync(
  resolve(__dirname, '../../../services/character.ts'),
  'utf-8',
);

/** 抽出 SETTINGS_TABS 数组的文本。 */
function tabsBlock(): string {
  const i = SRC.indexOf('const SETTINGS_TABS');
  expect(i, '找不到 SETTINGS_TABS').toBeGreaterThan(-1);
  const j = SRC.indexOf('];', i);
  return SRC.slice(i, j);
}

/**
 * 抽出「更多设置」折叠区的直接子块文本（到「记忆与数据」二级折叠区为止）。
 * 用于正向数子块 —— 比 not.toMatch 有牙：改名/换写法都绕不过「恰好 2 块」。
 */
function moreSettingsBlock(): string {
  const i = SRC.indexOf('{showMoreSettings && (');
  expect(i, '找不到 showMoreSettings 折叠区').toBeGreaterThan(-1);
  const j = SRC.indexOf('{showMemoryAndData && (', i);
  expect(j, '找不到 showMemoryAndData 二级折叠区').toBeGreaterThan(-1);
  return SRC.slice(i, j);
}

describe('员工设置 Tab 收敛（plan 052 §0.2.4）', () => {
  it('① ⭐⭐ 只剩 5 个 Tab，且顺序正确', () => {
    const block = tabsBlock();
    const labels = [...block.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
    expect(labels, `实际 Tab: ${labels.join(' / ')}`).toEqual([
      '个性',
      '五官',
      '形象',
      'IM',
      '应用',
    ]);
  });

  it('② ⭐⭐ 三个 Tab 已被移除（能力 / 记忆 / 数据）', () => {
    const block = tabsBlock();
    expect(block).not.toMatch(/label: '能力'/);
    expect(block).not.toMatch(/label: '记忆'/);
    expect(block).not.toMatch(/label: '数据'/);
  });

  it('③ ⭐⭐ 三个 Tab 的渲染分支也必须删掉（不只是隐藏入口）', () => {
    // ⚠️ 只从 SETTINGS_TABS 删掉但留着渲染分支 = 死代码，
    //   下一个人可能不小心又把它挂回去。
    expect(SRC, "还有 settingsTab === 'memory' 的渲染分支").not.toMatch(
      /settingsTab === 'memory'/,
    );
    expect(SRC, "还有 settingsTab === 'data' 的渲染分支").not.toMatch(
      /settingsTab === 'data'/,
    );
  });

  it('④ ⭐⭐ 「能力」内容不许消失，只是降级（搬进个性 Tab 的折叠区）', () => {
    // 能力标签本身必须还在（只是不再是独立 Tab）
    expect(SRC).toMatch(/能力标签/);
    expect(SRC).toMatch(/CAPABILITY_OPTIONS/);
  });

  it('⑦ ⭐⭐⭐ 「执行 Agent」UI 已删（被应用/LLM 主路取代），但底层字段一行没动', () => {
    // 本条曾断言「执行 Agent 不能删」——2026-10-12 用户拍板推翻。
    // 推翻依据：taskQueue 的执行判定是 hasAdapter || hasDirectLlm 双轨，
    // 员工配了 modelProvider + modelName 就走直接 LLM，不经过 agentId。
    //
    // ⇒ 只删入口，**底层不动**：存量员工数据带 agentId，
    // imRouter / publish / install 仍读写它，删字段即破坏存量兼容。
    // 正向钉「新状态是什么」，而不是 not.toMatch（禁止型断言太弱）：
    // ① UI 层：折叠区标题已收敛，且孤儿 selector 必须一并清掉
    // ⭐ fix-52：运行配置已搬到「基础信息」底部（常用配置），折叠区只剩 2 块。
    expect(SRC).toMatch(/更多设置（补充信息 · 调度开关）/);
    // ⭐ 正向数子块：折叠区里恰好 2 个 h5（能力标签 + 运行配置都已移出）。
    const more = moreSettingsBlock();
    const heads = [...more.matchAll(/<h5[^>]*>([^<]*)</g)].map((m) => m[1].trim());
    expect(heads, `折叠区实际子块: ${heads.join(' / ')}`).toEqual([
      '📝 补充信息',
      '调度开关',
    ]);
    // ⭐ fix-52：运行配置必须真的在「基础信息」卡内（左栏），不再在折叠区
    expect(SRC).toMatch(/🧩 运行配置/);
    expect(SRC, 'agentInstances selector 已成孤儿，必须删').not.toMatch(/agentInstances/);
    expect(SRC, 'agentId 绑定控件必须删干净').not.toMatch(/value=\{settingsCharacter\.agentId/);
    // ② 底层层：字段必须仍在（这才是本条真正要守的东西）
    expect(CHARACTER_TS, 'agentId 字段不能删——存量数据依赖').toMatch(/agentId\?: string/);
  });

  it('⑧ ⭐⭐⭐ 「🧩 运行配置」必须有**可编辑的模型设置**（D-7 降级后的漏网）', () => {
    // 背景：D-7 把「五官 · 大脑」里的模型降级成只读摘要，却没在别处补可编辑控件
    // ⇒ 模型变成**完全不可配**字段。而 taskQueue 的执行判定
    // `hasAdapter || hasDirectLlm` 里的 hasDirectLlm 正是读这两个值。
    // ⇒ 「帮我装环境」这类任务在没绑 adapter 时根本跑不起来。
    expect(SRC, '缺 🧩 运行配置 section').toMatch(/🧩 运行配置/);
    // 可编辑 ⇒ 必须真的写回 provider.engineId / provider.model
    expect(SRC, 'LLM 引擎下拉没写回 provider.engineId').toMatch(/engineId,/);
    expect(SRC, '模型下拉没写回 provider.model').toMatch(/provider: \{ \.\.\.settingsCharacter\.provider, model:/);
    // 且必须真的用上那份 llmEntries（此前它定义了却从未被使用 —— @ts-nocheck 不报）
    // ⭐ v1.0.40 / plan 196 P0-2：可选条目改为 `selectableLlmEntries`
    //   （= llmEntries 经**共享**的算力来源过滤）。守卫跟着走，且**加强**：
    //   只认「渲染了 selectableLlmEntries」会让人可以把它换成任意别的数组，
    //   所以同时钉住它必须由 `filterEntriesByComputeSource(llmEntries, …)` 派生。
    expect(SRC, '引擎下拉没有渲染任何可选条目（模型选择器是空的）').toMatch(
      /selectableLlmEntries\.map/,
    );
    expect(SRC, '可选条目必须由 llmEntries 经共享的算力来源过滤派生').toMatch(
      /filterEntriesByComputeSource\(llmEntries,/,
    );
  });

  it('⑨ ⭐⭐ 「📋 基础信息」必须真的聚合（design demo §1）', () => {
    expect(SRC, '缺「📋 基础信息」聚合区').toMatch(/📋 基础信息/);
    // 聚合区的 5 个高频字段：其中 systemPrompt + isFallback 是 plan 053
    // 三层兜底的承重字段，出错直接导致派工失败。
    for (const field of ['名称', '类别', '角色', '系统提示词', '兜底员工', '工具权限']) {
      expect(SRC, `基础信息缺「${field}」`).toContain(field);
    }
    // ⭐ 关键：系统提示词**只能有一处**可编辑。此前左栏「基础信息」与右栏
    // 「角色设定」各有一个 —— 两处可改、只存一份，用户改哪边都像没反应。
    const promptBoxes = SRC.match(/value=\{settingsCharacter\.systemPrompt\}/g) || [];
    expect(
      promptBoxes.length,
      `系统提示词可编辑控件出现 ${promptBoxes.length} 处，应恰好 1 处`,
    ).toBe(1);
    // ⭐⭐ 能力标签必须在**基础信息内**（2026-10-12 用户拍板：从折叠区移上来）。
    // 它与系统提示词 / 兜底员工同属「这个员工能干什么」的高频判断依据，
    // 藏在要展开才看得见的低频折叠区里 = 用户找不到。
    // 正向判据：基础信息区间内必须出现能力标签，且折叠区间内**不得**出现。
    const basicEnd = SRC.indexOf('🧩 运行配置');
    expect(basicEnd, '找不到「📋 基础信息」区起点').toBeGreaterThan(-1);
    const capPos = SRC.indexOf('能力标签（可选）');
    expect(capPos, '找不到能力标签').toBeGreaterThan(-1);
    expect(
      capPos < basicEnd,
      '能力标签必须排在「🧩 运行配置」（折叠区）之前，即位于基础信息区内',
    ).toBe(true);
    expect(moreSettingsBlock(), '能力标签仍在折叠区里').not.toMatch(/能力标签（可选）/);
  });

  it('⑤ ⭐⭐ 记忆 / 数据必须保留在折叠区（能力不删，只收入口）', () => {
    expect(SRC).toMatch(/记忆与数据/);
    // 底层字段一个都不能少
    expect(SRC).toMatch(/shortTermEnabled/);
    expect(SRC).toMatch(/longTermEnabled/);
    expect(SRC).toMatch(/shortTermThreshold/);
    expect(SRC).toMatch(/exportEnabled/);
    expect(SRC).toMatch(/resetEnabled/);
  });

  it('⑥ ⭐ 折叠区的 state 必须存在（否则两个折叠区永远展开 = 没折叠）', () => {
    expect(SRC).toMatch(/const \[showMoreSettings, setShowMoreSettings\]/);
    expect(SRC).toMatch(/const \[showMemoryAndData, setShowMemoryAndData\]/);
  });

  it('⑩ ⭐ D-4：前置 5 个高频字段必须都在个性 Tab 里', () => {
    const start = SRC.indexOf("settingsTab === 'character_card'");
    const end = SRC.indexOf("settingsTab === 'modules'");
    const pane = SRC.slice(start, end);
    for (const field of ['名称', '类别', '角色', '系统提示词', '兜底员工']) {
      expect(pane, `个性 Tab 缺少前置字段「${field}」`).toContain(field);
    }
  });

  it('⑧ ⭐ D-4：工具权限必须显式可见，且写明不受提示词约束', () => {
    expect(SRC).toMatch(/工具权限/);
    // ⚠️ 这句是安全边界说明（plan 052 §0.2.8 D-8），不能删 ——
    //   否则用户会以为「系统提示词里写别用 bash」就能限制权限。
    expect(SRC).toMatch(/不受系统提示词约束|运行时权限/);
  });

  it('⑨ ⭐ D-7：大脑里不该再有可编辑的模型/引擎选择器', () => {
    const start = SRC.indexOf("moduleDetailFor === 'consciousness'");
    const end = SRC.indexOf("moduleDetailFor === 'voice'");
    expect(start).toBeGreaterThan(-1);
    const brain = SRC.slice(start, end);
    // 降级成只读摘要 ⇒ 不该再有 <select> 引擎/模型
    expect(brain, '大脑里仍有模型下拉 = D-7 去重被撤销').not.toMatch(
      /选择引擎/,
    );
    expect(brain, '大脑里仍有模型下拉 = D-7 去重被撤销').not.toMatch(
      /选择模型/,
    );
    // 但必须留下「在个性中修改」的跳转
    expect(brain).toMatch(/在「个性」中修改/);
  });

  it('⑩ ⭐ 语音/视觉能力必须保留（删五官会连带砍掉这些）', () => {
    for (const m of ['voice', 'hearing', 'vision', 'rhythm']) {
      expect(SRC, `五官丢了 ${m} 模块`).toMatch(
        new RegExp(`moduleDetailFor === '${m}'`),
      );
    }
    // 大脑模块本身也在
    expect(SRC).toMatch(/moduleDetailFor === 'consciousness'/);
  });

  it('⑪ ⭐ 能力候选表必须来自共享模块（不许再写一份）', () => {
    expect(SRC).toMatch(
      /from '\.\.\/\.\.\/services\/employeeCapabilityOptions'/,
    );
    // 本文件里不该再有字面量定义
    expect(SRC).not.toMatch(/const CAPABILITY_OPTIONS = \[/);
  });

  it('⑫ ⭐⭐⭐ 「应用」Tab 必须真的挂上 InstalledAppsTab（接线守卫）', () => {
    // ⚠️ 本轮真实事故：`InstalledAppsTab`（135 行简化版）**早就写好了、
    //    也有自己的组件测试全绿**，但 `CharacterSettingsModal` 从未 import 它 ——
    //    实际渲染的一直是旧 `ApplicationsTab`（367 行逐字段手填表单）。
    //    用户反馈「应用 Tab 简化没有处理，仍然是旧内容」。
    //
    // ⇒ `InstalledAppsTab.test.tsx` 只测**组件自己**，防不住「没接线」。
    //    这条守的是接线本身：
    expect(SRC, '没 import InstalledAppsTab').toMatch(
      /import \{ InstalledAppsTab \} from '\.\/InstalledAppsTab'/,
    );
    expect(SRC, '应用 Tab 没渲染 InstalledAppsTab').toMatch(
      /<InstalledAppsTab/,
    );
    // 数据源必须是 appLinks（只存引用），不能再写回老的 applications
    expect(SRC, '应用 Tab 数据源应是 appLinks').toMatch(
      /appLinks=\{settingsCharacter\.appLinks \|\| \[\]\}/,
    );
    // 旧的那套必须彻底不再被引用。
    // ⚠️ 只匹配 import 语句与 JSX 标签，**不匹配裸词** —— 本文件（及源码里的
    //   说明性注释）会提到 "ApplicationsTab" 这个名字，裸词匹配会被注释误伤。
    //   这就是「守卫判据必须先剥注释再判代码」的具体形态。
    expect(SRC, '仍在 import 旧 ApplicationsTab').not.toMatch(
      /import \{ ApplicationsTab \} from/,
    );
    expect(SRC, '应用 Tab 仍渲染旧 ApplicationsTab').not.toMatch(/<ApplicationsTab/);
  });
});