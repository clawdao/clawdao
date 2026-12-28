/**
 * fix-38 —— 守卫（sidecar 侧）：CEO「派给自己」的自派闸门。
 *
 * ⭐ v1.0.33 / fix-38（用户 2026-10-28 截图反馈）：
 *   「同一个任务，自己执行完了，怎么又委派给自己一遍？」
 *
 * ## 真机取证
 *
 * ```
 * // 花名册（~/Library/Application Support/net.clawdao/clawdao.db）
 * 3549661b-a699-4eaa-9140-00db36bbad07  Alex  director  ← ⭐ CEO 本人
 *
 * // CEO 会话 JSONL 里的 <<tasks>> 标签
 * {"assignTo":"3549661b-a699-4eaa-9140-00db36bbad07"}  ← ⭐ 就是 Alex
 * ```
 *
 * ## 根因
 *
 * 旧判据 `opts.target.id === opts.ownerId` **恒不成立** ——
 * CEO 会话的 ownerId 是 `'ceo'`（或 `ceo:<sessionId>`），
 * 而目标员工的 id 是 **uuid** ⇒ 两个字符串永远不相等
 * ⇒ `DISPATCH_LOOP` 这条闸门**形同虚设**。
 *
 * ⭐ 同一个文件里 `resolveSourceProfile()` 早就知道「CEO 的真身是花名册里
 * 那条 `role='director'` 的行」—— 它修了 `canDelegate` 闸门，
 * **但 `DISPATCH_LOOP` 忘了用同一个真相源**。
 *
 * @module server/__tests__/fix-38-self-dispatch
 */

import { describe, expect, test } from 'bun:test';

import {
  checkDispatchPermission,
  resolveSourceProfile,
} from '../extensions/dispatch-to-employee';
import type { RosterEmployee } from '../extensions/employee-roster';

function emp(partial: Partial<RosterEmployee> & { id: string }): RosterEmployee {
  return {
    name: partial.id,
    title: null,
    role: 'member',
    status: 'created',
    orgId: 'org-1',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: null,
    personality: null,
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: null,
    modelName: null,
    canDelegate: null,
    canEscalate: null,
    isFallback: false,
    toolAccess: null,
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...partial,
  } as RosterEmployee;
}

describe('fix-38 —— G1：CEO 派工给自己必须被拦', () => {
  /** 真机花名册（2026-10-28 实测）。 */
  const ROSTER: RosterEmployee[] = [
    emp({ id: '3549661b-a699-4eaa-9140-00db36bbad07', name: 'Alex', role: 'director' }),
    emp({ id: 'd7940f7b-56f5-49ac-9f12-31cc879ea4e7', name: 'Lisa' }),
  ];
  const CEO_ID = '3549661b-a699-4eaa-9140-00db36bbad07';

  test('⭐⭐ CEO 会话的 ownerId 是 "ceo"，与目标 uuid 永不相等（老闸门失效的原因）', () => {
    expect(CEO_ID).not.toBe('ceo');
    expect('ceo').not.toBe(CEO_ID);
  });

  test('⭐⭐⭐ 目标 = CEO 的真身 ⇒ 必须返回 DISPATCH_LOOP', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo');
    expect(source?.id).toBe(CEO_ID);

    const denied = checkDispatchPermission({
      source,
      target: ROSTER[0]!,
      ownerId: 'ceo',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe('DISPATCH_LOOP');
  });

  test('⭐⭐⭐ ownerId 带 session 后缀（ceo:<sessionId>）时同样要拦', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo:1793159080584-7');
    expect(source?.id).toBe(CEO_ID);

    const denied = checkDispatchPermission({
      source,
      target: ROSTER[0]!,
      ownerId: 'ceo:1793159080584-7',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe('DISPATCH_LOOP');
  });

  test('⭐ 目标 = 别的员工 ⇒ 放行（别把闸门写成「一律拒绝」）', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo');
    const allowed = checkDispatchPermission({ source, target: ROSTER[1]!, ownerId: 'ceo' });
    expect(allowed.allowed).toBe(true);
  });

  test('⭐ 老写法（ownerId == 目标 id，员工会话场景）仍然要拦', () => {
    const source = emp({ id: 'lisa', name: 'Lisa' });
    const denied = checkDispatchPermission({
      source,
      target: emp({ id: 'lisa', name: 'Lisa' }),
      ownerId: 'lisa',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe('DISPATCH_LOOP');
  });

  test('⭐⭐ 闸门顺序不变：offline 目标仍先被 TARGET_UNAVAILABLE 拦下', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo');
    const denied = checkDispatchPermission({
      source,
      target: emp({ id: CEO_ID, name: 'Alex', role: 'director', status: 'offline' }),
      ownerId: 'ceo',
    });
    expect(denied.code).toBe('TARGET_UNAVAILABLE');
  });
});
