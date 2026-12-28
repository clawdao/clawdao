// @vitest-environment jsdom
/**
 * `features/task-center/__tests__/plan124Guards.test.tsx` —— plan 124 守卫
 *
 * ⭐ 用户 2026-11-17 截图批注（图1「任务中心 › 编辑任务」弹窗）：
 *   「**任务内容**放到**任务名称**和**执行方式**之间，支持 markdown 可视化编辑
 *   （可以使用右侧栏里或系统里已有的 markdown 编辑器），支持**右下角拖拽放大**。」
 *
 * | ID | 断言 | 变异 |
 * |---|---|---|
 * | **G43** | 渲染后的表单顺序 = 任务名称 → **任务内容** → 执行方式 → 优先级 → 执行员工 → 通知通道 | M43 |
 * | **G44** | 「任务内容」挂的是 `MarkdownField`，**不是**裸 textarea | M44 |
 * | **G45** | `MarkdownField` 有「编辑 / 预览 / 对照」三态 + 右下角拖拽把手 | M45 |
 * | **G46** | `MarkdownField` **复用** `RichEditor`（不新造第二套 markdown 渲染） | M46 |
 * | **G47** | 拖拽把手**真的**能放大 / 缩小编辑器（高度变） | M47 |
 * | **G48** | 拖拽把手能带动**弹窗宽度**（窄栏里 markdown 才挤得开） | M48 |
 *
 * ⚠️ 读源码的守卫**必须先剥注释**（本仓已踩三次：fix-39 M5 / Δ155 / Δ164）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { createMockStore } from '../../../test-utils/store-factory';

// ⭐ RichEditor 带着 CodeMirror + antd + jspdf + html2canvas —— 测试里换成桩，
//   断言的是**我们自己的行为**（字段顺序 / 三态 / 拖拽），不是编辑器的渲染细节。
vi.mock('../../../components/RichEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, mode, height }: any) => (
    <textarea
      data-testid="rich-editor-stub"
      data-mode={mode}
      data-height={String(height)}
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

// 全局 store（真实 store 会把整棵 app state 拉进来）⇒ 换成最小桩。
vi.mock('../../../store', () => ({
  store: {
    getState: () => ({ orgEditor: { currentOrgId: 'org-test', nodes: [] } }),
    dispatch: vi.fn(),
  },
}));

import { CreateTaskModal } from '../CreateTaskModal';
import { MarkdownField } from '../../../components/common/MarkdownField';

const WEB_SRC = join(__dirname, '..', '..', '..');
const CREATE_MODAL_PATH = join(WEB_SRC, 'features', 'task-center', 'CreateTaskModal.tsx');
const MARKDOWN_FIELD_PATH = join(WEB_SRC, 'components', 'common', 'MarkdownField.tsx');

/** 去注释后的源码（⚠️ 读源码的守卫必须先剥注释）。 */
function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

/** 真实鼠标的 pointer init。 */
const pointerInit = (over: Record<string, unknown> = {}) => ({
  pointerId: 3,
  pointerType: 'mouse',
  buttons: 1,
  button: 0,
  ...over,
});

function renderModal() {
  const store = createMockStore({ preloadedState: { orgEditor: { nodes: [] } } });
  return render(
    <Provider store={store as any}>
      <CreateTaskModal onClose={() => {}} />
    </Provider>,
  );
}

/** 表单里 `<label>` 的实际 DOM 顺序（渲染级，不是源码级）。 */
function labelOrder(): string[] {
  const form = document.querySelector('form');
  if (!form) return [];
  return Array.from(form.querySelectorAll('label')).map(
    (l) => (l.textContent || '').replace('*', '').trim(),
  );
}

afterEach(() => {
  cleanup();
});

// ─────────────────────────────────────────────────────────────────────────────
// G43 · 字段顺序
// ─────────────────────────────────────────────────────────────────────────────

