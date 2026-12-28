/**
 * 2026-10-18 — 模型管理页：自定义区必须**只在**「使用自定义算力」打开时存在。
 *
 * ── 为什么是**静态**守卫（而不是渲染测试）──────────────────────────
 *   `ModelTab.tsx` 1500+ 行、依赖 Tauri runtime / i18n / redux / 数十个子组件，
 *   本仓从来没有渲染它的测试（同款理由见 `officialGatewaySingleEntrance.test.ts`：
 *   渲染它来验这几行的成本远大于收益）。
 *   ⇒ 真实渲染行为由 `<CustomModelsSection />` 自己的渲染测试承担
 *     （`components/model-management/__tests__/CustomModelsSection.test.tsx`），
 *     本文件只钉**接线**：那个组件有没有被真的套在自定义区外面。
 *
 * ── 缺陷形态 ──────────────────────────────────────────────────────
 *   `CustomModelsSection` 存在、它的单测全绿，而 `ModelTab` 忘了 import /
 *   忘了把自定义区塞进 children ⇒ 功能完全没上线，**没有任何测试会红**。
 *   「组件存在」与「组件被用了」是两件事，这道闸钉的是后者。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const MODEL_TAB = join(__dirname, '..', 'ModelTab.tsx');
const src = stripSourceComments(readFileSync(MODEL_TAB, 'utf8'));

/** 组件标签在**剥完注释**的源码里的位置；找不到返回 -1。 */
const at = (needle: string) => src.indexOf(needle);

describe('2026-10-18 自定义区被「使用自定义算力」包住', () => {
  const open = at('<CustomModelsSection');
  const close = at('</CustomModelsSection>');

  it('① 防空抽：读得到 ModelTab.tsx，且两个标签都定位得到', () => {
    expect(src.length, 'ModelTab.tsx 读不到或为空 —— 本文件全部断言会空转').toBeGreaterThan(1000);
    expect(open, 'ModelTab 里没有 <CustomModelsSection> —— 组件写了但没接上线').toBeGreaterThan(-1);
    expect(close, 'ModelTab 里没有 </CustomModelsSection> —— 成对标签缺失，扫不到区间').toBeGreaterThan(open);
  });

  it('② 四个分类 Tab 与「+ 添加模型」必须落在开关的 children 区间里', () => {
    const inside = src.slice(open, close);

    for (const marker of [ '+ 添加模型', '大模型', '云端模型', '远程模型', '本地模型', 'currentEntries.map' ]) {
      expect(
        inside.includes(marker),
        `「${marker}」不在 <CustomModelsSection> 与 </CustomModelsSection> 之间 ⇒ `
        + '它在开关外面，开关关闭后照样渲染（这正是要修的缺陷）',
      ).toBe(true);
    }
  });

  it('③ 顺序：官方算力总开关必须在「使用自定义算力」开关**正上方**', () => {
    const gateway = at('<OfficialGatewaySwitch');
    expect(gateway, '找不到官方算力总开关').toBeGreaterThan(-1);
    expect(
      gateway < open,
      '「使用自定义算力」跑到了官方算力开关上面 —— 要求是它紧跟在总开关下方、'
      + '自定义区正上方',
    ).toBe(true);
    // 两者之间不得夹着别的东西（弹窗等），否则就不是「正下方」了。
    // ⚠️ 剥注释后，JSX 注释 `{/* … */}` 会剩下一个空的花括号壳
    //   （`{\n\n\n}`），那是**扫描器的产物**、不是代码 —— 一并去掉，
    //   否则这条断言会把「注释被剥干净了」当成布局错误。
    const between = src
      .slice(gateway + '<OfficialGatewaySwitch'.length, open)
      .replace(/\/\>/g, '')
      .replace(/\{\s*\}/g, '')
      .trim();
    expect(
      between,
      '总开关与自定义开关之间夹了别的内容，不是「正下方」',
    ).toBe('');
  });

  it('④ 默认值判据必须排除系统条目，否则全新安装也默认展开', () => {
    const m = src.match(/const hasCustomEntries = useMemo\(([\s\S]*?)\);/);
    expect(m, '找不到 hasCustomEntries 的定义 —— 扫描逻辑需要跟着改').toBeTruthy();

    expect(
      m![1].includes('OFFICIAL_GATEWAY_ENTRY_ID'),
      'hasCustomEntries 没排除官方算力条目 ⇒ 全新安装（只有系统那一条）'
      + '也会被判成「有自定义条目」而默认展开，「默认隐藏」当场失效',
    ).toBe(true);
    expect(m![1]).toMatch(/isSystem/);
  });

  it('⑤ 反向：自定义开关自己**不能**被包进自己的 children（否则永远展开）', () => {
    expect(
      src.indexOf('<CustomModelsSection', open + 1),
      '出现了第二个 <CustomModelsSection> —— 嵌套会让内层永远可见',
    ).toBe(-1);
  });

  it('⑥ 反向：总开关**不能**被包进去（关掉自定义区时它必须还在）', () => {
    expect(
      src.slice(open, close).includes('<OfficialGatewaySwitch'),
      '官方算力总开关被包进了自定义区 ⇒ 关闭自定义区会把它一起藏掉，'
      + '用户就再也没有打开官方算力的入口了',
    ).toBe(false);
  });
});
