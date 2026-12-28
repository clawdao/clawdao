/**
 * bossArchivedSessions.test.ts —— 老板页「已归档」区的源码级守卫。
 *
 * ── 起因（2026-12-13 五次用户批注）────────────────────────────────────────
 * 「『归档任务』改成『归档会话』，移到『会话』的下拉框里，在应用的下拉框
 *   没有任何响应，请检查处理」
 *
 * 根因：应用级「归档任务」归档的是整个 `project`，而老板页的应用分组是按
 * CEO 会话的 `projectId/projectPath` 推导的 —— `projectByPath` 不看
 * `project.status` ⇒ 归档后分组照旧，界面上**一点变化都没有**（用户读到
 * 「点了没响应」）。
 *
 * ⇒ 归档改成**会话级**（`CeoSessionRow` 的「归档会话」），并且必须有去处：
 *   ① 主分组（置顶 / 应用 / 任务）剔掉归档会话；
 *   ② 列表末尾单独一个「已归档」区，可一键恢复；
 *   ③ 应用级菜单里不许再有归档。
 *
 * 为什么用源码扫描：这段接线活在 1400+ 行的 `right-panel.tsx` 里（依赖十来个
 * slice，渲染成本远高于被测对象）；分区 / 过滤本身是纯逻辑，行为用例由
 * `ceoChat.sessionArchive.test.ts`（reducer）和 `CeoSessionRow.test.tsx`
 * （菜单）分别钉住，这里只钉**接线不许被改回去**。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const read = (rel: string) =>
  stripSourceComments(readFileSync(path.resolve(__dirname, rel), 'utf8'));

const RIGHT_PANEL = read('../right-panel.tsx');
const CEO_ROW = read('../CeoSessionRow.tsx');
const APP_MENU = read('../../../components/SessionPanel/ProjectActionsMenu.tsx');

describe('老板页 · 归档会话（批注 2026-12-13 五次）', () => {
  it('H1 主分组剔除归档会话（先剔 archivedIdSet，再套搜索）', () => {
    expect(RIGHT_PANEL).toContain('selectCeoChatArchivedIds');
    expect(RIGHT_PANEL).toContain('const archivedIdSet = useMemo(');
    expect(RIGHT_PANEL).toContain('!archivedIdSet.has(s.id) && matchSearch(s)');
    // 置顶 / 任务两段都从 filteredCeoSessions 派生 ⇒ 不会漏
    expect(RIGHT_PANEL).toContain('const pinnedSessions = filteredCeoSessions.filter(');
    expect(RIGHT_PANEL).toContain('const unpinnedSessions = filteredCeoSessions.filter(');
  });

  it('H2 「归档」是普通分组名（不是折叠按钮），行始终列出', () => {
    expect(RIGHT_PANEL).toContain('const ceoArchivedSessions = useMemo(');
    expect(RIGHT_PANEL).toContain('data-section-key="archived"');
    expect(RIGHT_PANEL).toContain('data-testid="boss-archived-sessions"');
    expect(RIGHT_PANEL).toContain('data-testid="boss-archived-list"');
    // 批注（2026-12-13 十一次）：改名「归档」，且和「应用」一样是分组名 ——
    // 用同一个 `renderSectionLabel`，不再是带 chevron 的折叠按钮。
    expect(RIGHT_PANEL).toContain("renderSectionLabel('归档')");
    expect(RIGHT_PANEL).not.toContain('boss-archived-toggle');
    expect(RIGHT_PANEL).not.toContain('ceoArchiveOpen');
    // 也不该再回到「整块钉在列底」（那会盖住会话行）。
    expect(RIGHT_PANEL).not.toContain('sticky bottom-0');
    expect(RIGHT_PANEL).toContain('bossSectionIndex');
  });

  it('H3 归档 / 恢复都接线到 reducer + 持久层（重启后归档态还在）', () => {
    expect(RIGHT_PANEL).toContain('dispatch(archiveCeoSession(s.id))');
    expect(RIGHT_PANEL).toContain('persistCeoArchivedIds([...ceoArchivedIds, s.id])');
    expect(RIGHT_PANEL).toContain('dispatch(restoreCeoSession(s.id))');
    expect(RIGHT_PANEL).toContain('persistCeoArchivedIds(ceoArchivedIds.filter((x) => x !== s.id))');
  });

  it('H4 会话行菜单：未归档给「归档会话」，已归档给「恢复」', () => {
    expect(CEO_ROW).toContain('data-testid="ceo-session-archive"');
    expect(CEO_ROW).toContain('归档会话');
    expect(CEO_ROW).toContain('data-testid="ceo-session-restore"');
    // 归档行不该再出现 置顶 / 重命名（{!archived && (…)} 包住那一组）
    expect(CEO_ROW).toContain('{!archived && (');
  });

  it('H5 应用级菜单里不许再有「归档任务」（归档粒度是会话，不是应用）', () => {
    expect(APP_MENU).not.toContain('归档任务');
    expect(APP_MENU).not.toContain('archiveProject');
    expect(APP_MENU).not.toContain('project-action-archive');
  });
});
