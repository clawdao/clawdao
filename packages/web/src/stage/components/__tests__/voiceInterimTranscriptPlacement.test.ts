/**
 * v1.0.34 —— 「实时识别文字不得渲进消息列表」守卫。
 *
 * ── 用户批注（2026-11-09 截图，红框圈的就是这一处）────────────────────────
 *   圈住的是一条**右对齐、橙底、斜体**的气泡，文案是一句还没定稿的识别结果；
 *   箭头指向批注：「语音翻译不应该出现在这里，请检查处理」。
 *
 * ── 病根（一次「状态被画成了一条消息」的类别错误）────────────────────────
 *   `ceo-chat.tsx` 把 `voice.interimTranscript`（**还没定稿**的实时识别文字）
 *   渲染成了消息气泡（`justify-end` + `bg-claude-accent/70` + `italic`），
 *   而它所在的容器正是**消息列表的滚动区**。
 *   ⇒ 视觉上它就是「用户已经发出去的一条消息」，
 *     而实际上它随时会被下一帧覆盖、也从来没有进过 `messages`。
 *   用户当场把它误读成一条不该出现的消息 —— 这个误读完全合理。
 *
 * ── 为什么用「读源码」而不是渲染测试 ────────────────────────────────────
 *   `ceo-chat.tsx` 是 1380+ 行组件，依赖 ceoChat / session / model / aigc /
 *   stage 等多个 slice + `StageVoiceProvider`。把它渲染起来要搭的夹具比被测
 *   对象还重 ⇒ 本仓同形态先例（`streamingToolChipWiring.test.ts` /
 *   `thinkingNoConsumer.test.ts`）都是读源码。判据本身是**零容忍**的
 *   （这个文件里不该出现这个词），所以字符串级判据在这里恰好最稳。
 *
 * ⚠️ 这里的判据不是「这词永远不许出现」，而是「**消息列表里不许渲染它**」：
 *   若将来要做「边识别边看」的预览，放在**输入框上方**的独立提示条上是 OK 的，
 *   那时把本文件的判据挪到「不得在滚动区容器内」即可 —— 但要显式改这个文件，
 *   而不是顺手把气泡加回滚动区（那正是本次的 bug）。
 *
 * ── G2 为什么也在：「移除」不等于「允许变瞎」────────────────────────────
 *   去掉气泡后，识别状态必须仍然**看得见**。当前承担这件事的是底部状态栏
 *   （`control-bar.tsx`：`interimTranscript` 非空 ⇒ 显示「识别中...」）。
 *   这条断言钉的就是「别顺手把它也删了」。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const CEO_CHAT = resolve(__dirname, '../ceo-chat.tsx');
const CONTROL_BAR = resolve(__dirname, '../control-bar.tsx');

/** 读源码并**先剥注释** —— 否则我写在 §病根 注释里的示例代码会把守卫判绿。 */
const codeOf = (file: string): string => stripSourceComments(readFileSync(file, 'utf8'));

describe('G1 —— CEO 消息列表不得渲染实时识别文字', () => {
  it('ceo-chat.tsx 的代码里不再引用 interimTranscript（注释不算）', () => {
    expect(codeOf(CEO_CHAT)).not.toContain('interimTranscript');
  });

  it('那条「橙底斜体气泡」的样式不得回潮', () => {
    // 曾经：`bg-claude-accent/70 text-white italic opacity-70` 的右对齐气泡。
    // 判据取填充色即可 —— 这个文件用 accent 填充气泡只有过那一次。
    expect(codeOf(CEO_CHAT)).not.toContain('bg-claude-accent/70');
  });

  it('实时识别状态**没有**变成「哪儿都看不见」（底部状态栏仍在）', () => {
    const controlBar = codeOf(CONTROL_BAR);
    expect(controlBar).toContain('interimTranscript');
    expect(controlBar).toContain('识别中');
  });
});
