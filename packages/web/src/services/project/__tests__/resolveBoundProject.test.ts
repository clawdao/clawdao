/**
 * services/project/__tests__/resolveBoundProject.test.ts — v1.0.30 收尾
 *
 * 锁定「path 优先 → id 兜底」的解析顺序。顺序反了会退回 2026-10-01
 * 报的那个 bug：已锁定的旧 CEO 会话 chip 有名字、右栏 dock 却是空态。
 */
import { describe, it, expect } from 'vitest';
import {
  findProjectById,
  findProjectByPath,
  normalizeProjectPath,
  resolveBoundProject,
  resolveBoundProjectLabel,
} from '../resolveBoundProject';
import type { Project } from '../../../apps/project/types';

function proj(over: Partial<Project> & { id: string; path: string }): Project {
  return {
    name: over.path.split('/').pop() ?? over.path,
    description: '',
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    pinned: false,
    status: 'active',
    ...over,
  } as Project;
}

const PROJECTS: Project[] = [
  proj({ id: 'uuid-A', path: '/Users/me/wechat-agent' }),
  proj({ id: 'uuid-B', path: '/Users/me/clawdao' }),
];

describe('normalizeProjectPath', () => {
  it('strips trailing separators (both / and \\)', () => {
    expect(normalizeProjectPath('/a/b/')).toBe('/a/b');
    expect(normalizeProjectPath('/a/b\\')).toBe('/a/b');
  });

  it('keeps a lone separator usable instead of collapsing to empty', () => {
    expect(normalizeProjectPath('/')).toBe('/');
  });
});

describe('findProjectByPath', () => {
  it('matches, tolerating a trailing slash on either side', () => {
    expect(findProjectByPath(PROJECTS, '/Users/me/wechat-agent/')?.id).toBe('uuid-A');
    expect(findProjectByPath([proj({ id: 'x', path: '/a/b/' })], '/a/b')?.id).toBe('x');
  });

  it('returns null for a path that is no longer in the list', () => {
    expect(findProjectByPath(PROJECTS, '/Users/me/deleted')).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(findProjectByPath(null, '/a')).toBeNull();
    expect(findProjectByPath(PROJECTS, null)).toBeNull();
  });
});

describe('findProjectById', () => {
  it('matches by uuid, null otherwise', () => {
    expect(findProjectById(PROJECTS, 'uuid-B')?.path).toBe('/Users/me/clawdao');
    expect(findProjectById(PROJECTS, 'nope')).toBeNull();
    expect(findProjectById(PROJECTS, null)).toBeNull();
  });
});

describe('resolveBoundProject', () => {
  it('prefers projectPath over a stale projectId', () => {
    const project = resolveBoundProject(PROJECTS, {
      projectId: 'stale-uuid',
      projectPath: '/Users/me/wechat-agent',
    });
    expect(project?.id).toBe('uuid-A');
  });

  it('falls back to projectId when the session predates projectPath', () => {
    const project = resolveBoundProject(PROJECTS, {
      projectId: 'uuid-B',
      projectPath: null,
    });
    expect(project?.id).toBe('uuid-B');
  });

  it('path pointing at a project removed from the list still resolves via id', () => {
    const project = resolveBoundProject(PROJECTS, {
      projectId: 'uuid-A',
      projectPath: '/Users/me/moved-away',
    });
    expect(project?.id).toBe('uuid-A');
  });

  it('returns null when neither field resolves', () => {
    expect(resolveBoundProject(PROJECTS, { projectId: 'x', projectPath: '/y' })).toBeNull();
    expect(resolveBoundProject(PROJECTS, {})).toBeNull();
    expect(resolveBoundProject(PROJECTS, null)).toBeNull();
  });
});

/**
 * ⭐ v1.0.36 / plan 136 —— 「磁盘真身」的显示名兜底。
 *
 * 背景：`resolveBoundProject` 在列表没命中时返回 null（刻意不硬造 Project）
 * ⇒ 调用方拿不到名字 ⇒ 回落「当前应用」⇒ **旧会话的锁定目录被显示成当前应用**
 * （用户 2026-11-20 实测）。而绑定里的 `projectPath` 不依赖列表 ⇒ 可用它兜底。
 */
describe('resolveBoundProjectLabel', () => {
  it('列表命中时用项目自己的名字', () => {
    expect(
      resolveBoundProjectLabel(PROJECTS, {
        projectId: 'uuid-A',
        projectPath: '/Users/me/wechat-agent',
      }),
    ).toBe('wechat-agent');
  });

  it('列表命中但项目没有名字时用 path 的 basename', () => {
    const noName = [proj({ id: 'uuid-C', path: '/Users/me/named-by-path', name: '' })];
    expect(
      resolveBoundProjectLabel(noName, {
        projectId: 'uuid-C',
        projectPath: '/Users/me/named-by-path',
      }),
    ).toBe('named-by-path');
  });

  it('⭐ 列表里没有该应用、但绑定里有 projectPath ⇒ 用它的 basename（磁盘真身）', () => {
    // 这就是「旧会话的锁定目录显示成当前应用」那个 bug 的主判据：
    // 列表为空、UUID 也失效，但磁盘绑定里的 path 还在 ⇒ 必须指回它自己。
    expect(
      resolveBoundProjectLabel([], {
        projectId: 'stale-uuid',
        projectPath: '/Users/devuser/Documents/projects/ai/videoApps/openmotion',
      }),
    ).toBe('openmotion');
  });

  it('列表与绑定都没有 ⇒ undefined（调用方按自己的规则回落）', () => {
    // ⚠️ 注意：`resolveBoundProject` 在这里返回 null（不硬造 Project），
    // 但 **label 函数不一样** —— 它只要有 `projectPath` 就用磁盘真身兜底
    // ⇒ 「列表没命中 + 有 path」不是 undefined，而是那个 path 的 basename。
    expect(resolveBoundProjectLabel(PROJECTS, { projectId: 'x', projectPath: '/y' })).toBe('y');
    expect(resolveBoundProjectLabel(PROJECTS, {})).toBeUndefined();
    expect(resolveBoundProjectLabel(PROJECTS, null)).toBeUndefined();
    expect(resolveBoundProjectLabel(null, null)).toBeUndefined();
  });

  it('磁盘真身兜底对 Windows 路径同样成立（basename 归一）', () => {
    expect(
      resolveBoundProjectLabel([], {
        projectId: 'stale',
        projectPath: 'C:\\Users\\devuser\\projects\\openmotion',
      }),
    ).toBe('openmotion');
  });
});
