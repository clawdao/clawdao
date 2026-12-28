/**
 * lifecycle/window-close.ts — 首启向导的「直接关闭」旁路（v1.0.32 fix-06）。
 *
 * ## 为什么要测这个
 *
 * 真实故障链（2026-10-14 用户报「点右上角 X 没反应」）：
 *
 *   Rust `lib.rs` on_window_event
 *     → api.prevent_close()                    // OS 关闭被拦下
 *     → emit("app://close-requested")
 *   window-close.ts handleCloseRequest()
 *     → 无条件 dispatch closeConfirmation.request()   // plan 062 W1.1.4
 *   <CloseConfirmationDialog />               // ❌ 只挂在 App.tsx 主壳层
 *                                             //    showOnboarding 是早返回分支
 *     → 没人渲染 → 没人回答 confirm_close_window → 窗口永远关不掉
 *
 * 两处修复：
 *   1. App.tsx 向导分支补挂弹窗（兜底，属于 App.tsx 的组件树改动，
 *      这里用静态断言守住，别让它被"清理"掉）。
 *   2. window-close.ts 加 `setOnboardingCloseBypass` —— 首启期间没有
 *      任何 chat task / cron / 员工循环在跑，确认框要保护的东西为空，
 *      弹框纯属噪音，直接放行。本文件测的就是这条路径。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ⚠ vi.mock 的工厂会被**提升**到文件顶部，所以它内部不能引用普通顶层
// const（TDZ：Cannot access 'x' before initialization）。必须用 vi.hoisted。
const { invokeMock, dispatchMock, listeners } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  dispatchMock: vi.fn(),
  listeners: [] as Array<() => void>,
}));

// ⭐ plan 090 W4：事件面收敛到 `services/tauri` ⇒ stubs 挂在**抽象层**上
// （组件已经 import 不到 `@tauri-apps/api/event` 了）。
vi.mock('../../services/tauri', () => ({
  invoke: (...args: unknown[]) => invokeMock(...(args as [])),
  listen: vi.fn(async (_name: string, cb: () => void) => {
    listeners.push(cb);
    return () => {
      const i = listeners.indexOf(cb);
      if (i >= 0) listeners.splice(i, 1);
    };
  }),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
}));

vi.mock('../../store', () => ({
  store: { dispatch: (...args: unknown[]) => dispatchMock(...(args as [])) },
}));

vi.mock('../../services/chat/chatTaskRegistry', () => ({
  chatTaskRegistry: { activeCount: () => 0, listActiveSessions: () => [], abort: vi.fn() },
}));

import {
  installCloseHandler,
  setOnboardingCloseBypass,
  isOnboardingCloseBypass,
} from '../window-close';

function fireCloseRequested() {
  for (const cb of listeners) cb();
  // handleCloseRequest 是 async（内部 await invoke），给一个微任务 +
  // 一轮宏任务让它落地。
  return new Promise((r) => setTimeout(r, 0));
}

describe('window-close — 首启向导旁路（fix-06）', () => {
  beforeEach(() => {
    listeners.length = 0;
    dispatchMock.mockClear();
    invokeMock.mockClear();
    setOnboardingCloseBypass(false);
  });

  it('旁路关闭时：直接 confirm_close_window(allow=true)，不派发确认状态', async () => {
    await installCloseHandler();
    setOnboardingCloseBypass(true);
    expect(isOnboardingCloseBypass()).toBe(true);

    await fireCloseRequested();

    // 关键：没有 dispatch → 没有「等待回答」状态 → 不会卡住
    expect(dispatchMock).not.toHaveBeenCalled();
    // 关键：直接放行关闭
    expect(invokeMock).toHaveBeenCalledWith('confirm_close_window', {
      args: { allow: true, stopTasks: false },
    });
  });

  it('非旁路时：仍然无条件派发确认状态（plan 062 行为不变）', async () => {
    await installCloseHandler();
    setOnboardingCloseBypass(false);

    await fireCloseRequested();

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('开关可以来回切（向导完成 → 退出后恢复确认框）', async () => {
    await installCloseHandler();

    setOnboardingCloseBypass(true);
    await fireCloseRequested();
    expect(invokeMock).toHaveBeenCalledTimes(1);

    setOnboardingCloseBypass(false);
    invokeMock.mockClear();
    await fireCloseRequested();

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe('App.tsx 向导分支必须挂关闭确认弹窗（fix-06 回归守卫）', () => {
  it('showOnboarding 的早返回分支里有 <CloseConfirmationDialog />', async () => {
    // 这条用静态文本断言而不是渲染整个 <App/>（后者要拉起几百个依赖，
    // 且大量依赖 Tauri / Redux 运行时，代价与收益不成比例）。
    //
    // 之所以值得守：它挡住的是一次**静默回归** —— 弹窗从向导分支里被
    // "清理"掉不会有任何编译错误或测试失败，只在用户点 X 时复现成
    // "窗口彻底关不掉"。
    const fs = await import('node:fs');
    const path = await import('node:path');
    const appPath = path.resolve(__dirname, '../../App.tsx');
    // ⚠ App.tsx 是 CRLF。`indexOf('\n\n')` 在 CRLF 文件上**永远匹配不到**
    // （实际字节是 `\r\n\r\n`），必须先归一化行尾 —— 仓库里已经因为同类
    // 问题栽过两次（断言前剥注释时忘了 `split(/\r?\n/)`）。
    const src = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');

    // 定位 showOnboarding 的早返回分支
    const branchIdx = src.indexOf('if (showOnboarding)');
    expect(branchIdx).toBeGreaterThan(-1);

    // 该分支的 return ... ); 边界
    const endIdx = src.indexOf('  }\n\n  return (', branchIdx);
    expect(endIdx).toBeGreaterThan(branchIdx);

    const branch = src.slice(branchIdx, endIdx);
    expect(branch).toContain('<CloseConfirmationDialog />');
    expect(branch).toContain('<OnboardingWizard');
  });

  it('主壳层仍然保留那份弹窗（不是把主壳层那份搬走了）', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../../App.tsx'), 'utf8').replace(/\r\n/g, '\n');
    const occurrences = src.split('<CloseConfirmationDialog />').length - 1;
    // ⭐ v1.0.33 fix-33：基线仍是 3 —— 但**第三条换了身份**：
    //   原来是「本地服务未就绪」早返回分支（fix-29），
    //   现在是「**启动闸门**」早返回分支（服务没起来时只显示欢迎加载页）。
    // ⇒ 守卫的**意图不变**（每条早返回分支都得挂弹窗，否则 Rust 侧
    //   无条件 prevent_close() 拦下的关闭没人回答 ⇒ 「点 X 完全没反应」）。
    //   ⇒ 这条断言现在守的是「**三条**早返回分支 + 主壳层都在挂」。
    expect(occurrences).toBe(3);
  });

  it('showOnboarding 变化时同步旁路开关（effect 必须在早返回之前）', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../../App.tsx'), 'utf8').replace(/\r\n/g, '\n');

    // ⚠️ v1.0.33 fix-33：字面量从 `setOnboardingCloseBypass(showOnboarding)`
    //   变成了 `setOnboardingCloseBypass(showOnboarding || !bootComplete)`
    //   （两个状态合并成一个真相源 —— 否则两个 effect 各自复位会互相踩）。
    //   ⇒ 守卫盯的是**前缀 + 位置**，不是完整字面量。
    const effectIdx = src.indexOf('setOnboardingCloseBypass(showOnboarding');
    const branchIdx = src.indexOf('if (showOnboarding)');
    expect(effectIdx).toBeGreaterThan(-1);
    expect(branchIdx).toBeGreaterThan(-1);
    // Hooks 规则：effect 必须写在 return 之前，否则 React 直接报错。
    expect(effectIdx).toBeLessThan(branchIdx);
  });
});