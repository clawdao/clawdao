import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  PlanBlock,
  parsePlanFromChatMessage,
} from './PlanBlock';
import { looksLikeFilePath, splitInlineCode } from './PlanItem';

// PlanItem 命中 @tauri-apps/plugin-opener —— jsdom 环境 mock 掉
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

describe('PlanBlock', () => {
  it('renders all three step statuses with progress count', () => {
    render(
      <PlanBlock
        plan={[
          { step: '整理文档', status: 'pending' },
          { step: '抽取工具函数', status: 'in_progress' },
          { step: '统一命名', status: 'completed' },
        ]}
      />,
    );
    expect(screen.getByText('整理文档')).toBeTruthy();
    expect(screen.getByText('抽取工具函数')).toBeTruthy();
    expect(screen.getByText('统一命名')).toBeTruthy();
    expect(screen.getByText('已完成 1/3')).toBeTruthy();
  });

  it('renders explanation in italic style', () => {
    const { container } = render(
      <PlanBlock explanation="先做数据层" plan={[{ step: 'a', status: 'pending' }]} />,
    );
    const el = screen.getByText('先做数据层');
    expect(el.className).toContain('italic');
    void container;
  });

  it('degrades gracefully on empty plan', () => {
    render(<PlanBlock plan={[]} />);
    expect(screen.getByText('（空计划）')).toBeTruthy();
  });

  it('renders file-path code spans as clickable buttons', () => {
    render(
      <PlanBlock plan={[{ step: '修改 `src/foo/bar.ts` 的导出', status: 'pending' }]} />,
    );
    const btn = screen.getByTitle('打开 src/foo/bar.ts');
    expect(btn.tagName).toBe('BUTTON');
  });
});

describe('PlanItem helpers', () => {
  it('splitInlineCode splits text and code spans', () => {
    expect(splitInlineCode('修改 `a.ts` 和 `b.ts`')).toEqual([
      { code: false, text: '修改 ' },
      { code: true, text: 'a.ts' },
      { code: false, text: ' 和 ' },
      { code: true, text: 'b.ts' },
    ]);
    expect(splitInlineCode('纯文本')).toEqual([{ code: false, text: '纯文本' }]);
  });

  it('looksLikeFilePath accepts paths, rejects prose', () => {
    expect(looksLikeFilePath('src/services/plan/mcp-tool.ts')).toBe(true);
    expect(looksLikeFilePath('docs/plans/v1/plan.md')).toBe(true);
    expect(looksLikeFilePath('hello world')).toBe(false);
    expect(looksLikeFilePath('README')).toBe(false);
  });
});

describe('parsePlanFromChatMessage (Plan 044 W3)', () => {
  it('parses the sidecar { ok, args } echo from a chat toolResult', () => {
    const plan = parsePlanFromChatMessage({
      toolResults: [
        {
          name: 'update_plan',
          content: JSON.stringify({
            ok: true,
            args: {
              explanation: '先建计划',
              plan: [
                { step: 'a', status: 'completed' },
                { step: 'b', status: 'in_progress' },
              ],
            },
          }),
        },
      ],
    });
    expect(plan?.plan).toHaveLength(2);
    expect(plan?.explanation).toBe('先建计划');
  });

  it('takes the latest update_plan result and ignores other tools', () => {
    const plan = parsePlanFromChatMessage({
      toolResults: [
        { name: 'bash', content: 'ls' },
        {
          name: 'update_plan',
          content: JSON.stringify({
            args: { plan: [{ step: 'old', status: 'pending' }] },
          }),
        },
        {
          name: 'update_plan',
          content: JSON.stringify({
            args: { plan: [{ step: 'new', status: 'in_progress' }] },
          }),
        },
      ],
    });
    expect(plan?.plan[0].step).toBe('new');
  });

  it('returns null when no update_plan result parses', () => {
    expect(parsePlanFromChatMessage({ toolResults: [{ name: 'bash', content: 'x' }] })).toBeNull();
    expect(
      parsePlanFromChatMessage({
        toolResults: [{ name: 'update_plan', content: 'not json' }],
      }),
    ).toBeNull();
  });
});
