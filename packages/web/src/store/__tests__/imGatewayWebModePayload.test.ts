/**
 * fix-118 —— 浏览器形态的「原生能力哨兵」**不得**当业务数据流进 reducer。
 * =============================================================================
 *
 * ## 那个 bug 长什么样
 *
 * 2026-11-13 用户实测：**浏览器形态**下老板页一挂载就弹
 * 「未捕获异常 / Promise 拒绝 — `action.payload is not iterable`」。
 * 取证（浏览器崩溃面板「查看详情」里的原始堆栈）：
 *
 *   TypeError: action.payload is not iterable
 *       at http://localhost:6001/src/store/imGatewaySlice.ts:221:35
 *       at Immer2.produce (...)
 *       at reducer (...)
 *       at Object.dispatch (...)
 *
 * ⇒ 崩在 **redux reducer** 里（不是组件里）⇒ 整个老板页挂掉。
 *
 * ## 根因（四层，缺一层都不会炸成那样）
 *
 * 1. `im_gateway_list_statuses` 查的是 `state.im_gateway`（**Rust 托管**的
 *    IM 网关运行时）⇒ 它在 sidecar 的 `NATIVE_ONLY_COMMANDS` 名单里
 *    ⇒ 浏览器形态 gateway **回 503**；
 * 2. `webInvoke()` 对 503 **返回** `{webMode:true, available:false, error}`
 *    哨兵（**不抛错** —— 那是 plan 090 的既有契约，`webModeNoSentinel.test.ts`
 *    的 G3 逐字钉死 ⇒ **不许**改成抛错）；
 * 3. `invoke()` 把哨兵当返回值交给调用方 ⇒ thunk 把它当**数组**返回
 *    ⇒ `action.payload` = 一个**对象**；
 * 4. reducer 里 `for (const status of action.payload)` ⇒ 对象不可迭代
 *    ⇒ `TypeError` ⇒ **老板页挂掉**。
 *
 * ## 这个文件守住的不变式
 *
 * 1. ⭐ **G1** 真链路（fetch 回 503 → 真 `invoke` → 哨兵 → thunk → reducer）
 *    ⇒ thunk 的 payload **必须是数组**，且 dispatch **不许抛**；
 * 2. ⭐ **G2** reducer 层（谁都可以 `dispatch(fulfilled(x))`，RTK **不保证**
 *    payload 与声明的类型一致）⇒ 非数组 payload **不许**把 reducer 弄崩；
 * 3. ⭐ **G3** 单条状态同理：哨兵 ⇒ `null`，**不得**被当成一个「假的状态」落库；
 * 4. ⭐ **G4** 正常路径**不许**被误伤（真数组照常落库）；
 * 5. ⭐ **G5** 源码级：`imGatewaySlice.ts` 里**不得**出现裸迭代
 *    `of action.payload`（⇒ 必须先归一）；
 * 6. ⭐ **G6** 归一函数的语义（哨兵 / undefined / null ⇒ 空；真数据原样）。
 *
 * ── 为什么「读源码」的那条必须先剥注释 ──────────────────────────────────────
 * fix-39 的 M5 变异教训：判据的字面量写在守卫自己的注释里 ⇒ 守卫恒绿、
 * 变异直接漏过（本仓已在同坑踩过 Δ155 / Δ164 ⇒ 这已是第三次）。
 * ⇒ 一律走仓内**已收敛**的唯一实现 `test-utils/stripSourceComments.ts`。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripSourceComments } from '../../test-utils/stripSourceComments';

/** sidecar 的 native-only 命令在浏览器形态下的回执（= `webInvoke` 的 503 产物）。 */
const NATIVE_UNAVAILABLE = {
  webMode: true,
  available: false,
  error: 'Command "im_gateway_list_statuses" requires Tauri native runtime',
} as const;

/** 切到「浏览器形态」（`detectPlatform()` 在 vitest 里只认这个标记）。 */
function setWebMode(on: boolean): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (on) g.__CLAWDAO_FORCE_WEB_MODE__ = '1';
  else delete g.__CLAWDAO_FORCE_WEB_MODE__;
}

/**
 * 拦掉真实网络：按 URL 决定回执。
 * ⚠️ `/api/session` 必须回 200 —— `ensureWebSession()` 靠它建立会话 cookie。
 */
