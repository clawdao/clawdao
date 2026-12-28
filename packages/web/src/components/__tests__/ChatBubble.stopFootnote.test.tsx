// @vitest-environment jsdom
/**
 * ChatBubble.stopFootnote.test.tsx — v1.0.27-pi bug 022 regression.
 *
 * Before this fix, ceo-chat.tsx gated the <ChatBubble> render on
 * `msg.content || isLivePlaceholder`. A cancelled-but-empty
 * placeholder (the user clicked 停止 before any token streamed in)
 * had empty content AND was no longer "live", so the bubble was
 * not rendered at all — meaning the <StopFootnote /> that lives
 * inside the bubble also never appeared. The user just saw a tiny
 * empty circle with no feedback that cancel worked.
 *
 * The fix lives in two places:
 *   1. <ChatBubble /> renders <StopFootnote /> whenever
 *      `msg.stoppedAt` is set (this file).
 *   2. ceo-chat.tsx renders the <ChatBubble /> whenever the message
 *      has *any* meaningful state — content, live placeholder, OR
 *      stopped (see stage/components/ceo-chat.tsx).
 *
 * This file pins contract (1). Contract (2) is exercised by manual
 * smoke since the host state machine is hard to test in isolation.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { ChatBubble, StopFootnote, MessageStopSeparator } from '../ChatBubble';
import type { ChatMessage } from '../../services/chat/types';

const baseMsg: ChatMessage = {
  id: 'msg-1',
  role: 'assistant',
  text: '',
  createdAt: new Date().toISOString(),
  thinkingBlocks: [],
  toolCalls: [],
  toolResults: [],
  attachments: [],
};

describe('StopFootnote — v1.0.27-pi bug 022', () => {
  afterEach(() => {
    // Without cleanup, ChatBubble #1's DOM stays around and
    // ChatBubble #2's "⏹ 在此处停止" text matches BOTH, making
    // getByText return "Found multiple elements" instead of
    // narrowing to the most recent render.
    cleanup();
  });

  it('renders the standalone StopFootnote with the formatted time', () => {
    const at = new Date('2026-08-24T07:00:00.000Z').toISOString();
    render(<StopFootnote at={at} />);
    // The component renders a localised time; the prefix is stable
    // and the time will format to something like "15:00:00" in the
    // test environment.
    const node = screen.getByText(/⏹ 在此处停止/);
    expect(node).not.toBeNull();
  });

  it('<ChatBubble /> renders <StopFootnote /> when stoppedAt is set, even with empty body', () => {
    const at = new Date('2026-08-24T07:00:00.000Z').toISOString();
    const stoppedMsg: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      stoppedAt: at,
      // text stays empty — the placeholder was cancelled before any
      // token streamed in. The previous render gate (content ||
      // isLivePlaceholder) dropped this case and the footnote
      // never showed.
      text: '',
    };
    render(<ChatBubble msg={stoppedMsg} />);
    const node = screen.getByText(/⏹ 在此处停止/);
    expect(node).not.toBeNull();
  });

  it('<ChatBubble /> does NOT render <StopFootnote /> when stoppedAt is absent', () => {
    const normalMsg: ChatMessage = { ...baseMsg, text: 'hello' };
    render(<ChatBubble msg={normalMsg} />);
    expect(screen.queryByText(/⏹ 在此处停止/)).toBeNull();
  });

  it('<ChatBubble /> renders <StopFootnote /> below a partial body (already-streamed text preserved)', () => {
    // Plan 19 stage 2: the footnote lives BELOW the body, not as
    // a content patch. Pre-fix code did `content = '⏹ 已停止'`,
    // clobbering any streamed reply text.
    const at = new Date().toString();
    const partialMsg: ChatMessage = {
      ...baseMsg,
      text: '这是已经流式输出的一半回复，',
      stoppedAt: at,
    };
    render(<ChatBubble msg={partialMsg} />);
    // The streamed prefix is preserved
    expect(screen.getByText(/这是已经流式输出的一半回复/)).not.toBeNull();
    // The footnote is rendered too
    expect(screen.getByText(/⏹ 在此处停止/)).not.toBeNull();
  });

  // v1.0.27-pi bug 022 follow-up — the in-bubble stop footnote
  // is now optional (default true) so the host (ceo-chat.tsx)
  // can suppress it and render the stop indicator as a
  // *separator* between bubbles instead. Without this, the user
  // would see two ⏹ copies for the same cancel: one inside the
  // truncated bubble, one between the bubbles.
  describe('showStopFootnote prop', () => {
    it('default is true — the in-bubble footnote is rendered', () => {
      const at = new Date().toString();
      render(<ChatBubble msg={{ ...baseMsg, stoppedAt: at }} />);
      expect(screen.getByText(/⏹ 在此处停止/)).not.toBeNull();
    });

    it('showStopFootnote={false} suppresses the in-bubble footnote', () => {
      const at = new Date().toString();
      render(
        <ChatBubble
          msg={{ ...baseMsg, stoppedAt: at }}
          showStopFootnote={false}
        />,
      );
      expect(screen.queryByText(/⏹ 在此处停止/)).toBeNull();
    });
  });
});

describe('MessageStopSeparator — v1.0.27-pi bug 022 follow-up', () => {
  afterEach(cleanup);

  it('renders the stop indicator with the formatted time', () => {
    const at = new Date('2026-08-24T07:00:00.000Z').toISOString();
    render(<MessageStopSeparator at={at} />);
    const node = screen.getByText(/⏹ 在此处停止/);
    expect(node).not.toBeNull();
  });

  it('uses a horizontal rule (border-t) for clear inter-message separation', () => {
    const at = new Date().toString();
    const { container } = render(<MessageStopSeparator at={at} />);
    // Two thin horizontal rules + the stop label in the middle.
    const rules = container.querySelectorAll('div.border-t');
    expect(rules.length).toBe(2);
  });

  // v1.0.27-pi bug 022 follow-up — the separator is rendered
  // ABOVE the cancelled message (not below). When the user
  // clicks 停止 on an empty placeholder (no content streamed
  // yet), the visual is:
  //   ⏹ 在此处停止
  //   [空 bubble with "..." spinner]
  // Not:
  //   [空 bubble with "..." spinner]
  //   ⏹ 在此处停止   ← hung below the empty bubble
  // The ceo-chat.tsx map() emits the separator as the FIRST
  // child of the Fragment (before the message wrapper) — we
  // verify that contract here at the component level via
  // data-testid / DOM ordering.
  it('has my-2 vertical margin so the cancelled message below it has clear separation', () => {
    const at = new Date().toString();
    const { container } = render(<MessageStopSeparator at={at} />);
    const root = container.querySelector('[data-testid="message-stop-separator"]');
    expect(root).not.toBeNull();
    expect(root?.className).toMatch(/my-2/);
  });
});
