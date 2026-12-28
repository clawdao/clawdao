/**
 * bossProjectGroup.test.ts —— 老板页应用分组 → Project 真身的纯映射。
 *
 * ⭐ 批注（2026-12-13 四次）：分组头要挂应用级 ⋯ 菜单，先得把
 * `projectId / projectPath` 反查成注册表里的完整 `Project`。
 * 判据：
 *   ① path 优先（磁盘真身）；
 *   ② path 查不到时退回 projectId；
 *   ③ 两者都没有 / 都查不到 ⇒ null（调用方不渲染菜单，不拿假 id dispatch）。
 */
import { describe, expect, it } from 'vitest';
import { resolveGroupProject } from '../bossProjectGroup';
import type { Project } from '../../../apps/project/types';

function makeProject(partial: Partial<Project> = {}): Project {
  return {
    id: 'p-1',
    name: 'clawdao',
    description: '',
    path: '/work/clawdao',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    pinned: false,
    status: 'active',
    ...partial,
  };
}

describe('resolveGroupProject —— 应用分组反查注册表', () => {
  it('path 命中时返回该应用（即使 projectId 指向另一个）', () => {
    const byPath = makeProject({ id: 'p-path', path: '/work/clawdao' });
    const byId = makeProject({ id: 'p-id', path: '/work/other' });

    expect(
      resolveGroupProject(
        { projectId: 'p-id', projectPath: '/work/clawdao' },
        [byId, byPath],
      ),
    ).toBe(byPath);
  });

  it('path 查不到时退回 projectId', () => {
    const byId = makeProject({ id: 'p-id', path: '/work/moved' });

    expect(
      resolveGroupProject({ projectId: 'p-id', projectPath: '/work/old-path' }, [byId]),
    ).toBe(byId);
  });

  it('两者都查不到 ⇒ null（菜单不渲染）', () => {
    expect(
      resolveGroupProject({ projectId: 'p-missing', projectPath: '/work/missing' }, [makeProject()]),
    ).toBeNull();
    expect(resolveGroupProject({ projectId: null, projectPath: null }, [makeProject()])).toBeNull();
  });
});