describe('G43 —— 「任务内容」在「任务名称」与「执行方式」之间', () => {
  it('⭐⭐ 渲染后的表单字段顺序 = 名称 → 内容 → [执行设置] → 执行方式 → 优先级 → 员工 → 通道', () => {
    renderModal();

    // ⭐ v1.0.35 / plan 133 —— 表单新增「执行设置」块（能力 / 始终授权），
    //   位置在「任务内容」之后、「执行方式」之前
    //   ⇒ **用户批注的原意（内容夹在名称与执行方式之间）仍然成立**，
    //     所以这里更新期望值而不是回退产品。
    expect(labelOrder()).toEqual([
      '任务名称',
      '任务内容',
      '执行设置',
      '执行方式',
      '优先级',
      '执行员工',
      '通知通道',
    ]);
  });

  it('⭐ 源码级：内容块在名称块之后、执行方式块之前', () => {
    const src = sourceOf(CREATE_MODAL_PATH);
    const nameAt = src.indexOf('任务名称');
    const contentAt = src.indexOf('任务内容');
    const modeAt = src.indexOf('执行方式');
    expect(nameAt).toBeGreaterThan(-1);
    expect(contentAt).toBeGreaterThan(nameAt);
    expect(modeAt).toBeGreaterThan(contentAt);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G44 · 用的是 MarkdownField，不是裸 textarea
// ─────────────────────────────────────────────────────────────────────────────

describe('G44 —— 任务内容走 MarkdownField', () => {
  it('⭐⭐ 「任务内容」块里挂的是 markdown-field（不是裸 textarea）', () => {
    renderModal();

    const field = screen.getByTestId('markdown-field');
    expect(field).toBeTruthy();
    // 旧实现：<textarea placeholder="描述任务内容或 Prompt..."> —— 不得复活
    expect(
      document.querySelector('textarea[placeholder^="描述任务内容"]'),
      '不得再有裸 textarea 承载任务内容',
    ).toBeNull();
  });

  it('⭐ 源码级：`CreateTaskModal` import 了 `MarkdownField`', () => {
    const src = sourceOf(CREATE_MODAL_PATH);
    expect(src).toContain('MarkdownField');
    expect(src).toContain('<MarkdownField');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G45 · 三态 + 拖拽把手
// ─────────────────────────────────────────────────────────────────────────────

describe('G45 —— MarkdownField 的三态与拖拽把手', () => {
  it('⭐⭐ 有「编辑 / 预览 / 对照」三个模式按钮', () => {
    render(
      <MarkdownField value="" onChange={() => {}} />,
    );
    const field = screen.getByTestId('markdown-field');
    expect(within(field).getByRole('button', { name: '编辑' })).toBeTruthy();
    expect(within(field).getByRole('button', { name: '预览' })).toBeTruthy();
    expect(within(field).getByRole('button', { name: '对照' })).toBeTruthy();
  });

  it('⭐⭐ 右下角有拖拽把手', () => {
    render(<MarkdownField value="" onChange={() => {}} />);
    expect(screen.getByTestId('markdown-field-resize-grip')).toBeTruthy();
  });

  it('⭐ 切模式会把新模式传给编辑器（不是死按钮）', async () => {
    render(<MarkdownField value="" onChange={() => {}} />);
    const field = screen.getByTestId('markdown-field');
    fireEvent.click(within(field).getByRole('button', { name: '预览' }));
    const stub = await screen.findByTestId('rich-editor-stub');
    expect(stub.getAttribute('data-mode')).toBe('preview');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G46 · 复用系统已有的 RichEditor
// ─────────────────────────────────────────────────────────────────────────────

describe('G46 —— 复用系统里已有的 markdown 编辑器（不新造一套）', () => {
  it('⭐⭐ MarkdownField import 了 RichEditor', () => {
    const src = sourceOf(MARKDOWN_FIELD_PATH);
    expect(src).toContain('RichEditor');
    expect(src).toMatch(/import\('\.\.\/RichEditor'\)|from '\.\.\/RichEditor'/);
  });

  it('⭐ 不许自己引入第二套 markdown 渲染（marked / react-markdown）', () => {
    const src = sourceOf(MARKDOWN_FIELD_PATH);
    expect(src).not.toMatch(/from 'marked'/);
    expect(src).not.toMatch(/from 'react-markdown'/);
    expect(src).not.toMatch(/require\('marked'\)/);
  });

  it('⭐ RichEditor 是**懒加载**的（不把 CodeMirror/jspdf 拖进首屏 chunk）', () => {
    const src = sourceOf(MARKDOWN_FIELD_PATH);
    expect(src).toContain('React.lazy');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G47 · 拖拽放大
// ─────────────────────────────────────────────────────────────────────────────

describe('G47 —— 右下角拖拽真的能放大编辑器', () => {
  it('⭐⭐ 往下拖 ⇒ 编辑器变高', () => {
    render(<MarkdownField value="" onChange={() => {}} defaultHeight={200} />);
    const grip = screen.getByTestId('markdown-field-resize-grip');
    const editor = screen.getByTestId('markdown-field-editor');

    expect(editor.getAttribute('data-height')).toBe('200');

    fireEvent.pointerDown(grip, pointerInit({ clientX: 100, clientY: 100 }));
    fireEvent.pointerMove(grip, pointerInit({ clientX: 100, clientY: 180 }));
    fireEvent.pointerUp(grip, pointerInit({ clientX: 100, clientY: 180, buttons: 0 }));

    expect(screen.getByTestId('markdown-field-editor').getAttribute('data-height')).toBe('280');
  });

  it('⭐ 往上拖 ⇒ 变矮，但**不低于** minHeight', () => {
    render(
      <MarkdownField value="" onChange={() => {}} defaultHeight={200} minHeight={150} />,
    );
    const grip = screen.getByTestId('markdown-field-resize-grip');

    fireEvent.pointerDown(grip, pointerInit({ clientX: 100, clientY: 300 }));
    fireEvent.pointerMove(grip, pointerInit({ clientX: 100, clientY: 100 }));
    fireEvent.pointerUp(grip, pointerInit({ clientX: 100, clientY: 100, buttons: 0 }));

    expect(screen.getByTestId('markdown-field-editor').getAttribute('data-height')).toBe('150');
  });

  it('⭐ 拖拽把手不会把浏览器原生选中/滚动手势带进来', () => {
    render(<MarkdownField value="" onChange={() => {}} />);
    const grip = screen.getByTestId('markdown-field-resize-grip');
    expect(grip.style.touchAction).toBe('none');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G48 · 拖拽带动弹窗宽度
// ─────────────────────────────────────────────────────────────────────────────

describe('G48 —— 拖拽把手能带动弹窗宽度', () => {
  it('⭐⭐ 往右拖 ⇒ 弹窗变宽（markdown 在窄栏里挤不开）', () => {
    renderModal();
    const card = screen.getByTestId('task-modal-card');
    expect(card.style.width).toBe('540px');

    const grip = screen.getByTestId('markdown-field-resize-grip');
    fireEvent.pointerDown(grip, pointerInit({ clientX: 400, clientY: 300 }));
    fireEvent.pointerMove(grip, pointerInit({ clientX: 500, clientY: 300 }));
    fireEvent.pointerUp(grip, pointerInit({ clientX: 500, clientY: 300, buttons: 0 }));

    expect(screen.getByTestId('task-modal-card').style.width).toBe('640px');
  });

  it('⭐ 往左拖不得小于最小宽度 540px', () => {
    renderModal();
    const grip = screen.getByTestId('markdown-field-resize-grip');
    fireEvent.pointerDown(grip, pointerInit({ clientX: 400, clientY: 300 }));
    fireEvent.pointerMove(grip, pointerInit({ clientX: 100, clientY: 300 }));
    fireEvent.pointerUp(grip, pointerInit({ clientX: 100, clientY: 300, buttons: 0 }));

    expect(screen.getByTestId('task-modal-card').style.width).toBe('540px');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G52 · 拖拽会话的实现方式（真机实测钉死）
// ─────────────────────────────────────────────────────────────────────────────

describe('G52 —— 拖拽会话挂在 window 上（实测 setPointerCapture 在本环境不生效）', () => {
  it('⭐⭐ 不许依赖 setPointerCapture', () => {
    // ⭐ 真机实测（2026-11-17，浏览器真实鼠标拖拽）：
    //   `setPointerCapture` **没有生效** —— 探针显示 pointermove 的 target
    //   从把手一路变成下面的 DIV ⇒ 事件根本没回到把手 ⇒ 高度纹丝不动。
    //   ⇒ 改用 window 级监听（与 `components/common/columnResizeDrag.ts` 同款）。
    const src = sourceOf(MARKDOWN_FIELD_PATH);
    expect(src, '本环境下 setPointerCapture 不生效，不许再依赖它').not.toContain('setPointerCapture');
  });

  it('⭐ 拖拽的 move / up 监听挂在 window 上，且结束时会摘掉', () => {
    const src = sourceOf(MARKDOWN_FIELD_PATH);
    expect(src).toContain("window.addEventListener('pointermove'");
    expect(src).toContain("window.addEventListener('pointerup'");
    expect(src).toContain("window.removeEventListener('pointermove'");
    expect(src).toContain("window.removeEventListener('pointerup'");
  });
});
