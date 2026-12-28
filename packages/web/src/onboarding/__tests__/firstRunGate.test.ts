/**
 * ⭐⭐⭐ onboarding/firstRunGate —— 首启判定的**行为级**守卫（v1.0.33 fix-29）。
 *
 * ## 这个测试在守什么
 *
 * 用户实测（2026-10-25）：**重装之后第一次启动弹「第一步：创建组织」向导**
 * ⇒ 用户以为自己的数据丢了（甚至可能真的去建一个重复组织）。
 *
 * 根因：**「后端没答上来」被当成了「后端说没有组织」**。
 *
 * ```
 * 渲染层 mount ─┐
 *               ├─→ org_list（走 gateway HTTP）─→ sidecar 还没 bind ⇒ ECONNREFUSED
 * Rust 后台线程 ─┘        ⇒ thunk rejected ⇒ state.org.organizations 仍是 []
 *                          ⇒ 旧代码 `orgs.length === 0` ⇒ 弹「创建组织」向导
 * ```
 *
 * 而 RTK 的 `dispatch(thunk())` 在 **rejected 时也会 resolve**
 * ⇒ 旧代码的 `.then()` 根本分不出「没有」与「没问到」。
 *
 * ## 为什么这些断言必须是**行为级**的
 *
 * 「失败 ≠ 空」这句话，用 grep 钉不住（源码里没有一句话写着它）——
 * 只能钉在**决策函数的输出**上。所以判定被抽成了纯函数（DI），
 * 这个文件直接喂不同的依赖组合、看它返回什么。
 *
 * | # | 断言 | 挡住的回归 |
 * |---|---|---|
 * | G1 | 后端不可达 ⇒ **绝不** `onboarding` | 回到旧行为（误弹向导） |
 * | G2 | 后端**明确**返回空 ⇒ `onboarding` | 真首启被误判成「异常」 |
 * | G3 | 后端有组织 ⇒ `ready/backend` | 正常路径被破坏 |
 * | G4 | 后端空 + 本地有 ⇒ `ready/local`（**不弹向导**） | 旧实现的「快照」缺陷 |
 * | G5 | 判定前**必须**先等服务 | 回到「在赌 sidecar 起没起」的老病根 |
 * | G6 | 等服务失败 ⇒ 仍要试拉一次 | 把「状态查询失败」误判成「服务没起」 |
 */

import { describe, it, expect, vi } from 'vitest';
import { probeFirstRun, type FirstRunOrg } from '../firstRunGate';

const ORG_BACKEND: FirstRunOrg = {
  id: 'org-backend',
  name: '直播组织',
  description: '后端返回的组织',
};

const ORG_LOCAL: FirstRunOrg = {
  id: 'org-local',
  name: '本地组织',
  description: 'localStorage 里的组织',
};

/** 构造一组依赖（每个都能单独覆写）。 */
function deps(overrides: Partial<Parameters<typeof probeFirstRun>[0]> = {}) {
  return {
    waitForService: vi.fn(async () => true),
    fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => [ORG_BACKEND]),
    localOrgs: vi.fn((): FirstRunOrg[] => []),
    ...overrides,
  };
}

