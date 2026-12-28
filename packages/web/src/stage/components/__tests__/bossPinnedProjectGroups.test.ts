/**
 * bossPinnedProjectGroups.test.ts — 批注（2026-12-13 七次）守卫
 *
 * ── 起因 ────────────────────────────────────────────────────────────────
 * 用户先报「应用下拉里的『归档任务』点了没任何响应」（已改：归档挪到会话级），
 * 紧接着要求「一并处理」同一类问题：应用下拉里的**「置顶」在老板页同样没有效果**。
 *
 * 根因：`置顶` dispatch 的是 `project.pinned`，员工页据此把应用分组提到「置顶」区；
 * 而老板页的分组是从 **CEO 会话的 `projectId/projectPath` 推导**的，过去完全不看
 * `pinned` ⇒ 点完界面零变化。
 *
 * ── 本文件钉两件事 ──────────────────────────────────────────────────────
 *   P1 `partitionGroupsByPin` 的判定口径（纯函数，行为级）：
 *        按 path 优先 / id 兜底解析出应用；`pinned && status==='active'` 才算置顶；
 *        已归档应用即使带 pinned 也不进置顶区；两桶各自保持传入顺序。
 *   P2 接线（源码级）：right-panel 必须真的用它，并且**置顶应用的分组渲染在
 *        「置顶」区**（不是只分桶不渲染 —— 那等于没接）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { partitionGroupsByPin } from '../bossProjectGroup';
import type { Project } from '../../../apps/project/types';

type Group = { projectId: string | null; projectPath: string | null };

const group = (projectId: string | null, projectPath: string | null): Group => ({
  projectId,
  projectPath,
});

function makeProject(over: Partial<Project> & Pick<Project, 'id' | 'path'>): Project {
  return {
    name: over.id,
    description: '',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    pinned: false,
    status: 'active',
    ...over,
  } as Project;
}

const UNPINNED = makeProject({ id: 'p-un', path: '/work/un' });
const PINNED = makeProject({ id: 'p-pin', path: '/work/pin', pinned: true });
const PINNED_ARCHIVED = makeProject({
  id: 'p-pin-arch',
  path: '/work/arch',
  pinned: true,
  status: 'archived',
});

describe('bossProjectGroup.partitionGroupsByPin（置顶应用分桶）', () => {
  it('P1a 未置顶应用 ⇒ unpinned；置顶应用 ⇒ pinned（按 path 解析）', () => {
    const g1 = group(null, '/work/un');
    const g2 = group(null, '/work/pin');
    const r = partitionGroupsByPin([g1, g2], [UNPINNED, PINNED]);
    expect(r.pinned).toEqual([g2]);
    expect(r.unpinned).toEqual([g1]);
  });

  it('P1b 只有 projectId（路径漂移的老会话）也能按 id 解析出置顶', () => {
    const g = group(getId(PINNED), null);
    const r = partitionGroupsByPin([g], [PINNED]);
    expect(r.pinned).toEqual([g]);
  });

  it('P1c 已归档应用即使 pinned 也不算置顶（与员工页 useSessionMeta 同口径）', () => {
    const g = group(null, '/work/arch');
    const r = partitionGroupsByPin([g], [PINNED_ARCHIVED]);
    expect(r.pinned).toEqual([]);
    expect(r.unpinned).toEqual([g]);
  });

  it('P1d 找不到应用真身 ⇒ 落 unpinned（不渲染菜单也不许丢）', () => {
    const g = group('ghost', '/work/ghost');
    const r = partitionGroupsByPin([g], [UNPINNED, PINNED]);
    expect(r.pinned).toEqual([]);
    expect(r.unpinned).toEqual([g]);
  });

  it('P1e 两桶各自保持传入顺序（只分桶，不重排）', () => {
    const a = group(null, '/work/a');
    const b = group(null, '/work/b');
    const c = group(null, '/work/c');
    const projects = [
      makeProject({ id: 'pa', path: '/work/a', pinned: true }),
      makeProject({ id: 'pb', path: '/work/b' }),
      makeProject({ id: 'pc', path: '/work/c', pinned: true }),
    ];
    const r = partitionGroupsByPin([b, a, c], projects);
    expect(r.pinned).toEqual([a, c]);
    expect(r.unpinned).toEqual([b]);
  });
});

describe('老板页接线：置顶应用的分组必须进「置顶」区', () => {
  const SOURCE = stripSourceComments(
    readFileSync(path.resolve(__dirname, '../right-panel.tsx'), 'utf8'),
  );

  it('P2a 用 partitionGroupsByPin 分桶（不是自己再写一份判断）', () => {
    expect(SOURCE).toContain("import { partitionGroupsByPin, resolveGroupProject } from './bossProjectGroup'");
    expect(SOURCE).toContain('partitionGroupsByPin(ceoProjectGroups.groups, projects)');
  });

  it('P2b 「置顶」区同时装置顶会话与置顶应用分组（否则等于没接）', () => {
    expect(SOURCE).toContain(
      '{(pinnedSessions.length > 0 || ceoPinnedProjectGroups.length > 0) && (',
    );
    expect(SOURCE).toContain('{ceoPinnedProjectGroups.map((g) => renderCeoProjectGroupBlock(g))}');
    // 「应用」区只放普通分组
    expect(SOURCE).toContain('{ceoUnpinnedProjectGroups.map((g) => renderCeoProjectGroupBlock(g))}');
    expect(SOURCE).not.toContain('{ceoProjectGroups.groups.map((g) => (');
  });
});

function getId(p: Project): string {
  return p.id;
}
