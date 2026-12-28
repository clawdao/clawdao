/**
 * ⭐⭐ onboarding/firstRunGate —— **App.tsx 接线**的静态守卫（v1.0.33 fix-29）。
 *
 * ## 为什么这里还要有静态守卫（行为级守卫管不到的部分）
 *
 * `firstRunGate.test.ts` 守的是**判定语义**（失败 ≠ 空）。
 * 但「判定被接对了」是**接线**问题，只有 App.tsx 知道：
 *
 * - 判定**只有一处**（不许散落在别处再判一次空）；
 * - 弹向导的**唯一**入口是 `kind === 'onboarding'`；
 * - 「服务没起来」时**绝不弹向导**、也**不再显示独立错误页**（fix-33）；
 * - 拉组织**必须 unwrap**（不 unwrap ⇒ rejected 也会 resolve ⇒ 回到旧 bug）。
 *
 * 这些断言用「读源码文本」的方式做（App.tsx 有几百个依赖，渲染它不现实）——
 * 这是本仓既有的做法（`lifecycle/__tests__/window-close.onboarding-bypass.test.ts`）。
 *
 * ⚠️ **静态扫描前必须先剥注释**（本仓纪律，plan 070 W0）：
 *   源码注释里大量解释「旧实现怎么错的」，那些字面量会被 grep 数进去 ⇒ 计数失真。
 *   ⇒ 复用**共享**的 stripComments（sidecar 侧那份，web 通过 alias 引同一份，
 *      **不做第二份副本**）。
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { stripComments } from '@clawdao/clawdao/server/__tests__/helpers/strip-comments';

const appPath = path.resolve(__dirname, '../../App.tsx');

/** 读 App.tsx 并剥掉注释（保留行数语义）。 */
function readAppCode(): string {
  const src = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');
  return stripComments(src);
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('App.tsx 首启判定接线（v1.0.33 fix-29）', () => {
  // ── W1 ────────────────────────────────────────────────────────────
  it('W1 ⭐⭐ 弹向导的入口**只有一处** `setShowOnboarding(true)`', () => {
    const code = readAppCode();
    expect(countOf(code, 'setShowOnboarding(true)')).toBe(1);
  });

  it('W1b ⭐⭐ 那一处必须落在 `kind === \'onboarding\'` 分支里', () => {
    const code = readAppCode();
    const setTrue = code.indexOf('setShowOnboarding(true)');
    expect(setTrue).toBeGreaterThan(-1);

    // 往上找最近的 `decision.kind === 'onboarding'`
    const branch = code.lastIndexOf("decision.kind === 'onboarding'", setTrue);
    expect(branch).toBeGreaterThan(-1);
    // 中间不许夹着别的分支（否则 setShowOnboarding(true) 可能挂在别的 if 上）
    const between = code.slice(branch, setTrue);
    expect(between).not.toContain('else if');
  });

  // ── W2 ────────────────────────────────────────────────────────────
  it('W2 ⭐⭐ 判定必须走 firstRunGate（不许 App.tsx 自己判空）', () => {
    const code = readAppCode();
    expect(code).toContain('probeFirstRun(');
    // ⭐ 旧实现的那行判空必须消失（判空是 firstRunGate 的职责）
    expect(code).not.toContain('orgs.length === 0');
  });

  // ── W3 ────────────────────────────────────────────────────────────
  it('W3 ⭐⭐ 「本地服务未就绪」**独立错误页**已取消（v1.0.33 fix-33）', () => {
    const code = readAppCode();
    // ⭐ fix-33：那块页面被**启动闸门**取代了 ——
    //   服务没起来时只显示欢迎加载页，等到了再放行。
    expect(code).not.toContain('FirstRunServicePanel');
    expect(code).not.toContain('firstRunError');
    // 闸门分支必须在（而且排在向导分支之前）
    const gate = code.indexOf('if (!bootReady)');
    const wizard = code.indexOf('if (showOnboarding)');
    expect(gate).toBeGreaterThan(-1);
    expect(wizard).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(wizard);
  });

  // ── W4 ────────────────────────────────────────────────────────────
  it('W4 ⭐⭐ 拉组织**必须 unwrap**（不 unwrap ⇒ rejected 也 resolve ⇒ 回到旧 bug）', () => {
    const code = readAppCode();
    expect(code).toContain('fetchOrganizations()).unwrap()');
  });

  // ── W5 ────────────────────────────────────────────────────────────
  it('W5 ⭐ 判定期要问本地服务状态，且**必须走原生通道**', () => {
    const code = readAppCode();
    // ⚠️ v1.0.33 fix-33：`ensureGateway()` 内部问的是 `gateway_status`
    //   ⇒ 路由表把它改道成 HTTP ⇒ **服务没起来时必然抛错**
    //   ⇒ 「等 15s」其实一次都没跑满。
    // ⇒ 现在问的是 Rust 内存里的真状态（原生 IPC）。
    expect(code).not.toContain('ensureGateway()');
    expect(code).toContain("invokeNative<{ status?: string }>('gateway_get_status')");
    // ⚠️ 浏览器形态必须跳过等待（那边没有原生 IPC）
    expect(code).toContain('if (!isTauriMode()) return true;');
  });

  // ── W6 ────────────────────────────────────────────────────────────
  it('W6 ⭐⭐ 启动闸门必须用**原生 IPC**问状态 / 拉起（不许走 HTTP）', () => {
    const code = readAppCode();
    expect(code).toContain("'gateway_get_status'");
    expect(code).toContain("'gateway_restart'");
    // ⭐ 闸门逻辑本身在 onboarding/serviceGate.ts（纯函数 + DI ⇒ 可单测）
    expect(code).toContain('waitForLocalService(');
  });

  // ── W7 ────────────────────────────────────────────────────────────
  it('W7 ⭐⭐ 欢迎加载页的放行条件必须**包含服务就绪**', () => {
    const code = readAppCode();
    // bootComplete = isReady && (serviceReady && firstRunResolved)
    expect(code).toContain('const bootReady = serviceReady && firstRunResolved;');
    expect(code).toContain('const bootComplete = isReady && bootReady;');
    // splash 的可见性由它决定（不是 isReady）
    expect(code).toContain('visible={!bootComplete}');
  });
});
