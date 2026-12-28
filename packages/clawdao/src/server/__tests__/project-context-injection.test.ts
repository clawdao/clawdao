/**
 * `server/__tests__/project-context-injection.test.ts` —— **项目上下文注入去重**的守卫。
 *
 * ⭐ v1.0.35 / plan 129。
 *
 * ## 用户诉求（2026-11-18）
 *
 * > 「每轮固定注入的项目上下文 ≈ 14 KB/轮，唤醒消息里是不是可以不带上，
 * >   或者带个索引或指针就行吧」
 *
 * 真机取证：8 个最近 CEO 会话里，**每一条 user 消息**都带一份 7–8.2 KB 的
 * 项目上下文注入 ⇒ 占 user 文本 **57.9%** ⇒ 同一份内容在会话里重复了 N 次。
 *
 * ## 本文件守住的四条
 *
 * | # | 守卫 | 为什么 |
 * |---|---|---|
 * | G1 | 首次 ⇒ **全量** | 模型第一轮必须拿到项目文档原文 |
 * | G2 | 同 cwd 后续 ⇒ **指针**（带文件路径） | 省掉重复的 8 KB |
 * | G3 | cwd 变了 ⇒ **全量** | 切应用 ⇒ 新项目文档必须进来 |
 * | G4 | 压缩过了 ⇒ **全量** | 压缩把上文摘要掉 ⇒ 指针会悬空 |
 * | G5 | 指针**保留 `<project cwd=…>` 标签** | web 侧剥离器按它切头 ⇒ 标签变了气泡就漏内容 |
 */

import { describe, expect, test } from 'bun:test';
import {
  buildProjectContextPointer,
  decideProjectContextInjection,
  type ProjectContextState,
} from '../project-context-injection';

const CWD = '/Users/devuser/Documents/projects/Agents/clawdao-livewall-agent';
const DOC = `${CWD}/README.md`;
/**
 * ⭐ 真实体量的全量块（`MAX_FILE_CHARS = 8000` 的文档 + 技能清单 + cwd 规则）。
 *
 * ⚠️ 为什么不用小样本：量具必须**代表真机** —— 一个 77 字符的假文档会让
 * 「指针比全量短」这条判据**恒假**（指针 204 > 假文档 77）⇒ 量具失真。
 */
const FULL = `<project cwd="${CWD}">\n<context from ${DOC}>\n${'项目说明正文。'.repeat(500)}\n</context>\n</project>`;

describe('① G1 —— 首次注入 ⇒ 全量', () => {
  test('⭐ 没有历史状态 ⇒ 全量', () => {
    const d = decideProjectContextInjection({ cwd: CWD, state: undefined, full: FULL, fullDocPath: DOC });
    expect(d.mode).toBe('full');
    expect(d.block).toBe(FULL);
    expect(d.nextState.cwd).toBe(CWD);
    expect(d.nextState.docPath).toBe(DOC);
  });

  test('⭐ 没有 cwd / 没有全量块 ⇒ 不注入（不编内容）', () => {
    expect(decideProjectContextInjection({ cwd: undefined, state: undefined, full: null }).mode).toBe('none');
    expect(decideProjectContextInjection({ cwd: CWD, state: undefined, full: null }).block).toBeNull();
  });
});

describe('② G2 —— 同 cwd 的后续轮 ⇒ 只带指针', () => {
  const first = decideProjectContextInjection({ cwd: CWD, state: undefined, full: FULL, fullDocPath: DOC });

  test('⭐⭐ 第二轮不再重发 8 KB 全文', () => {
    const second = decideProjectContextInjection({
      cwd: CWD,
      state: first.nextState,
      full: FULL,
      fullDocPath: DOC,
    });
    expect(second.mode).toBe('pointer');
    expect(second.block).not.toContain('项目说明正文'); // 原文不再重发
    expect(second.block!.length).toBeLessThan(FULL.length / 10);
  });

  test('⭐ 指针必须写清「原文在哪个文件」⇒ 模型能自己 read 回来', () => {
    const second = decideProjectContextInjection({
      cwd: CWD,
      state: first.nextState,
      full: FULL,
      fullDocPath: DOC,
    });
    expect(second.block).toContain(DOC);
    expect(second.block).toContain('read');
  });

  test('⭐⭐ G5 —— 指针**保留** `<project cwd=…>` / `</project>` 标签（web 剥离器依赖）', () => {
    const second = decideProjectContextInjection({
      cwd: CWD,
      state: first.nextState,
      full: FULL,
      fullDocPath: DOC,
    });
    expect(second.block).toContain(`<project cwd="${CWD}">`);
    expect(second.block).toContain('</project>');
  });
});

describe('③ G3 —— cwd 变了 ⇒ 全量重灌', () => {
  test('⭐ 切应用 ⇒ 回到 full', () => {
    const first = decideProjectContextInjection({ cwd: CWD, state: undefined, full: FULL, fullDocPath: DOC });
    const other = '/tmp/other-app';
    const second = decideProjectContextInjection({
      cwd: other,
      state: first.nextState,
      full: `<project cwd="${other}"></project>`,
      fullDocPath: `${other}/AGENTS.md`,
    });
    expect(second.mode).toBe('full');
    expect(second.nextState.cwd).toBe(other);
  });
});

describe('④ G4 —— 压缩过了 ⇒ 全量重灌（指针不许悬空）', () => {
  test('⭐ stale ⇒ full', () => {
    const stale: ProjectContextState = { cwd: CWD, docPath: DOC, stale: true };
    const d = decideProjectContextInjection({ cwd: CWD, state: stale, full: FULL, fullDocPath: DOC });
    expect(d.mode).toBe('full');
    expect(d.block).toBe(FULL);
    expect(d.nextState.stale).toBeUndefined();
  });

  test('⭐ 没压缩 ⇒ 仍是 pointer（别把去重关掉）', () => {
    const state: ProjectContextState = { cwd: CWD, docPath: DOC };
    const d = decideProjectContextInjection({ cwd: CWD, state, full: FULL, fullDocPath: DOC });
    expect(d.mode).toBe('pointer');
  });
});

describe('⑤ G5 —— 指针文案的兜底（不知道文档路径时也不许编）', () => {
  test('⭐ 没有 docPath ⇒ 说「未变化」，不编路径', () => {
    const p = buildProjectContextPointer(CWD);
    expect(p).toContain('<project cwd=');
    expect(p).toContain('未变化');
    expect(p).not.toContain('/README.md');
  });
});
