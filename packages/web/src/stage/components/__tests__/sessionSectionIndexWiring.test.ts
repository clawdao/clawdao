/**
 * sessionSectionIndexWiring.test.ts —— 批注（2026-12-13 九次）整条链路的源码级守卫
 *
 * 用户判决：「你处理的方式不对，不是仅仅处理『已归档』，是所有分组：
 * 已归档、任务、应用、置顶」，且「员工页也要按照同样的方式处理」。
 *
 * 落地 = A（四个分区名按内容顺序堆在列底，已归档在最底）+ B（当前分区名吸顶）。
 *
 * 这里钉的是**接线**（行为层分别在 `SessionSectionIndex.test.tsx`、
 * `SessionSectionHeader.test.tsx`、`CeoSessionRow.test.tsx` 里）：
 *   W1 老板页：四个分区都有 `data-section-key`（索引条靠它定位）。
 *   W2 老板页：导航条常驻在滚动容器**上方**（不遮行、不随列表滚走）+ 滚动容器挂了 ref。
 *   W3 员工页：同样四个分区 + 同样的导航条 + 分区清单由 SessionSidebar 上报。
 *   W4 导航清单按内容顺序（置顶 → 应用 → 任务 → 已归档），与列表分区顺序一致。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const read = (rel: string) =>
  stripSourceComments(readFileSync(path.resolve(__dirname, rel), 'utf8'));

const RIGHT_PANEL = read('../right-panel.tsx');
const EMPLOYEE_SIDEBAR = read('../../../components/SessionPanel/SessionSidebar.tsx');
const EMPLOYEE_PANEL = read('../../../components/SessionPanel/index.tsx');

const SECTION_KEYS = ['pinned', 'apps', 'tasks', 'archived'];

describe('老板页 · 四个类别都进列表上方导航条', () => {
  it('W1 四个分区容器都带 data-section-key', () => {
    for (const key of SECTION_KEYS) {
      expect(RIGHT_PANEL, `老板页缺 data-section-key="${key}"`).toContain(
        `data-section-key="${key}"`,
      );
    }
  });

  it('W2 导航条常驻在列表**下面一行**（滚动容器之外），滚动容器挂了 ref', () => {
    expect(RIGHT_PANEL).toContain('const listScrollRef = useRef<HTMLDivElement | null>(null);');
    expect(RIGHT_PANEL).toContain('ref={listScrollRef}');
    expect(RIGHT_PANEL).toContain('<SessionSectionIndex');
    expect(RIGHT_PANEL).toContain('sections={bossSectionIndex}');
    expect(RIGHT_PANEL).toContain('scrollRef={listScrollRef}');
    // 批注（2026-12-13 十一次）：导航条排在滚动容器**之后**（列表下面一行）
    // ⇒ 常驻可见、不随列表滚走、不盖住会话行。
    const scrollOpen = RIGHT_PANEL.indexOf('ref={listScrollRef}');
    const indexUsage = RIGHT_PANEL.indexOf('sections={bossSectionIndex}');
    expect(indexUsage).toBeGreaterThan(-1);
    expect(indexUsage).toBeGreaterThan(scrollOpen);
  });

  it('W4 导航清单按内容顺序：置顶 → 应用 → 任务 → 归档，且叫「归档」不叫「已归档」', () => {
    expect(RIGHT_PANEL).toContain("label: '归档'");
    expect(EMPLOYEE_SIDEBAR).toContain("t('session.section.archived', '归档')");
    const order = SECTION_KEYS.map((k) => RIGHT_PANEL.indexOf(`key: '${k}'`));
    order.forEach((idx, i) => {
      expect(idx, `老板页索引清单缺 ${SECTION_KEYS[i]}`).toBeGreaterThan(-1);
      if (i > 0) expect(idx, `${SECTION_KEYS[i]} 必须排在 ${SECTION_KEYS[i - 1]} 之后`).toBeGreaterThan(order[i - 1]);
    });
  });
});

describe('员工页 · 同一套处理方式', () => {
  it('W3a SessionSidebar 的四个分区都带 data-section-key', () => {
    for (const key of SECTION_KEYS) {
      expect(EMPLOYEE_SIDEBAR, `员工页侧栏缺 data-section-key="${key}"`).toContain(
        `data-section-key="${key}"`,
      );
    }
  });

  it('W3b 分区清单由 SessionSidebar 上报（分区计算仍只在一处）', () => {
    expect(EMPLOYEE_SIDEBAR).toContain('onSectionsChange?: (sections:');
    expect(EMPLOYEE_SIDEBAR).toContain('onSectionsChange?.(sectionIndexItems)');
    // 上报必须发生在 `sessions.length === 0` 早退之前（那里有 hook）
    const report = EMPLOYEE_SIDEBAR.indexOf('onSectionsChange?.(sectionIndexItems)');
    const earlyReturn = EMPLOYEE_SIDEBAR.indexOf('暂无会话');
    expect(report).toBeGreaterThan(-1);
    expect(report).toBeLessThan(earlyReturn);
  });

  it('W3c SessionPanel 渲染同一个导航条，常驻在列表下面一行（组织底栏上方）', () => {
    expect(EMPLOYEE_PANEL).toContain("import { SessionSectionIndex } from '../SessionListShell/SessionSectionIndex'");
    expect(EMPLOYEE_PANEL).toContain('const sessionListScrollRef = useRef<HTMLDivElement | null>(null);');
    expect(EMPLOYEE_PANEL).toContain('ref={sessionListScrollRef}');
    expect(EMPLOYEE_PANEL).toContain('<SessionSectionIndex');
    expect(EMPLOYEE_PANEL).toContain('sidebarSections');
    expect(EMPLOYEE_PANEL).toContain('onSectionsChange={setSidebarSections}');
    // 导航条排在滚动容器**之后**（列表下面一行）、「组织」固定底栏之前
    const refIdx = EMPLOYEE_PANEL.indexOf('ref={sessionListScrollRef}');
    const indexIdx = EMPLOYEE_PANEL.indexOf('<SessionSectionIndex');
    const orgFooter = EMPLOYEE_PANEL.indexOf('session-sidebar-org-footer');
    expect(indexIdx).toBeGreaterThan(-1);
    expect(indexIdx).toBeGreaterThan(refIdx);
    expect(indexIdx).toBeLessThan(orgFooter);
  });
});
