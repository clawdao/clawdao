/**
 * ceoSessionTitle.test.ts — v1.0.33 / fix-36 守卫
 *
 * ⭐⭐⭐ 这次报障的现象：「会话重命名按钮没有响应」。
 *
 * ── 真机取证（用户截图 + 源码逐行对照）───────────────────────────────
 *   用户点「重命名」→ 输入新名字 → Enter ⇒ **列表里的字一点没变**。
 *   根因不在点击、不在 reducer（`renameSession` 确实把 `title` 改了），
 *   而在**展示名这一层**：
 *
 *     `deriveCeoTitle()` 的优先级链把 `session.title`（用户改的名字）
 *     放在**最后**兜底，而「首条用户消息」排在**前面**
 *     ⇒ 只要会话有消息（几乎所有真实会话都有），用户改的名字
 *       **必被盖掉** ⇒ 看起来就是「按钮完全没反应」。
 *
 *   ⭐ 而这条链是「有注释、无实现」的：注释写的是
 *     「1. explicit `session.title` (user-renamed …) wins verbatim」
 *     —— 代码与注释**相反**。这类漂移只有行为级断言才抓得住。
 *
 * ── 这个文件守什么 ────────────────────────────────────────────────────
 *   G1 用户手动起的名（`customTitle`）**必须**赢过派生名 —— 本次事故本体。
 *   G2 没有手动名时，展示名仍按「首条用户消息 → 首条 CEO 消息」派生
 *      （v1.0.32 的行为**不许**被本次修复带崩）。
 *   G3 空会话仍显示建会话时播种的「新会话 MM/DD HH:MM」。
 *   G4 磁盘恢复回来的名字（`customTitle` = `row.name`）**必须**赢。
 *   G5 sidecar 注入的 project-context 不能进标题。
 */
import { describe, expect, it } from 'vitest';

import { deriveCeoTitle } from '../ceoSessionTitle';
import type { CeoChatSession } from '../../../store/slices/ceoChat.slice';

function session(partial: Partial<CeoChatSession> = {}): CeoChatSession {
  return {
    id: 'ceo-1',
    title: '',
    createdAt: '2026-10-28T00:00:00.000Z',
    updatedAt: '2026-10-28T00:00:00.000Z',
    messages: [],
    ...partial,
  } as CeoChatSession;
}

describe('CEO 会话展示名（deriveCeoTitle）— v1.0.33 / fix-36', () => {
  it('G1 ⭐⭐⭐ 用户手动起的名赢过派生名（本次事故本体）', () => {
    const s = session({
      title: '我的新名字',
      customTitle: '我的新名字',
      messages: [
        { id: 'm1', role: 'user', content: '帮我看下这个报错' },
        { id: 'm2', role: 'ceo', content: '好的，我来看' },
      ] as any,
    });
    expect(deriveCeoTitle(s)).toBe('我的新名字');
  });

  it('G1b 手动名赢过派生名 —— 即便 `title` 仍是旧的占位串', () => {
    // 复刻「改名写进了 customTitle，但 title 还留着建会话时的占位」这形态。
    const s = session({
      title: '新会话 10/28 09:23',
      customTitle: '发布会预演',
      messages: [{ id: 'm1', role: 'user', content: '帮我把计划梳理一下' }] as any,
    });
    expect(deriveCeoTitle(s)).toBe('发布会预演');
  });

  it('G2 没有手动名时，仍按首条用户消息派生（v1.0.32 行为不许回归）', () => {
    const s = session({
      title: '新会话 10/28 09:23',
      messages: [{ id: 'm1', role: 'user', content: '帮我看下这个报错' }] as any,
    });
    expect(deriveCeoTitle(s)).toBe('帮我看下这个报错');
  });

  it('G2b 首条用户消息为空时，退到首条 CEO 消息', () => {
    const s = session({
      messages: [
        { id: 'm1', role: 'user', content: '   ' },
        { id: 'm2', role: 'ceo', content: '收到，我来处理' },
      ] as any,
    });
    expect(deriveCeoTitle(s)).toBe('收到，我来处理');
  });

  it('G3 空会话显示建会话时播种的占位标题', () => {
    const s = session({ title: '新会话 10/28 09:23' });
    expect(deriveCeoTitle(s)).toBe('新会话 10/28 09:23');
  });

  it('G3b 什么都没有 ⇒ 「新会话」', () => {
    expect(deriveCeoTitle(session())).toBe('新会话');
  });

  it('G4 磁盘恢复回来的名字（customTitle = row.name）赢过派生名', () => {
    // 复刻 `restoreCeoChatFromDisk` 的形态：title 与 customTitle 都来自
    // sidecar 的 `row.name`（SDK 的 session_info 条目 ⇒ 只有显式改名才有）。
    const s = session({
      title: '季度复盘',
      customTitle: '季度复盘',
      messages: [{ id: 'm1', role: 'user', content: '把 Q3 的数据整理一下' }] as any,
    });
    expect(deriveCeoTitle(s)).toBe('季度复盘');
  });

  it('G5 sidecar 注入的 project-context 不能进标题', () => {
    const s = session({
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: '<project cwd="/Users/devuser/ClawDao">\n<context from="x">…</context>\n</project>\n\n真正的问题是编译失败',
        },
      ] as any,
    });
    const title = deriveCeoTitle(s);
    expect(title).toContain('真正的问题是编译失败');
    expect(title).not.toContain('<project');
    expect(title).not.toContain('cwd=');
  });
});
