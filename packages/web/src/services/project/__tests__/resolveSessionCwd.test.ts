/**
 * services/project/__tests__/resolveSessionCwd.test.ts — v1.0.30 收尾
 *
 * 这是「沙箱 cwd」的真值源：CEObot 往哪写文件、`@` 链接用相对还是绝对
 * 路径，都由它说了算。2026-10-01 用户报的「锁定旧会话后右侧栏 / 附件
 * 链路全错」是同一个根因的另一面 —— 绑定在磁盘上是 (projectPath,
 * projectId) 一对，而这里曾经只认 projectId（localStorage 的 UUID，
 * 清缓存就废），查不到就静默落到默认工作区 `~/ClawDao/`。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getState = vi.hoisted(() => vi.fn());
vi.mock('../../../store', () => ({ store: { getState, dispatch: vi.fn() } }));
vi.mock('../../memory/workspace', () => ({ getDefaultWorkspace: () => '/default/ws' }));

import { resolveSessionCwd } from '../resolveSessionCwd';

beforeEach(() => {
  getState.mockReset();
  getState.mockReturnValue({});
});

describe('resolveSessionCwd — CEO 会话绑定解析', () => {
  it('projectId 有效时按 id 解析（老行为不回归）', async () => {
    getState.mockReturnValue({
      ceoChat: { sessions: [{ id: 'ceo-1', projectId: 'pid-ok' }] },
      project: {
        activeProjectId: null,
        projects: [{ id: 'pid-ok', path: '/Users/me/proj' }],
      },
    });
    expect(await resolveSessionCwd({ sessionId: 'ceo-1' })).toBe('/Users/me/proj');
  });

  it('projectId 已失效时回落到 projectPath（2026-10-01 回归锁）', async () => {
    getState.mockReturnValue({
      ceoChat: {
        sessions: [
          {
            id: 'ceo-1',
            projectId: 'stale-uuid',
            projectPath: '/Users/me/projects/Agents/wechat-agent',
          },
        ],
      },
      project: {
        activeProjectId: null,
        projects: [{ id: 'new-uuid', path: '/Users/me/projects/Agents/wechat-agent' }],
      },
    });
    expect(await resolveSessionCwd({ sessionId: 'ceo-1' })).toBe(
      '/Users/me/projects/Agents/wechat-agent',
    );
  });

  it('⭐ 列表里没有该项目、但磁盘绑定里有 projectPath ⇒ 用**磁盘真身**（v1.0.36 / plan 136）', async () => {
    // 这是「旧会话的锁定目录被改写成当前应用」那个 bug 的主判据：
    // 项目列表里没有 openmotion、UUID 也失效了，但磁盘绑定里的 path 还在
    // ⇒ 必须指回**它自己**，绝不回落「当前应用」。
    getState.mockReturnValue({
      ceoChat: {
        sessions: [
          {
            id: 'ceo-1',
            projectId: 'stale-uuid',
            projectPath: '/Users/devuser/Documents/projects/ai/videoApps/openmotion',
          },
        ],
      },
      project: {
        activeProjectId: 'current-app-uuid',
        projects: [{ id: 'current-app-uuid', path: '/Users/me/current-app' }],
      },
    });
    expect(await resolveSessionCwd({ sessionId: 'ceo-1' })).toBe(
      '/Users/devuser/Documents/projects/ai/videoApps/openmotion',
    );
  });

  it('磁盘真身带尾斜杠时归一（与项目列表的 path 口径一致）', async () => {
    getState.mockReturnValue({
      ceoChat: {
        sessions: [{ id: 'ceo-1', projectId: 'stale', projectPath: '/Users/me/openmotion/' }],
      },
      project: { activeProjectId: null, projects: [] },
    });
    expect(await resolveSessionCwd({ sessionId: 'ceo-1' })).toBe('/Users/me/openmotion');
  });

  it('projectPath 也没有时才落到默认工作区（老口径不变）', async () => {
    getState.mockReturnValue({
      ceoChat: {
        sessions: [{ id: 'ceo-1', projectId: 'stale', projectPath: null }],
      },
      project: { activeProjectId: null, projects: [] },
    });
    expect(await resolveSessionCwd({ sessionId: 'ceo-1' })).toBe('/default/ws');
  });

  it('普通会话（state.session）同样走磁盘真身兜底', async () => {
    getState.mockReturnValue({
      session: {
        sessions: [{ id: 's1', projectId: 'stale', projectPath: '/Users/me/sess-proj' }],
      },
      project: { activeProjectId: null, projects: [] },
    });
    expect(await resolveSessionCwd({ sessionId: 's1' })).toBe('/Users/me/sess-proj');
  });

  it('显式 sessionCwd 优先级最高', async () => {
    getState.mockReturnValue({
      ceoChat: { sessions: [{ id: 'ceo-1', projectId: 'pid' }] },
      project: { activeProjectId: null, projects: [{ id: 'pid', path: '/from/id' }] },
    });
    expect(await resolveSessionCwd({ sessionCwd: '/explicit', sessionId: 'ceo-1' })).toBe('/explicit');
  });

  it('普通会话（state.session）同样支持 projectPath', async () => {
    getState.mockReturnValue({
      session: { sessions: [{ id: 's1', projectId: null, projectPath: '/Users/me/sess-proj' }] },
      project: {
        activeProjectId: null,
        projects: [{ id: 'sid', path: '/Users/me/sess-proj' }],
      },
    });
    expect(await resolveSessionCwd({ sessionId: 's1' })).toBe('/Users/me/sess-proj');
  });
});
