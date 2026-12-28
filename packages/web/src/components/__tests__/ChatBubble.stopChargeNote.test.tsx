// @vitest-environment jsdom
/**
 * ChatBubble.stopChargeNote.test.tsx — plan 065 Δ237 决定 ⑥。
 *
 * 背景（Δ227 实测，两条路径都验过）：
 *   · **官方网关**：用户点「停止」只翻客户端标志位，厂商**照跑完**，
 *     账本**全额**落一行（实测 33 tokens）⇒ 用户为没看到的输出付钱；
 *   · **自有 Key**：abort **真传到 fetch** ⇒ 厂商真停、真省钱。
 * ⇒ 两侧行为**相反** ⇒ 它是缺陷而不是取舍。真正的修法（中止上游 + 分档结算）
 *   在当前架构下拿不到数（流式 `usage` 是上游终值快照、服务端无本地计数、
 *   仓内无 tokenizer），所以本轮兑现的是**能兑现的那一半：把这件事告诉用户**。
 *
 * ⭐⭐ 本守卫钉的不是「footnote 存在」，而是**判据钉在「这条消息实际走的
 * entry」上，而不是「全局开关开没开」** —— 后者在多员工 / 按会话绑定下会
 * 对**没花钱**的那一次也谎报收费。
 *
 * ⚠️ 三条判据各自对应一个「最容易写成错的版本」：
 *   ① 官方网关 ⇒ 显示；② 自有 Key ⇒ **不显示**（反向对照，防「一律显示」）；
 *   ③ 老消息（无 `stoppedViaEntryId`）⇒ **不显示**（把「不知道」说成
 *      「要收费」是 D1 违规，且这是最容易漏的一格）。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { ChatBubble, StopFootnote } from '../ChatBubble';
import type { ChatMessage } from '../../services/chat/types';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm/officialGateway';

const OWN_KEY_ENTRY_ID = 'deepseek-chat';

const baseMsg: ChatMessage = {
  id: 'msg-d237',
  role: 'assistant',
  text: '回答内容',
  createdAt: new Date().toISOString(),
  thinkingBlocks: [],
  toolCalls: [],
  toolResults: [],
  attachments: [],
};

const CHARGE_NOTE = /本次已生成的算力仍会照常计费/;

describe('Δ237 决定 ⑥ 停止后的计费告知', () => {
  afterEach(() => {
    cleanup();
  });

  it('① 官方网关：footnote 必须带出计费告知', () => {
    render(
      <StopFootnote
        at={new Date().toISOString()}
        chargeNote
      />,
    );
    expect(screen.getByText(CHARGE_NOTE)).not.toBeNull();
  });

  it('② ⭐反向对照：自有 Key 绝不能出现计费告知（abort 真生效，不花钱）', () => {
    render(
      <StopFootnote
        at={new Date().toISOString()}
        chargeNote={false}
      />,
    );
    expect(screen.queryByText(CHARGE_NOTE)).toBeNull();
    // 防空抽：footnote 本身**必须**渲染 —— 否则「查不到告知」是因为
    // 整个 footnote 没画出来，那是一条空断言。
    expect(screen.getByText(/在此处停止/)).not.toBeNull();
  });

  it('③ ⭐老消息（无 stoppedViaEntryId）不显示告知 —— 「不知道」不许说成「要收费」', () => {
    // 判据住在 SessionPanel 的渲染处；这里钉住 ChatBubble 侧的默认行为：
    // 不显式传 ⇒ 一律不显示（默认 false）。
    render(
      <StopFootnote at={new Date().toISOString()} />,
    );
    expect(screen.queryByText(CHARGE_NOTE)).toBeNull();
    expect(screen.getByText(/在此处停止/)).not.toBeNull();
  });

  it('④ ⭐判据钉「逐条消息实际路由」：ChatBubble 只认显式传入的 chargeNote，不自己猜', () => {
    // 这条钉住「ChatBubble 是纯渲染器」：即使消息上带着官方网关的 entryId，
    // 只要宿主没传 chargeNote，就**不该**显示。
    // ⭐ 否则每个宿主都得各自实现一遍判据 = N 份会漂移的实现（Δ220 同一纪律）。
    const msg: ChatMessage = {
      ...baseMsg,
      stoppedAt: new Date().toISOString(),
      stoppedViaEntryId: OFFICIAL_GATEWAY_ENTRY_ID,
    };
    render(<ChatBubble msg={msg} />);
    expect(screen.queryByText(CHARGE_NOTE)).toBeNull();
    expect(screen.getByText(/在此处停止/)).not.toBeNull();
  });

  it('⑤ 宿主传入 chargeNote 时才显示 —— 接线通了', () => {
    const msg: ChatMessage = {
      ...baseMsg,
      stoppedAt: new Date().toISOString(),
      stoppedViaEntryId: OFFICIAL_GATEWAY_ENTRY_ID,
    };
    render(<ChatBubble msg={msg} stopChargedNote />);
    expect(screen.getByText(CHARGE_NOTE)).not.toBeNull();
  });

  it('⑥ ⭐防空抽：判据用的常量是「官方网关 entry 的单一来源」，不是字面量', () => {
    // 防空抽：确保测试没有把 entryId 写死成字符串 —— 那样改常量时守卫会变绿。
    expect(OFFICIAL_GATEWAY_ENTRY_ID).toBe('api-llm-ddn-official');
    expect(OWN_KEY_ENTRY_ID).not.toBe(OFFICIAL_GATEWAY_ENTRY_ID);
  });
});
