/**
 * PromptTemplatePicker — v1.0.34+ 改版后的行为。
 *
 * ⭐ v1.0.34 / plan 094 W3 再改版（用户 2026-11-06 批注 ④
 * 「默认显示『第一个类别>>』点击弹出所有类别选框」）：
 *   分类从 antd **Tabs** 改成**类别选框**（网格，9 个类别带条数），
 *   面板由「两层」压成「一层」。
 *
 * Test seams:
 *   - 打开：标题 + **类别选框**（9 个分类）+ 当前分类的模板卡片
 *   - 点类别换分类内容（受控 / 非受控两条路都验）
 *   - 搜索 → 切到结果列表（卡片带分类标签）
 *   - 点卡片 → onPick(模板) + **关闭**（用户图4：插入后必须自动关）
 *   - 搜不到 → Empty
 *   - anchorBottom → 弹窗底边钉在输入框顶部（position:absolute + bottom）
 *
 * ⚠️ 故意**不包 antd 的 <App>**：真实应用（main.tsx/App.tsx）根本没有这个
 * provider。之前这里包了 `<AntdApp>`，于是 `App.useApp()` 返回的假 message
 * 对象在测试里"能用"，生产里却是空对象 → `message.success` 抛 not a function
 * → 紧随其后的 `onClose()` 被跳过 → 插入后弹窗不关。包装层把 bug 藏了。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { PromptTemplatePicker } from '../PromptTemplatePicker';
import { CATEGORY_LABELS, CATEGORY_ORDER } from '../promptTemplateData';

function makeStore() {
  return configureStore({
    reducer: () => ({}),
    middleware: (gDM) =>
      gDM({ serializableCheck: false, immutableCheck: false, thunk: { extraArgument: undefined } }),
  });
}

function renderPicker(ui: React.ReactNode) {
  return render(<Provider store={makeStore()}>{ui}</Provider>);
}

describe('PromptTemplatePicker', () => {
  beforeEach(() => cleanup());

  it('renders title + 全部已定义类别的选框', () => {
    renderPicker(<PromptTemplatePicker open onClose={() => undefined} onPick={() => undefined} />);
    expect(screen.getByText('提示词模板')).toBeTruthy();
    // ⭐ 类别选框：**每个已定义分类**一屏全见（批注前是横向 Tab，要滚动才能看全）。
    // 不写死分类数量：遍历真源 CATEGORY_ORDER，新增分类时守卫自动适配。
    for (const cat of CATEGORY_ORDER) {
      expect(screen.getByTestId(`prompt-template-category-${cat}`)).toBeTruthy();
      expect(screen.getByText(CATEGORY_LABELS[cat])).toBeTruthy();
    }
    expect(screen.getByTestId('prompt-template-category-picker')).toBeTruthy();
  });

  it('shows the first category templates by default, switches on category click', () => {
    renderPicker(<PromptTemplatePicker open onClose={() => undefined} onPick={() => undefined} />);
    // 写作 is the first category → its card is visible, another category's is not
    expect(screen.getByText('博客文章大纲')).toBeTruthy();
    expect(screen.queryByText('报错诊断')).toBeNull();

    fireEvent.click(screen.getByTestId('prompt-template-category-debug'));
    expect(screen.getByText('报错诊断')).toBeTruthy();
    expect(screen.queryByText('博客文章大纲')).toBeNull();
  });

  it('受控：宿主传 category 时按宿主给的类别渲染，并把变更回调出去', () => {
    // ⭐ 触发器按钮要显示「📋 写作 ›」⇒ 类别状态必须活在**父组件**里
    //   （触发器与面板共读同一份）⇒ 本组件必须支持**受控**用法。
    const onCategoryChange = vi.fn();
    renderPicker(
      <PromptTemplatePicker
        open
        onClose={() => undefined}
        onPick={() => undefined}
        category="content"
        onCategoryChange={onCategoryChange}
      />,
    );
    // 宿主给了 content ⇒ 首屏就是「内容生产」的模板
    expect(screen.getByText('写一篇公众号长文')).toBeTruthy();
    expect(screen.queryByText('博客文章大纲')).toBeNull();

    fireEvent.click(screen.getByTestId('prompt-template-category-visual'));
    expect(onCategoryChange).toHaveBeenCalledWith('visual');
  });

  it('clicking a card fires onPick with the template + closes', () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    renderPicker(<PromptTemplatePicker open onClose={onClose} onPick={onPick} />);

    fireEvent.click(screen.getByTestId('prompt-template-tpl-write-blog'));

    expect(onPick).toHaveBeenCalledTimes(1);
    const picked = onPick.mock.calls[0][0];
    expect(picked.id).toBe('tpl-write-blog');
    expect(picked.prompt.length).toBeGreaterThan(10);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('typing a query switches to a cross-category result list', () => {
    renderPicker(<PromptTemplatePicker open onClose={() => undefined} onPick={() => undefined} />);
    const search = screen.getByTestId('prompt-template-search');

    fireEvent.change(search, { target: { value: '直播' } });

    // 类别选框让位给扁平结果列表，且命中项可点
    expect(screen.getByTestId('prompt-template-tpl-live-script')).toBeTruthy();
    expect(screen.queryByTestId('prompt-template-tpl-write-blog')).toBeNull();
  });

  it('empty search result renders Empty state', () => {
    renderPicker(<PromptTemplatePicker open onClose={() => undefined} onPick={() => undefined} />);
    fireEvent.change(screen.getByTestId('prompt-template-search'), {
      target: { value: 'nonexistent template name xyz' },
    });
    expect(screen.getByText(/未找到匹配的模板/)).toBeTruthy();
  });

  it('anchorBottom pins the modal bottom to the composer top', () => {
    renderPicker(
      <PromptTemplatePicker open onClose={() => undefined} onPick={() => undefined} anchorBottom={120} />,
    );
    const modal = document.querySelector('.ant-modal') as HTMLElement;
    expect(modal.style.bottom).toBe('120px');
    expect(modal.style.position).toBe('absolute');
  });
});
