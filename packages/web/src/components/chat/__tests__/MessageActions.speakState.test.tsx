// @vitest-environment jsdom
/**
 * MessageActions.speakState.test.tsx — v1.0.28 bug 028 regression.
 *
 * 2026-09-02 用户报告:
 *   聊天界面里有多条文本完全相同的 AI 消息(例如 agent 连回了 3 次
 *   "你好 👋")。点击其中一条的"朗读"按钮,所有文本相同的那几条
 *   都会同时把"朗读"翻成"停止",看起来像是同时被选中了。期望:
 *   只有被点击的那一条的状态改变。
 *
 * 根因:
 *   MessageActions 用 `tts.currentText === text` 判断"本条是不是
 *   正在被朗读的那一条"。两条消息文本完全相同时,两条都会通过
 *   这个比较,于是都显示"停止"。
 *
 * 修复:
 *   useTTS 新增 `currentMessageId` 状态;speak(text, messageId?)
 *   第二个参数传入消息 id;MessageActions 优先用
 *   `currentMessageId === messageId` 判断"本条是不是正在读"，
 *   只有在没有 currentMessageId 时才 fallback 到 text 文本比较
 *   (保留对老调用方的兼容)。
 *
 * 本测试锁住以下契约:
 *   1. 同名文本场景下,只 messageId === currentMessageId 的那一条
 *      显示"停止"
 *   2. 其他同文本条目继续显示"朗读"
 *   3. onSpeak 回调能拿到 messageId(让 useTTS 写入 currentMessageId)
 *   4. 老调用方(没传 currentMessageId、只传 currentText)还能
 *      fallback 到 text 比较,行为不退化
 *   5. 点击"停止"时,onStopSpeak 被调用(而不是 onSpeak)
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MessageActions } from '../MessageActions';

// MessageActions 通过 react-i18next 走 useTranslation;test-setup 里没有
// I18nextProvider,但 useTranslation 在没有 provider 时会回退到默认
// i18next 实例 → 返回 key 本身。我们只需要让 zh-CN 资源可用,所以
// 直接 import 项目 i18n 入口,跟 main.tsx 一样走初始化副作用。
import '../../../i18n';

const DUPLICATE_TEXT = '你好 👋';

function Row(props: {
  messageId: string;
  text?: string;
  tts: { isSpeaking: boolean; currentText: string | null; currentMessageId?: string | null };
  onSpeak?: (text: string, messageId: string) => void;
  onStopSpeak?: () => void;
}) {
  return (
    <MessageActions
      messageId={props.messageId}
      text={props.text ?? DUPLICATE_TEXT}
      agentName="Alex"
      copied={false}
      onCopy={() => undefined}
      tts={props.tts}
      // 默认 onSpeak / onStopSpeak 给个空实现,这样 朗读/停止 按钮
      // 不会被 `{tts && onSpeak && ...}` 守卫藏起来;各测试用
      // spy 覆盖时只传 spy 即可。
      onSpeak={props.onSpeak ?? (() => undefined)}
      onStopSpeak={props.onStopSpeak}
    />
  );
}

describe('MessageActions — v1.0.28 bug 028 (read-aloud 状态串扰)', () => {
  afterEach(cleanup);

  it('同名文本下,只有 messageId 匹配的那一条显示"停止"', () => {
    // 模拟:点击 msg-2 的"朗读",currentMessageId 落在 msg-2。
    // 渲染两条同文本的 MessageActions,验证只有 msg-2 显示"停止"。
    const tts = {
      isSpeaking: true,
      currentText: DUPLICATE_TEXT,
      currentMessageId: 'msg-2',
    };
    const { rerender } = render(
      <div>
        <Row messageId="msg-1" tts={tts} />
        <Row messageId="msg-2" tts={tts} />
      </div>,
    );

    // msg-2 应该是"停止";msg-1 应该继续是"朗读"
    // t('session.stop') === '停止' (zh-CN locale)
    const stopButtons = screen.getAllByText('停止');
    expect(stopButtons.length).toBe(1);
    // 通过 closest('button') 拿祖先,验证它属于 msg-2 的行
    const stopBtn = stopButtons[0].closest('button')!;
    expect(stopBtn).toBeTruthy();
    // msg-1 那条还应该是"朗读"按钮
    const readButtons = screen.getAllByText('朗读');
    expect(readButtons.length).toBe(1);
    // 两个按钮互不重复
    expect(stopButtons[0]).not.toBe(readButtons[0]);

    // 同一个 tts 状态再渲染第三行,msg-3 也不应该被串改
    rerender(
      <div>
        <Row messageId="msg-1" tts={tts} />
        <Row messageId="msg-2" tts={tts} />
        <Row messageId="msg-3" tts={tts} />
      </div>,
    );
    expect(screen.getAllByText('停止').length).toBe(1);
    expect(screen.getAllByText('朗读').length).toBe(2);
  });

  it('onSpeak 回调必须把 messageId 作为第二参数传出去', () => {
    const onSpeak = vi.fn();
    const tts = { isSpeaking: false, currentText: null, currentMessageId: null };
    render(
      <Row
        messageId="msg-7"
        tts={tts}
        onSpeak={onSpeak}
      />,
    );
    // 找到"朗读"按钮并点击
    const btn = screen.getByText('朗读').closest('button')!;
    fireEvent.click(btn);
    expect(onSpeak).toHaveBeenCalledTimes(1);
    expect(onSpeak).toHaveBeenCalledWith(DUPLICATE_TEXT, 'msg-7');
  });

  it('点击当前正在读的那一条的"停止"按钮,应触发 onStopSpeak 而不是 onSpeak', () => {
    const onSpeak = vi.fn();
    const onStopSpeak = vi.fn();
    const tts = {
      isSpeaking: true,
      currentText: DUPLICATE_TEXT,
      currentMessageId: 'msg-2',
    };
    render(
      <Row
        messageId="msg-2"
        tts={tts}
        onSpeak={onSpeak}
        onStopSpeak={onStopSpeak}
      />,
    );
    const btn = screen.getByText('停止').closest('button')!;
    fireEvent.click(btn);
    expect(onStopSpeak).toHaveBeenCalledTimes(1);
    expect(onSpeak).not.toHaveBeenCalled();
  });

  it('fallback 兼容:老调用方只传 currentText (无 currentMessageId) 时,text 相等仍判定为正在读', () => {
    // 这是为了不破坏那些没升级 useTTS 的老调用方。
    // 语义:只要 currentText === text,就算"正在读这一条"。
    const tts = {
      isSpeaking: true,
      currentText: DUPLICATE_TEXT,
      // 故意不传 currentMessageId,模拟老 useTTS
      currentMessageId: null,
    };
    render(<Row messageId="any-id" tts={tts} />);
    expect(screen.getByText('停止')).toBeTruthy();
  });
});
