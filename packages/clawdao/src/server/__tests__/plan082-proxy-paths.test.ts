/**
 * __tests__/plan082-proxy-paths.test.ts —— v1.0.34 / plan 082 / W3
 *
 * 盯的是「**代理白名单**」这份**跨语言**的契约：
 *
 *   sidecar 的 `isAllowedProxyPath()`（TS） ⟷ Rust 的 `is_allowed_proxy_path()`（Rust）
 *
 * ⚠️ 为什么必须有一份守卫：这两个函数是**手抄的镜像**
 *   （Rust 侧那份的注释里就写着「逐字镜像 ⇒ 改一边必须改另一边」）
 *   ⇒ 手抄的东西**没有编译器兜底** ⇒ 改了一边忘了另一边，
 *   症状是「桌面端回填 404 / 老桌面端 IPC 报 path not allowed」，
 *   而且**极难**联想到白名单。
 *
 * ⇒ 本守卫把两边的**路径字面量抠出来比对** ⇒ 漂移立刻红。
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5），详见 `helpers/strip-comments.ts`。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isAllowedProxyPath } from '../commands/gateway';
import { stripComments } from './helpers/strip-comments';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..', '..', '..');
const TS_SRC = join(HERE, '..', 'commands', 'gateway.ts');
const RUST_SRC = join(
  REPO_ROOT,
  'apps', 'desktop', 'src-tauri', 'src', 'commands', 'gateway.rs',
);

/** 抠出某个函数体里的 `'/api/...'` 字面量（去重、排序）。 */
function apiPathLiterals(src: string, fnStartNeedle: string): string[] {
  const start = src.indexOf(fnStartNeedle);
  expect(start, `找不到函数：${fnStartNeedle}`).toBeGreaterThan(-1);
  const rest = src.slice(start);
  const end = rest.indexOf('\n}');
  expect(end, `函数体没有正常结束：${fnStartNeedle}`).toBeGreaterThan(-1);
  const body = rest.slice(0, end);
  const out = new Set<string>();
  for (const m of body.matchAll(/['"](\/api\/[^'"]*)['"]/g)) {
    out.add(m[1]);
  }
  return [...out].sort();
}

describe('G3 —— 代理白名单覆盖**五条**阻塞型路径', () => {
  test('审批决定', () => {
    expect(isAllowedProxyPath('/api/approval/abc-123')).toBe(true);
  });

  test('用户答案', () => {
    expect(isAllowedProxyPath('/api/ask-user-question/answer')).toBe(true);
  });

  test('用户的「停止」', () => {
    expect(isAllowedProxyPath('/api/cancel')).toBe(true);
  });

  test('⭐ 桌面命令回填（建员工 / 装应用）—— 阻塞 30s / 5 分钟', () => {
    expect(isAllowedProxyPath('/api/desktop-command/result')).toBe(true);
  });

  test('白名单是**精确匹配**（不是前缀）⇒ 不会变成 confused deputy', () => {
    expect(isAllowedProxyPath('/api/desktop-command/result/extra')).toBe(false);
    expect(isAllowedProxyPath('/api/desktop-command/')).toBe(false);
    expect(isAllowedProxyPath('/api/cancel/extra')).toBe(false);
    expect(isAllowedProxyPath('/api/ask-user-question/answer/extra')).toBe(false);
  });

  test('审批白名单排除静态兄弟路由与畸形 id', () => {
    expect(isAllowedProxyPath('/api/approval/gate')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a/b')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a?b')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a#b')).toBe(false);
  });

  test('其它路径一律拒绝', () => {
    expect(isAllowedProxyPath('/api/employee/ceo/prompt')).toBe(false);
    expect(isAllowedProxyPath('')).toBe(false);
  });
});

describe('G3b —— Rust 侧那份**逐字镜像**不得漂移', () => {
  const ts = stripComments(readFileSync(TS_SRC, 'utf-8'));
  const rust = stripComments(readFileSync(RUST_SRC, 'utf-8'));

  test('两侧的 `/api/...` 字面量集合**完全一致**', () => {
    const tsPaths = apiPathLiterals(ts, 'export function isAllowedProxyPath(');
    const rustPaths = apiPathLiterals(rust, 'pub fn is_allowed_proxy_path(');
    // ⚠️ 不写死历史条数（仓库量具纪律）：新增白名单路径会改变数量，
    //   写死 ⇒ 每次合法新增都要改守卫 ⇒ 守卫从「防漂移」退化成「阻碍变更」。
    //   改为钉「不变量」：非空 + 已知承重路径在内 + 两侧集合相等。
    expect(tsPaths.length,
      'TS 侧白名单字面量抠不出来 ⇒ 扫描器坏了（下面的比对会变成空断言）',
    ).toBeGreaterThan(0);
    expect(tsPaths).toContain('/api/ask-user-question/answer');
    expect(rustPaths).toEqual(tsPaths);
  });

  test('⚠️ 自证：Rust 侧**确实存在**这个函数（换实现时要一起改守卫）', () => {
    expect(rust).toContain('pub fn is_allowed_proxy_path(');
  });

  test('⚠️ 自证：剥注释**真的**生效（Rust 侧注释里也提到过这些路径）', () => {
    const raw = readFileSync(RUST_SRC, 'utf-8');
    // 未剥的原文里注释提到过 `/api/approval/` ⇒ 若剥注释坏了，
    // 上面的比对可能是**命中注释**的假绿。
    expect(raw).toContain('/api/approval/');
  });
});

describe('G3c —— Rust 侧那份 `gateway_prompt` 白名单镜像也不得漂移', () => {
  const ts = stripComments(readFileSync(TS_SRC, 'utf-8'));
  const rust = stripComments(readFileSync(RUST_SRC, 'utf-8'));

  test('两侧的 `/api/...` 字面量集合**完全一致**', () => {
    const tsPaths = apiPathLiterals(ts, 'function isAllowedPromptPath(');
    const rustPaths = apiPathLiterals(rust, 'pub fn is_allowed_prompt_path(');
    expect(tsPaths, 'TS 侧的 prompt 白名单字面量抠不出来 ⇒ 扫描器坏了').toHaveLength(1);
    expect(rustPaths).toEqual(tsPaths);
  });

  test('⚠️ 自证：两侧的函数**都在**（换实现时要一起改守卫）', () => {
    expect(ts).toContain('function isAllowedPromptPath(');
    expect(rust).toContain('pub fn is_allowed_prompt_path(');
  });
});
