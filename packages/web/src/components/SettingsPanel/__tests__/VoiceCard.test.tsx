// @vitest-environment jsdom
/**
 * `components/SettingsPanel/__tests__/VoiceCard.test.tsx` —— plan 197 §28。
 *
 * 钉住统一卡片壳的两条契约：
 *  1. 标题 + 一句话说明都渲染（普通用户要「看得懂这卡是干什么的」）；
 *  2. 折叠用 `hidden` 而不是卸载 —— 子树状态（输入草稿 / 测试进度）不丢。
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { VoiceCard } from '../VoiceCard';

describe('VoiceCard —— 统一卡片壳', () => {
  it('⭐ 标题与说明渲染，内容默认展开', () => {
    render(
      <VoiceCard title="语音输入" hint="把你说的话转成文字。">
        <button>内容按钮</button>
      </VoiceCard>,
    );
    expect(screen.getByText('语音输入')).toBeTruthy();
    expect(screen.getByText('把你说的话转成文字。')).toBeTruthy();
    const content = screen.getByText('内容按钮').parentElement!;
    expect(content.className).not.toContain('hidden');
  });

  it('⭐⭐ collapsible 默认收起：内容 hidden（仍在 DOM，状态不丢），点头部展开', () => {
    render(
      <VoiceCard title="高级设置" collapsible defaultOpen={false}>
        <button>滑块</button>
      </VoiceCard>,
    );
    const content = screen.getByText('滑块').parentElement!;
    expect(content.className).toContain('hidden');
    fireEvent.click(screen.getByText('高级设置'));
    expect(content.className).not.toContain('hidden');
  });

  it('⭐⭐ 再点一次收回（状态保持，只是隐藏）', () => {
    render(
      <VoiceCard title="高级设置" collapsible defaultOpen>
        <button>滑块</button>
      </VoiceCard>,
    );
    const header = screen.getByText('高级设置');
    const content = screen.getByText('滑块').parentElement!;
    fireEvent.click(header);
    expect(content.className).toContain('hidden');
    fireEvent.click(header);
    expect(content.className).not.toContain('hidden');
  });
});
