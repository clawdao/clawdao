/**
 * components/chat/ExecBlock.test.tsx — 2026-07-20
 *
 * Renders the persistent execution timeline (Codex-style) and
 * covers status bullet, exploring-group aggregation, and output fold.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ExecBlocksPanel } from './ExecBlock';
import type { ExecStep } from '../../services/chat/types';

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  // ponytail: react-vertical-timeline-component uses react-intersection-observer
  // (InView) per element; jsdom doesn't ship IntersectionObserver, so mock
  // a no-op that immediately reports inView=true.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    root = null as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rootMargin = '' as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    thresholds = [] as any;
  };
});

const baseStep = (overrides: Partial<ExecStep>): ExecStep => ({
  id: overrides.id ?? 's1',
  callId: overrides.callId ?? 'c1',
  messageId: overrides.messageId ?? 'm1',
  kind: overrides.kind ?? 'bash',
  command: overrides.command ?? 'bash',
  status: overrides.status ?? 'completed',
  startedAt: overrides.startedAt ?? '2026-07-20T10:00:00Z',
  finishedAt: overrides.finishedAt ?? '2026-07-20T10:00:01Z',
  durationMs: overrides.durationMs ?? 1000,
  output: overrides.output,
  outputKind: overrides.outputKind,
  argsPreview: overrides.argsPreview,
});

describe('ExecBlocksPanel', () => {
  it('renders the panel with an empty-state note for empty steps', () => {
    // Production evolution (fc136a85): the panel always renders — even at
    // 0 steps — so "no meta" and "empty meta" differ; empty state shows a
    // placeholder line instead of rendering nothing.
    render(<ExecBlocksPanel steps={[]} />);
    expect(screen.getByTestId('exec-blocks-panel')).toBeTruthy();
    expect(screen.getByText(/暂无工具调用/)).toBeTruthy();
  });

  it('renders the panel header with step count and total duration', () => {
    render(
      <ExecBlocksPanel
        steps={[
          baseStep({ callId: 'c1', durationMs: 1000 }),
          baseStep({ callId: 'c2', durationMs: 2000 }),
        ]}
      />,
    );
    expect(screen.getByText(/执行步骤 \(2\)/)).toBeTruthy();
    expect(screen.getByText(/已处理 3s/)).toBeTruthy();
  });

  it('renders a single row card for a non-exploring kind (bash)', () => {
    render(
      <ExecBlocksPanel
        steps={[baseStep({ kind: 'bash', command: 'bash', argsPreview: 'ls' })]}
      />,
    );
    expect(screen.getByTestId('exec-block-row-c1')).toBeTruthy();
    expect(screen.getByText('bash')).toBeTruthy();
    expect(screen.queryByTestId('exec-block-group-bash')).toBeNull();
  });

  it('groups consecutive read calls under "已读取 N个文件"', () => {
    render(
      <ExecBlocksPanel
        steps={[
          baseStep({ callId: 'r1', kind: 'read', command: 'read_file' }),
          baseStep({ callId: 'r2', kind: 'read', command: 'read_file' }),
        ]}
      />,
    );
    expect(screen.getByTestId('exec-block-group-read')).toBeTruthy();
    expect(screen.getByText(/已读取 2个文件/)).toBeTruthy();
  });

  it('read + list sequence renders as two separate single-call groups', () => {
    render(
      <ExecBlocksPanel
        steps={[
          baseStep({ callId: 'r1', kind: 'read' }),
          baseStep({ callId: 'l1', kind: 'list' }),
        ]}
      />,
    );
    // ponytail: each kind gets its own group card (no merging
    // across kinds). Group buttons render immediately; inner per-row
    // buttons only render once the group is expanded
    // (ExploringGroup: {open && steps.map(s => <StepRow ... />)}).
    expect(screen.getByTestId('exec-block-group-read')).toBeTruthy();
    expect(screen.getByTestId('exec-block-group-list')).toBeTruthy();
    expect(screen.queryByTestId('exec-block-row-r1')).toBeNull();
    expect(screen.queryByTestId('exec-block-row-l1')).toBeNull();
    fireEvent.click(screen.getByTestId('exec-block-group-read'));
    expect(screen.getByTestId('exec-block-row-r1')).toBeTruthy();
    expect(screen.queryByTestId('exec-block-row-l1')).toBeNull();
  });

  it('expanding a row reveals the output fold labelled by outputKind', () => {
    render(
      <ExecBlocksPanel
        steps={[
          baseStep({
            callId: 'c1',
            status: 'completed',
            output: 'a/\nb/',
            outputKind: 'tree',
          }),
        ]}
      />,
    );
    // ponytail: rows default-folded since 2026-09-09 (user feedback —
    // 6 步全开时 IN/OUT 噪声太大)。要先点开才能看到 "结构" label。
    expect(screen.queryByText('结构')).toBeNull();
    const row1 = screen.getByTestId('exec-block-row-c1');
    fireEvent.click(row1);
    expect(screen.getByText('结构')).toBeTruthy();
  });

  it('clicking a row toggles the output fold', () => {
    render(
      <ExecBlocksPanel
        steps={[baseStep({ callId: 'c1', status: 'completed', output: 'hello' })]}
      />,
    );
    // ponytail: 默认折叠，'结果' label 不在 DOM 里。
    expect(screen.queryByText('结果')).toBeNull();
    const row = screen.getByTestId('exec-block-row-c1');
    fireEvent.click(row);
    expect(screen.getByText('结果')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.queryByText('结果')).toBeNull();
  });

  it('marks a failed step with red border class', () => {
    const { container } = render(
      <ExecBlocksPanel steps={[baseStep({ callId: 'c1', status: 'failed' })]} />,
    );
    // ponytail: red border class is on the row wrapper; verify the
    // tailwind utility is in the DOM.
    expect(container.innerHTML).toContain('border-red-500/40');
  });

  it('shows "运行中…" while a step is still running and has no output', () => {
    render(
      <ExecBlocksPanel
        steps={[baseStep({ callId: 'c1', status: 'running', output: undefined, finishedAt: undefined, durationMs: undefined })]}
      />,
    );
    // ponytail: rows default-folded since 2026-09-09. The "运行中…" text
    // lives inside IOFold (hidden until the user clicks the row), but
    // the row itself still renders — and the dot has a 'pulse'
    // animation (see dotIconStyle) so the running state is still
    // visually obvious without expanding.
    expect(screen.getByTestId('exec-block-row-c1')).toBeTruthy();
    expect(screen.queryByText(/运行中/)).toBeNull();
    fireEvent.click(screen.getByTestId('exec-block-row-c1'));
    expect(screen.getByText(/运行中/)).toBeTruthy();
  });

  it('flattens a stringified content-blocks payload to its text, skipping the JSON wrapper', () => {
    render(
      <ExecBlocksPanel
        steps={[baseStep({
          callId: 'c1',
          output: JSON.stringify({ content: [{ type: 'text', text: '北京:晴,25°C' }] }),
        })]}
      />,
    );
    expect(screen.queryByText('北京:晴,25°C')).toBeNull();
    fireEvent.click(screen.getByTestId('exec-block-row-c1'));
    expect(screen.getByText('北京:晴,25°C')).toBeTruthy();
    expect(screen.queryByText(/"type":"text"/)).toBeNull();
    expect(screen.queryByText(/\{"content"/)).toBeNull();
  });

  it('keeps the raw output when it is not block-structured', () => {
    render(
      <ExecBlocksPanel
        steps={[baseStep({ callId: 'c1', output: JSON.stringify({ foo: 1 }) })]}
      />,
    );
    expect(screen.queryByText(/"foo":1/)).toBeNull();
    fireEvent.click(screen.getByTestId('exec-block-row-c1'));
    expect(screen.getByText(/"foo":1/)).toBeTruthy();
  });
});