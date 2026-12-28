/**
 * fix-53 前端守卫 —— **派工 = 独立会话 + 按应用分组**。
 *
 * 用户 2026-10-31 截图批注两条（见 `docs/plans/v1/v1.0.33/fix-53-dispatch-session-per-task.md`）：
 *   ① 「该会话没有自动分组，该会话应该放在 clawdao 的应用分组之下才对」
 *   ② 「每次派工都应该是新会话，显示这是在旧会话里执行的」
 *
 * 前端侧的三个可证伪点：
 *   W1 任务级会话 key 的识别（只认 `clawdao:employee:<id>:<sid>` 三段形态）
 *   W2 bus topic 与侧写**同一条规则**（差一个字符 = 收不到任何 SSE 帧）
 *   W3 会话 → 应用的**四档**归一化（store → projectPath → projectId → cwd）
 *   W4 接线：派工 feed 真的会把任务会话拉进 Redux；SessionPanel 真的透传 sessionId
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { employeeSessionRefOf, employeeTopicFor } from '../sessionIdentity';
import {
  indexProjectsByPath,
  lookupProjectIdByPath,
  normalizeProjectPath,
  resolveProjectIdForSession,
} from '../sessionProjectResolve';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const WEB_SRC = join(__dirname, '../../..');

describe('fix-53 W1 —— 任务级会话 key 的识别', () => {
  it('三段形态 ⇒ 拆出 {employeeId, sessionId}', () => {
    expect(employeeSessionRefOf('clawdao:employee:jason:s1')).toEqual({
      employeeId: 'jason',
      sessionId: 's1',
    });
  });

  it('⚠️ 历史 1:1 形态 ⇒ null（行为必须一字不变）', () => {
    expect(employeeSessionRefOf('clawdao:employee:jason')).toBeNull();
  });

  it('前端自建会话（裸 uuid） / CEO / 规范形态 ⇒ null', () => {
    expect(employeeSessionRefOf('0b0f2f65-1111-2222-3333-444455556666')).toBeNull();
    expect(employeeSessionRefOf('clawdao:ceo:ceo-1793-1')).toBeNull();
    expect(employeeSessionRefOf('clawdao:session:abc')).toBeNull();
    expect(employeeSessionRefOf('')).toBeNull();
    expect(employeeSessionRefOf(null)).toBeNull();
  });
});

describe('fix-53 W2 —— bus topic 必须与侧写逐字相同', () => {
  it('任务级会话 ⇒ 三段 topic', () => {
    expect(employeeTopicFor('jason', 's1')).toBe('clawdao:employee:jason:s1');
  });

  it('不带 sessionId ⇒ 历史 topic 一字不变', () => {
    expect(employeeTopicFor('jason')).toBe('clawdao:employee:jason');
  });

  it('CEO 的 per-session 形态 ⇒ clawdao:ceo:<id>（与侧写 legacySessionKeyOf 同规则）', () => {
    expect(employeeTopicFor('ceo:ceo-1793-1')).toBe('clawdao:ceo:ceo-1793-1');
  });

  it('空 sessionId 不改变 topic（派工以外的所有路径）', () => {
    expect(employeeTopicFor('jason', null)).toBe('clawdao:employee:jason');
    expect(employeeTopicFor('jason', '')).toBe('clawdao:employee:jason');
  });
});

describe('fix-53 W3 —— 会话 → 应用的归一化（四档）', () => {
  const projects = [
    { id: 'proj-clawdao', path: '/Users/x/Projects/ClawDao' },
    { id: 'proj-ops', path: '/Users/x/Projects/Operations' },
  ];
  const index = indexProjectsByPath(projects);
  const knownProjectIds = new Set(projects.map((p) => p.id));

  it('① 前端 Store 的 persistedPath 最高优先（用户亲手归的组）', () => {
    expect(
      resolveProjectIdForSession({
        persistedPath: '/Users/x/Projects/Operations',
        backend: { projectPath: '/Users/x/Projects/ClawDao' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBe('proj-ops');
  });

  it('② 后端 projectPath（sidecar 绑定表）', () => {
    expect(
      resolveProjectIdForSession({
        backend: { projectPath: '/Users/x/Projects/ClawDao' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBe('proj-clawdao');
  });

  it('③ 后端 projectId（仅当应用仍存在）', () => {
    expect(
      resolveProjectIdForSession({
        backend: { projectId: 'proj-ops' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBe('proj-ops');
    // 项目已删 ⇒ 不许拿一个孤儿 uuid 去分组
    expect(
      resolveProjectIdForSession({
        backend: { projectId: 'deleted-project' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBeNull();
  });

  it('⭐⭐ ④ 后端 cwd 兜底 —— 派工任务会话只有 cwd 时也能归组', () => {
    expect(
      resolveProjectIdForSession({
        backend: { cwd: '/Users/x/Projects/ClawDao' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBe('proj-clawdao');
  });

  it('路径归一：尾部斜杠 / 反斜杠 / 大小写差异都算同一个应用', () => {
    expect(normalizeProjectPath('/a/b/')).toBe('/a/b');
    expect(normalizeProjectPath('C:\\work\\app\\')).toBe('C:/work/app');
    expect(lookupProjectIdByPath(index, '/users/x/projects/clawdao/')).toBe('proj-clawdao');
  });

  it('⚠️ 子目录**不算**这个应用（不做前缀匹配）', () => {
    expect(
      resolveProjectIdForSession({
        backend: { cwd: '/Users/x/Projects/ClawDao/deck-src' },
        pathToProjectId: index,
        knownProjectIds,
      }),
    ).toBeNull();
  });

  it('完全没有线索 ⇒ null（落到「任务」分组，不瞎猜）', () => {
    expect(
      resolveProjectIdForSession({ pathToProjectId: index, knownProjectIds }),
    ).toBeNull();
  });
});

describe('fix-53 W4 —— 接线（读源码守卫，先剥注释）', () => {
  const read = (rel: string) =>
    stripSourceComments(readFileSync(join(WEB_SRC, rel), 'utf-8'));

  it('⭐⭐ 派工 feed 会把任务会话拉进 Redux（侧栏立即可见）', () => {
    const src = read('hooks/useDispatchFeed.ts');
    expect(src).toContain('ensureSessionLoaded');
    expect(src).toContain('employeeSessionKey');
    // 必须带应用 hint（文件还没落盘时的兜底）
    expect(src).toContain('projectId');
  });

  it('⭐⭐ SessionPanel 对任务级会话透传 sessionId（否则写回员工历史会话）', () => {
    const src = read('components/SessionPanel/index.tsx');
    expect(src).toContain('employeeSessionRefOf');
    expect(src).toContain('sessionId: employeeSessionRef.sessionId');
  });

  it('⭐ 适配器用唯一的 topic 构造函数（不许自己拼字符串）', () => {
    const src = read('services/adapters/agent-server.ts');
    expect(src).toContain('employeeTopicFor');
    // 旧的手拼写法必须已经消失
    expect(src).not.toContain("`${LEGACY_EMPLOYEE_PREFIX}${employeeId}");
  });
});
