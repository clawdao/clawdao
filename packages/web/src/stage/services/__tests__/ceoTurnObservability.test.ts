/**
 * ceoTurnObservability.test.ts — 排障可观测性（plan 053 §3.10 · fix-39 修正口径）
 *
 * ⚠️ 这条测试的由来：本次事故（CEO 只写说明书不干活）排查时，
 * 日志里**完全没有「这一轮到底动手了吗」的信号** ——
 * 只能读 `~/.clawdao/logs/` + 导 `clawdao.db` + 猜提示词才反推出来。
 * 而 `toolsCount` 那个字段记的是 `UNUSED_LEGACY_FIELD`（恒 0），
 * 长得却像个真实工具数，**主动误导**了排查。
 *
 * ⇒ 可观测性不是"锦上添花"，它是**下次同类问题能否被快速定位的前提**。
 * 守卫钉的是「这些信号不许消失」。
 *
 * ⭐⭐ **v1.0.33 / fix-39：量具口径修正**
 *
 * 旧日志数的是「**`<<tasks>>` 标签条数**」⇒ 那是被退役的那条链路
 * ⇒ **量的不是真正执行的那份**（同款病：fix-30 的「量具必须量真正发出去的那份」）。
 *
 * 新日志数的是「**`dispatch_to_employee` 的真实调用次数**」
 * ⇒ 量的就是**真正执行**的那条链路（sidecar 原生派工）。
 *
 * ⚠️ 因此「派给了谁」这个信号**从前端迁到了侧写侧**
 *   （前端不再知道派给了谁 —— 派工是 sidecar 执行的）。
 *   ⇒ 那部分断言迁到 `packages/clawdao/src/server/__tests__/fix39-single-dispatch-chain.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import { findSidecarRouteSource } from '../../../__tests__/helpers/find-sidecar-route-source';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CHAT = readFileSync(
  resolve(__dirname, '../ceo-chat-service.ts'),
  'utf-8',
);
// ⭐⭐ 按**契约**找侧车实现（不认文件位置）⇒ 侧车搬家时守卫不用改。
const SIDECAR_ALL = findSidecarRouteSource("app.post('/api/employee/:id/prompt'").src;

describe('plan 053 §3.10 · 每轮「动手了吗」可观测', () => {
  it('① ⭐⭐ 每轮必须输出一条结构化的本轮结果', () => {
    // ⭐ fix-39：口径从「标签条数」改成「**真派工次数**」
    expect(CHAT).toMatch(/\[ceo-turn\] dispatch=/);
    expect(CHAT).toMatch(/toolCalls=/);
  });

  it('② ⭐⭐⭐ 退化信号必须显式报警（0 派工 + 0 工具）', () => {
    // ⭐ 这条是本节的核心价值：用户要「动手做」的事却只拿到文本时，
    //   日志里必须自己跳出来，而不是等人来猜。
    expect(CHAT).toMatch(/NO_ACTION/);
    expect(CHAT).toMatch(/退化信号/);
  });

  it('③ ⭐⭐ 必须统计本轮真实工具调用数（**按工具名分类**，来自 tool_event 流）', () => {
    // ⭐ fix-39：从「一个总数」升级为「按工具名分类」——
    //   否则回答不了「这轮**派工了几次**」这个唯一重要的问题。
    expect(CHAT).toMatch(/toolCallCounts/);
    expect(CHAT).toMatch(/toolCallCounts\[name\]/);
  });

  it('④ ⭐⭐⭐ 「派给了谁」的可观测性必须仍在（**侧写侧**），不许凭空消失', () => {
    // ⚠️ fix-39：这条能力**没消失**，是**换地方了** ——
    //   派工由 sidecar 执行 ⇒ 「派给了谁」只有 sidecar 知道。
    //   ⇒ 前端那套 `assignees=` / `fallbackAssignees=`（来自 `<<tasks>>` 标签）随链路退役，
    //     但**侧写侧**的 `recordDispatch(sessionKey, employeeId, …)` 必须还在。
    //   ⇒ 详细断言在侧写守卫里；这里只钉住「前端不该再假装自己知道」。
    expect(CHAT).not.toMatch(/assignees=/);
    expect(CHAT).not.toMatch(/fallbackAssignees=/);
  });

  it('⑤ ⭐⭐⭐ launcher 不得再打 toolsCount（那是 UNUSED_LEGACY_FIELD，恒 0 且误导）', () => {
    // ⚠️ 判据是「**这个字段名**不许回来」，不是「日志里没有 0」——
    //   有人可能正当地在别处需要打工具数，所以只钉这个误导性的名字。
    expect(SIDECAR_ALL, 'toolsCount 复活了 ⇒ 又会恒为 0 地误导排障')
      .not.toMatch(/toolsCount:/);
    // 且必须留下「为什么删」的说明，避免下一个人觉得需要就加回来
    expect(SIDECAR_ALL).toMatch(/UNUSED_LEGACY_FIELD/);
    expect(SIDECAR_ALL).toMatch(/activeToolNames/);
  });

  it('⑥ ⭐⭐ 退役标签的残留必须被计入日志（模型还在吐旧标签 = 提示词没改干净）', () => {
    // ⚠️ fix-39：模型仍可能输出旧的派工标签（历史上下文 / 肌肉记忆）。
    //   标签被**无条件剥除**（不裸露给用户），但「剥了几次」必须可观测 ——
    //   否则「提示词里还藏着旧机制」这件事永远没人知道。
    expect(CHAT).toMatch(/retiredTags=/);
    expect(CHAT).toMatch(/retiredTagCounts/);
  });
});
