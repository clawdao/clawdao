/**
 * 老板页会话列 —— 「派工任务必须跟随所属 CEO 会话」的源码级守卫。
 *
 * ── 用户批注（2026-12-12）────────────────────────────────────────────────
 * 「CEO会话+派工任务 才对，不是把所有派工任务集中在一起」
 *
 * 上一版的实现把全部派工收成一个 `dispatchBlock` 挂在置顶分组（`pinnedFooter`），
 * 结果屏幕上出现「置顶会话(1) → 派工任务(4) → 当前会话」三块并列 ——
 * 任务与它属于哪条会话完全脱钩，用户读成「放错位置了」。
 *
 * ── 本文件钉的三件事 ────────────────────────────────────────────────────
 * G1 归属：派工按 `DispatchRow.sessionKey`（= `clawdao:ceo:<id>`）分组，
 *            查表 key 必须由 `toCeoSessionKey(s.id)` 生成（key 构造唯一来源）。
 * G2 挂载点：置顶分组与普通分组的会话行**都**走 `renderSessionRowWithDispatches`，
 *            不存在「集中一块」的顶层插槽（`renderSessionRows(dispatchBlock)` 必须消失）。
 * G3 兜底：归属不到任何现存会话的派工（会话被删 / 老数据无 sessionKey）
 *            只落在末尾 `boss-dispatch-orphans` 块，不能反向污染会话行分组。
 *
 * 三条都是「谁改回去谁红」。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const SOURCE = stripSourceComments(
  readFileSync(path.resolve(__dirname, '../right-panel.tsx'), 'utf8'),
);

describe('老板页会话列 · 派工任务跟随会话', () => {
  it('G1 派工按 sessionKey 归到 CEO 会话（key 走 toCeoSessionKey）', () => {
    expect(SOURCE).toContain('const dispatchesByCeoKey = useMemo(');
    expect(SOURCE).toContain('const k = it.sessionKey;');
    expect(SOURCE).toContain('dispatchesByCeoKey.get(toCeoSessionKey(s.id))');
    // 不能直接拿 s.id 当 key 查表（磁盘 key 带 clawdao:ceo: 前缀）
    expect(SOURCE).not.toContain('dispatchesByCeoKey.get(s.id)');
  });

  it('G2 置顶 / 应用分组 / 任务 / 已归档 都按会话行挂派工，且没有顶层「集中块」插槽', () => {
    // 批注（2026-12-13 二次）：列表改为三段分组 —— 置顶 / 应用（可折叠）/ 任务，
    // 三段各自 map ⇒ `renderSessionRowWithDispatches(s)` 3 处。
    // 批注（2026-12-13 五次）：「已归档」区也走同一个渲染入口 ⇒ 共 4 处。
    const rowUsages = SOURCE.split('renderSessionRowWithDispatches(s)').length - 1;
    expect(rowUsages, '置顶 / 应用分组 / 任务 / 已归档 各一处').toBe(4);
    expect(SOURCE).toContain('data-testid="boss-dispatch-under-ceo"');
    // 旧实现的两个锚点：参数化插槽 + 折叠态兜底
    expect(SOURCE).not.toContain('renderSessionRows(dispatchBlock)');
    expect(SOURCE).not.toContain('pinnedSlotAvailable');
    expect(SOURCE).not.toContain('pinnedFooter');
  });

  it('G3 孤儿派工只进末尾兜底块', () => {
    expect(SOURCE).toContain('const orphanDispatches = dispatchItems.filter(');
    expect(SOURCE).toContain('!liveKeys.has(it.sessionKey)');
    expect(SOURCE).toContain('data-testid="boss-dispatch-orphans"');
  });

  it('G4 派工列表 UI 可参数化（会话分组复用同一份渲染，不复制 JSX）', () => {
    expect(SOURCE).toContain('items?: DispatchItem[]');
    expect(SOURCE).toContain('const items = opts?.items ?? dispatchItems;');
  });
});

describe('老板页会话列 · 派工块可折叠', () => {
  it('G5 标题行是折叠开关，折叠态不渲染卡片', () => {
    expect(SOURCE).toContain("const DISPATCH_COLLAPSE_KEY = 'clawdao.ceoChat.dispatchCollapsed.v1';");
    expect(SOURCE).toContain('const toggleDispatchCollapsed = useCallback(');
    expect(SOURCE).toContain('onClick={() => toggleDispatchCollapsed(s.id)}');
    expect(SOURCE).toContain('aria-expanded={!dispatchCollapsed}');
    // 折叠后必须真的不渲染列表（否则只是换了个图标）
    expect(SOURCE).toContain(
      '{!dispatchCollapsed && renderDispatchItems({ hideCaption: true, items: own })}',
    );
  });

  it('G6 折叠粒度是「每条会话各收各的」(Set of id)，不是全局一个布尔', () => {
    expect(SOURCE).toContain('const [collapsedDispatchSessionIds, setCollapsedDispatchSessionIds] = useState<Set<string>>(');
    expect(SOURCE).toContain('collapsedDispatchSessionIds.has(s.id)');
  });
});

describe('老板页会话列 · 应用分组 ⋯ 菜单 + 派工卡片（批注 2026-12-13 四次）', () => {
  it('G7 分组头挂 BossProjectGroupHeader，并把分组反查成应用真身', () => {
    expect(SOURCE).toContain('<BossProjectGroupHeader');
    expect(SOURCE).toContain('project={resolveGroupProject(g, projects)}');
    expect(SOURCE).toContain('actionsTestId={`boss-project-actions-${g.key}`}');
    // 不允许绕回「共享分组头但没菜单」的旧形态（那正是本次批注的 bug）
    expect(SOURCE).not.toContain('<SessionGroupHeader');
  });

  it('G8 派工卡片走纯展示组件（背景判据只在 DispatchItemCard 一处）', () => {
    expect(SOURCE).toContain('<DispatchItemCard');
    // 旧内联卡片的关键类名不许回到 right-panel（否则又会绕开状态判据）
    expect(SOURCE).not.toContain('bg-claude-surfaceInset rounded-lg px-3 py-2 border');
  });
});
