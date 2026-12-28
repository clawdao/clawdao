/**
 * 「web 模式不许去打 Rust-only 命令」守卫（v1.0.33 / fix-12）
 *
 * ## 为什么需要这个守卫
 *
 * 用户实测（2026-10-21）：sidecar 的 stdout 里反复刷
 *
 *     <-- OPTIONS /api/tauri/aigc_list_instances
 *     --> POST /api/tauri/aigc_list_instances 401
 *
 * 根因：那条请求来自**浏览器标签页**（web 形态，跑在 http://127.0.0.1:6001），
 * 而 `aigc_*` 是 Rust（EasyServerRuntime）专属命令。web 模式下渲染层没有
 * Tauri IPC，只能走 sidecar 的 `/api/tauri/:cmd` 代理，而那条链路今天
 * 既拿不到令牌（401）也桥不到 Rust（plan 076 W0 断链）⇒ 必然失败。
 *
 * ⚠️ 关键点：**光在 sidecar 侧降级不够** —— 请求已经发出去了，
 * sidecar 的日志照样被刷。⇒ 必须在**渲染层**就别发起这个轮询。
 *
 * ## 判据
 *
 * 断言的是「结构」而不是「某一行字符串」：
 *   ① 30 秒的 aigc 全量同步定时器**必须**由 `isTauriMode()` 把关；
 *   ② 启动时的那次 `syncAllInstances` **必须**在 `isTauriMode()` 分支里；
 *   ③ 反向断言：**不存在**「无条件 setInterval 里 dispatch syncAllInstances」
 *      这种写法（它就是刷屏的源头）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../test-utils/stripSourceComments';

// __dirname = src/__tests__ ⇒ 上级是 src
const SRC = join(__dirname, '..');

const app = () => stripSourceComments(readFileSync(join(SRC, 'App.tsx'), 'utf8'));

describe('web 模式不得轮询 Rust-only 的 aigc 能力', () => {
  it('① 30 秒全量同步定时器必须由 isTauriMode() 把关', () => {
    expect(app()).toMatch(/const\s+syncInterval\s*=\s*isTauriMode\(\)\s*\?\s*setInterval\(/);
  });

  it('② 启动时的 syncAllInstances 必须在 isTauriMode() 分支里', () => {
    expect(app()).toMatch(
      /if\s*\(\s*isTauriMode\(\)\s*\)\s*\{[\s\S]{0,600}?syncAllInstances\(\)/,
    );
  });

  it('③ ⭐ 反向断言：每一处 dispatch(syncAllInstances) 前面都必须有 isTauriMode() 把关', () => {
    // ⚠️ 不能用「有没有 setInterval(() => { store.dispatch(syncAllInstances」这种
    // 字符串否定式：三元形式 `isTauriMode() ? setInterval(() => { store.dispatch(
    // syncAllInstances…` 也会被它匹配上（那就成了永远红的假断言）。
    // ⇒ 正确判据是**逐个 dispatch 点**看它前面有没有被 isTauriMode() 把关。
    const src = app();
    const needle = 'store.dispatch(syncAllInstances';
    const positions: number[] = [];
    let from = 0;
    for (;;) {
      const i = src.indexOf(needle, from);
      if (i === -1) break;
      positions.push(i);
      from = i + needle.length;
    }
    expect(positions.length).toBeGreaterThan(0);
    for (const pos of positions) {
      const before = src.slice(Math.max(0, pos - 300), pos);
      expect(
        before.includes('isTauriMode()'),
        `有一处 dispatch(syncAllInstances) 前面 300 字符内没有 isTauriMode() 把关：\n${before.slice(-200)}`,
      ).toBe(true);
    }
  });
});