function stubFetch(handler: (url: string) => { status: number; body: unknown }): void {
  globalThis.fetch = vi.fn(async (input: unknown) => {
    const { status, body } = handler(String(input));
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

/**
 * 载入 slice + 建 store。
 * ⭐ `configureStore` 必须**在 `vi.resetModules()` 之后**动态 import ——
 *   否则测试文件顶部那份 RTK 与 slice 里那份是**两个实例** ⇒ 中间件与
 *   reducer 来自不同副本 ⇒ 行为不可预期。
 */
async function loadSliceAndStore() {
  const { configureStore } = await import('@reduxjs/toolkit');
  const mod = await import('../imGatewaySlice');
  const store = configureStore({ reducer: { imGateway: mod.default } });
  return { mod, store };
}

describe('fix-118 · 浏览器形态的 native-only 哨兵不得流进 reducer', () => {
  beforeEach(() => {
    vi.resetModules();
    setWebMode(true);
    stubFetch((url) => {
      if (url.includes('/api/session')) return { status: 200, body: { ok: true } };
      if (url.includes('im_gateway_list_statuses')) {
        return { status: 503, body: { error: 'native only' } };
      }
      if (url.includes('im_gateway_get_status')) {
        return { status: 503, body: { error: 'native only' } };
      }
      return { status: 200, body: {} };
    });
  });

  afterEach(() => {
    setWebMode(false);
  });

  it('⭐⭐⭐ G1 真链路：gateway 回 503 ⇒ payload 必须是数组，且 dispatch 不许抛', async () => {
    const { mod, store } = await loadSliceAndStore();

    const action = await store.dispatch(mod.listGatewayStatuses() as never);

    // ⭐ 哨兵是**对象** ⇒ 未归一时这里是对象（`toEqual([])` 必红）。
    expect(action.payload).toEqual([]);
    expect(store.getState().imGateway.statuses).toEqual({});
  });

  it('⭐⭐ G2 reducer 层：非数组 payload ⇒ 不许把 reducer 弄崩', async () => {
    const { mod, store } = await loadSliceAndStore();

    // RTK 不保证 payload 与声明的类型一致 ⇒ reducer 自己必须扛得住。
    expect(() => {
      store.dispatch(mod.listGatewayStatuses.fulfilled(NATIVE_UNAVAILABLE as never) as never);
    }).not.toThrow();

    expect(store.getState().imGateway.statuses).toEqual({});
  });

  it('⭐⭐ G3 单条状态：哨兵 ⇒ payload 为 null，且不得被当成「假的状态」落库', async () => {
    const { mod, store } = await loadSliceAndStore();

    const action = await store.dispatch(
      mod.getGatewayStatus({ platform: 'wecom' } as never) as never,
    );

    expect(action.payload).toBeNull();
    expect(store.getState().imGateway.statuses).toEqual({});
  });

  it('⭐ G4 正常路径：真数组照常落库（修法不许把好数据也归一成空）', async () => {
    stubFetch((url) => {
      if (url.includes('/api/session')) return { status: 200, body: { ok: true } };
      if (url.includes('im_gateway_list_statuses')) {
        return {
          status: 200,
          body: [{ platform: 'wecom', status: 'running', accountId: 'emp-1' }],
        };
      }
      return { status: 200, body: {} };
    });

    const { mod, store } = await loadSliceAndStore();
    await store.dispatch(mod.listGatewayStatuses() as never);

    expect(store.getState().imGateway.statuses).toEqual({
      'emp-1-wecom': { platform: 'wecom', status: 'running', accountId: 'emp-1' },
    });
  });

  it('⭐⭐ G5 源码级：imGatewaySlice.ts 里不得裸迭代 `of action.payload`', () => {
    // ⭐ 必须先剥注释（fix-39 M5：判据字面量写在注释里 ⇒ 守卫恒绿）。
    const source = stripSourceComments(
      readFileSync(resolve(__dirname, '..', 'imGatewaySlice.ts'), 'utf8'),
    );

    expect(source).not.toMatch(/of\s+action\.payload/);
  });

  it('⭐ G6 归一函数的语义：哨兵 / undefined / null ⇒ 空；真数据原样', async () => {
    const { toDataArray, toDataObject } = await import('@/services/tauri');

    expect(toDataArray(NATIVE_UNAVAILABLE)).toEqual([]);
    expect(toDataArray(undefined)).toEqual([]);
    expect(toDataArray(null)).toEqual([]);
    expect(toDataArray([{ a: 1 }])).toEqual([{ a: 1 }]);

    expect(toDataObject(NATIVE_UNAVAILABLE)).toBeNull();
    expect(toDataObject(null)).toBeNull();
    expect(toDataObject({ a: 1 })).toEqual({ a: 1 });
  });
});
