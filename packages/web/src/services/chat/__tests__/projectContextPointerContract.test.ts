/**
 * `services/chat/__tests__/projectContextPointerContract.test.ts` ——
 * **「项目上下文指针」的跨端契约**守卫。
 *
 * ⭐ v1.0.35 / plan 129。
 *
 * ## 这条守卫守的是什么
 *
 * v1.0.35 起，项目上下文**每轮只注入一次**（首轮全量，之后只带指针）
 * ⇒ 指针块是 sidecar 与 web 之间的**磁盘格式契约**：
 *
 * - sidecar 产出 `<project cwd="…">…</project>` 形态的指针；
 * - web 的 `stripHeadInjectedBlocks` 按**同一对标签**切头
 *   ⇒ **标签一改，用户气泡里就会漏出注入内容**（历史 bug 同款）。
 *
 * ⚠️ 这个契约**跨仓**（sidecar 生产 / web 剥离）⇒ 只能在**一个**测试里同时断言两端
 * ⇒ 本文件就是那个测试（web 侧有 `@clawdao/clawdao` 的 alias ⇒ 能直接 import 生产端）。
 *
 * ## 为什么值得单独一个文件
 *
 * `injectedBlocks.test.ts` 已经 269 行；而且本文件断言的是**跨包**关系
 * （生产端 → 消费端），与那个文件的「剥离器自身行为」是两件事。
 */

import { describe, it, expect } from 'vitest';
import {
  buildProjectContextPointer,
  decideProjectContextInjection,
} from '@clawdao/clawdao/server/project-context-injection';
import { stripHeadInjectedBlocks, stripAllInjectedBlocks } from '../injectedBlocks';

const CWD = '/Users/devuser/Documents/projects/Apps/livewall';
const DOC = `${CWD}/README.md`;
const USER_TEXT = '帮我把直播间的节奏调一下';

describe('⭐⭐ 生产端 → 消费端（跨包契约）', () => {
  it('⭐⭐⭐ sidecar 产的指针块 ⇒ web 剥离器**必须能剥干净**（只留用户原话）', () => {
    const pointer = buildProjectContextPointer(CWD, DOC);
    const message = `${pointer}\n\n## 项目目录规则（v1.0.24-pi+ U9 — 必读）\n- 当前会话的 cwd 是：\`${CWD}\`\n\n${USER_TEXT}`;

    const out = stripAllInjectedBlocks(message);
    expect(out).toBe(USER_TEXT);
    expect(out).not.toContain('<project cwd=');
    expect(out).not.toContain('项目目录规则');
  });

  it('⭐⭐ 全量块与指针块**都能剥**（⇒ 生产端换形态不会破坏 UI）', () => {
    const full = `<project cwd="${CWD}">\n<context from ${DOC}>\n项目正文\n</context>\n</project>`;
    const pointer = buildProjectContextPointer(CWD, DOC);
    for (const block of [full, pointer]) {
      const out = stripHeadInjectedBlocks(`${block}\n\n${USER_TEXT}`);
      expect(out).toBe(USER_TEXT);
    }
  });

  it('⭐⭐ 指针里必须带**文件路径**（模型要能自己 read 回来）', () => {
    const pointer = buildProjectContextPointer(CWD, DOC);
    expect(pointer).toContain(DOC);
    expect(pointer).toContain('read');
  });

  it('⭐⭐ 首轮全量 ⇒ 次轮指针 ⇒ 指针块**远小于**全量块', () => {
    const full = `<project cwd="${CWD}">\n<context from ${DOC}>\n${'正文。'.repeat(1000)}\n</context>\n</project>`;
    const first = decideProjectContextInjection({ cwd: CWD, state: undefined, full, fullDocPath: DOC });
    const second = decideProjectContextInjection({
      cwd: CWD,
      state: first.nextState,
      full,
      fullDocPath: DOC,
    });
    expect(first.mode).toBe('full');
    expect(second.mode).toBe('pointer');
    expect(second.block!.length).toBeLessThan(first.block!.length / 10);
  });
});