describe('onboarding/firstRunGate —— 首启判定（v1.0.33 fix-29）', () => {
  // ── G1 ────────────────────────────────────────────────────────────
  it('G1 ⭐⭐⭐ 后端不可达 ⇒ 绝不弹向导（unavailable），并带上原因', async () => {
    const d = deps({
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => {
        throw new Error('[tauri/web] Failed to reach Agent服务 at http://127.0.0.1:5291');
      }),
    });

    const decision = await probeFirstRun(d);

    // ⭐ 这条是这个 fix 的全部意义：拉不到 ≠ 没有组织。
    expect(decision.kind).toBe('unavailable');
    expect(decision.kind === 'unavailable' && decision.error).toContain('Failed to reach');
  });

  it('G1b 后端不可达时**不能**顺带把本地组织当成「ready」（那是另一个状态）', async () => {
    const d = deps({
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => {
        throw new Error('boom');
      }),
      localOrgs: vi.fn((): FirstRunOrg[] => [ORG_LOCAL]),
    });

    const decision = await probeFirstRun(d);
    expect(decision.kind).toBe('unavailable');
  });

  // ── G2 ────────────────────────────────────────────────────────────
  it('G2 ⭐⭐ 后端**明确**返回空数组 ⇒ 弹向导（真·首启不能被误伤）', async () => {
    const d = deps({ fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => []) });

    const decision = await probeFirstRun(d);
    expect(decision.kind).toBe('onboarding');
  });

  // ── G3 ────────────────────────────────────────────────────────────
  it('G3 后端有组织 ⇒ ready/backend（进主界面，不弹向导）', async () => {
    const d = deps();

    const decision = await probeFirstRun(d);
    expect(decision.kind).toBe('ready');
    if (decision.kind !== 'ready') throw new Error('unreachable');
    expect(decision.source).toBe('backend');
    expect(decision.orgs).toEqual([ORG_BACKEND]);
  });

  // ── G4 ────────────────────────────────────────────────────────────
  it('G4 ⭐⭐ 后端空 + 本地有组织 ⇒ ready/local（**不弹向导**）', async () => {
    // ⭐ 这条是旧实现里那个「快照」缺陷的行为级守卫：
    //   旧代码同步完本地组织之后，仍然拿**同步前**的快照去判空 ⇒ 向导照样弹。
    const d = deps({
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => []),
      localOrgs: vi.fn((): FirstRunOrg[] => [ORG_LOCAL]),
    });

    const decision = await probeFirstRun(d);
    expect(decision.kind).toBe('ready');
    if (decision.kind !== 'ready') throw new Error('unreachable');
    expect(decision.source).toBe('local');
    expect(decision.orgs).toEqual([ORG_LOCAL]);
  });

  // ── G5 ────────────────────────────────────────────────────────────
  it('G5 ⭐ 判定前**必须**先等服务就绪（顺序守卫）', async () => {
    const order: string[] = [];
    const d = deps({
      waitForService: vi.fn(async () => {
        order.push('wait');
        return true;
      }),
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => {
        order.push('fetch');
        return [ORG_BACKEND];
      }),
    });

    await probeFirstRun(d);
    expect(order).toEqual(['wait', 'fetch']);
  });

  it('G5b ⭐ 服务没就绪（waitForService 返回 false）⇒ 仍然要问一次后端', async () => {
    // 有些情况下服务其实已经在了，只是状态查询失败 ⇒ 不能就此放弃。
    const d = deps({
      waitForService: vi.fn(async () => false),
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => [ORG_BACKEND]),
    });

    const decision = await probeFirstRun(d);
    expect(d.fetchOrgs).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe('ready');
  });

  // ── G6 ────────────────────────────────────────────────────────────
  it('G6 ⭐ waitForService **抛错** ⇒ 仍要试拉一次（不能直接判 unavailable）', async () => {
    const d = deps({
      waitForService: vi.fn(async () => {
        throw new Error('status query failed');
      }),
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => [ORG_BACKEND]),
    });

    const decision = await probeFirstRun(d);
    expect(d.fetchOrgs).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe('ready');
  });

  it('G6b waitForService 抛错 **且** 后端也拉不到 ⇒ unavailable（而不是 onboarding）', async () => {
    const d = deps({
      waitForService: vi.fn(async () => {
        throw new Error('status query failed');
      }),
      fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => {
        throw new Error('connection refused');
      }),
    });

    const decision = await probeFirstRun(d);
    expect(decision.kind).toBe('unavailable');
  });

  // ── 错误文案 ──────────────────────────────────────────────────────
  it('错误文案：Error ⇒ 取 message；字符串 ⇒ 原样；其它 ⇒ JSON', async () => {
    const mk = async (err: unknown) => {
      const decision = await probeFirstRun(
        deps({
          fetchOrgs: vi.fn(async (): Promise<FirstRunOrg[]> => {
            throw err;
          }),
        }),
      );
      if (decision.kind !== 'unavailable') throw new Error('unreachable');
      return decision.error;
    };

    expect(await mk(new Error('boom'))).toBe('boom');
    expect(await mk('plain string')).toBe('plain string');
    expect(await mk({ code: 7 })).toContain('7');
  });
});
