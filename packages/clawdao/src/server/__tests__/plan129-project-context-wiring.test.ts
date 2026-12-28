/**
 * `server/__tests__/plan129-project-context-wiring.test.ts` ——
 * **项目上下文去重的「接线断言」**。
 *
 * ⭐ v1.0.35 / plan 129。
 *
 * ## 为什么需要「接线层」的守卫（fix-39 M5 的教训）
 *
 * `project-context-injection.test.ts` 测的是**纯函数** ⇒ 它证明
 * 「判据本身是对的」⇒ 但**证明不了**「`pi-runtime` 真的用了它」。
 *
 * ⭐ 本仓已踩过同款坑：fix-42 M8 ——「只测纯函数就宣称守卫有效」。
 * ⇒ 这里钉的是**接线**：
 *
 * | # | 守卫 | 断言 |
 * |---|---|---|
 * | G1 | 注入**必须**经过判据 | `pi-runtime` 调 `decideProjectContextInjection`，且**不**直接把 `loadProjectContext` 的结果拼进 prompt |
 * | G2 | ⭐ **cwd 边界规则每轮都带** | `buildCwdRule` 的结果仍在每轮的注入块里（**安全约束不许被指针化**） |
 * | G3 | 压缩 ⇒ 标记需重灌 | `compaction_end` 分支必须置 `stale`（否则压缩后指针悬空 ⇒ 模型丢项目文档） |
 *
 * ⚠️ 读源码的守卫一律**先剥注释**再匹配（本仓已踩同款坑 3 次）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from './helpers/strip-comments';

const PI_RUNTIME = join(import.meta.dir, '..', 'pi-runtime.ts');
const src = stripComments(readFileSync(PI_RUNTIME, 'utf-8'));

describe('① G1 —— 注入路径**必须**经过判据（不许直接拼全文）', () => {
  test('⭐ pi-runtime 调用了 decideProjectContextInjection', () => {
    expect(src).toContain('decideProjectContextInjection');
  });

  test('⭐⭐ 注入块来自判据的 `block`，**不是** `loadProjectContext` 的直出', () => {
    // ⭐ 变异目标：把 `projectDecision.block` 改回 `projectContext`（= 旧行为）
    //   ⇒ 本条必须红。
    expect(src).toContain('projectDecision.block');
    // 旧写法（`loadProjectContext` 的返回值直接进 prompt）必须**不在**。
    expect(src).not.toMatch(/enhancedPrompt\s*=\s*`\$\{projectContext\}/);
  });
});

describe('② G2 —— ⭐ cwd 边界规则每轮都带（安全约束不许被指针化）', () => {
  test('⭐⭐ buildCwdRule 的结果仍在每轮的注入块里', () => {
    expect(src).toContain('buildCwdRule(req.cwd)');
    // ⭐ 变异目标：把 `cwdRule` 从 projectBlock 里去掉
    //   ⇒ 本条必须红（否则「拒绝 cwd 外写入」这条安全规则会丢）。
    expect(src).toMatch(/\[projectDecision\.block,\s*cwdRule\]/);
  });
});

describe('③ G3 —— 压缩 ⇒ 标记「需重灌」（指针不许悬空）', () => {
  test('⭐⭐ compaction_end 分支必须置 stale', () => {
    expect(src).toContain('compaction_end');
    expect(src).toMatch(/stale:\s*true/);
  });
});
