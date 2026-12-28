/**
 * ChatShell.mention.test.tsx — v1.0.32
 *
 * `@` 资源选择器的接线锁。纯函数（activeMentionRange / applyMention）
 * 在 components/chat/__tests__/mention.test.ts 里；这里只管「打字触发 →
 * 菜单渲染 → 键盘选中 → 文本插回输入框」这条链路，因为最容易断的正是
 * 接线，不是算法。
 *
 * 特别钉住键盘：焦点始终在 textarea 上，所以菜单必须用 document capture
 * 阶段监听才能吃到 ↑↓/Enter —— SlashCommandMenu 挂在自身 div 的
 * onKeyDown 拿不到事件，那个菜单实际只能鼠标点，别把这个坑复制过来。
 */
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import { ChatInput, type ChatInputProps } from '../ChatShell';
import projectReducer from '../../../store/slices/project.slice';

const FILES = [
  { name: 'docs', path: 'docs', is_dir: true, size: 0, modified_at: '', extension: null },
  {
    name: 'notes.md',
    path: 'docs/notes.md',
    is_dir: false,
    size: 12,
    modified_at: '',
    extension: 'md',
  },
];

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'list_directory' ? FILES : [])),
  isTauriMode: () => false,
}));

vi.mock('../../../services/project/resolveSessionCwd', () => ({
  resolveSessionCwd: async (opts?: { projectId?: string }) =>
    opts?.projectId ? '/ws/demo' : '/ws/fallback',
}));

/**
 * 受控 harness —— ChatInput 是纯受控组件，插值时要读 `value`，宿主不把
 * 新值写回去的话 `applyMention` 拿到的永远是空串。真实宿主（ceo-chat /
 * SessionPanel）都用 useState，这里必须复现。
 */
function mount(props: Partial<ChatInputProps> = {}, preloaded?: unknown[]) {
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  const store = configureStore({
    reducer: { project: projectReducer },
    preloadedState: preloaded
      ? ({ project: { projects: preloaded, activeProjectId: null, loading: false, error: null } } as never)
      : undefined,
  });
  function Harness() {
    const [v, setV] = useState('');
    return (
      <ChatInput
        {...props}
        value={v}
        onChange={(n) => {
          setV(n);
          onChange(n);
        }}
        onSubmit={onSubmit}
        isProcessing={false}
      />
    );
  }
  const { container } = render(
    <Provider store={store}>
      <Harness />
    </Provider>,
  );
  const ta = container.querySelector('textarea') as HTMLTextAreaElement;
  return { ta, onChange, onSubmit };
}

/** 敲字：直接派发 change（React onChange 走 input 事件），光标落到末尾。 */
function type(ta: HTMLTextAreaElement, next: string) {
  fireEvent.change(ta, { target: { value: next, selectionStart: next.length } });
}

describe('@ 资源选择器', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('打 `@` 会弹出菜单，列出会话目录下的条目', async () => {
    const { ta } = mount();
    type(ta, '@');
    await waitFor(() => expect(document.body.textContent).toContain('notes.md'));
    expect(document.body.textContent).toContain('docs');
    expect(document.body.textContent).toContain('项目文件');
  });

  it('打普通文字不弹菜单', async () => {
    const { ta } = mount();
    type(ta, 'hello');
    await waitFor(() => expect(document.body.textContent).not.toContain('项目文件'));
  });

  it('邮箱里的 @ 不弹（前面是字母，不是空白）', async () => {
    const { ta } = mount();
    type(ta, 'ping me at a@b.com');
    await waitFor(() => expect(document.body.textContent).not.toContain('项目文件'));
  });

  it('↑↓/Enter 能选中并插回 `@路径 `，且光标落在末尾', async () => {
    const { ta, onChange } = mount();
    type(ta, '看下 @');

    await waitFor(() => expect(document.body.textContent).toContain('项目文件'));
    // 目录排在文件前面（list_directory 的排序），↓ 一次到 notes.md。
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });

    // 插入后光标应该停在 token 末尾（后面继续打字不该跑到行首）
    await waitFor(() => expect(ta.value).toBe('看下 @docs/notes.md '));
    expect(onChange).toHaveBeenLastCalledWith('看下 @docs/notes.md ');
    expect(ta.selectionStart).toBe(ta.value.length);
    // 菜单关掉
    await waitFor(() => expect(document.body.textContent).not.toContain('项目文件'));
  });

  it('Esc 关掉菜单但不改文本', async () => {
    const { ta } = mount();
    type(ta, '@');
    await waitFor(() => expect(document.body.textContent).toContain('项目文件'));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(document.body.textContent).not.toContain('项目文件'));
    expect(ta.value).toBe('@');
  });

  it('Enter 在菜单开着时被菜单吃掉，不会把半截 `@` 当消息发出去', async () => {
    const { ta } = mount();
    type(ta, '@');
    await waitFor(() => expect(document.body.textContent).toContain('项目文件'));

    const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  /**
   * 「属性 + 路径」——应用没有可直接定位的文件路径，光一个名字 LLM 认不出
   * 它是应用还是技能，所以 token 必须带 `app:` 前缀 + 绝对路径。
   */
  it('应用插的是 `@app:绝对路径 `，不是裸名字', async () => {
    const { ta } = mount({}, [
      {
        id: 'app-1',
        name: '口播视频工厂',
        path: '/Users/me/ClawDao/apps/kb',
        status: 'active',
        pinned: false,
        updatedAt: '2026-09-01T00:00:00.000Z',
      },
    ]);
    type(ta, '@');

    await waitFor(() => expect(document.body.textContent).toContain('口播视频工厂'));
    fireEvent.click(screen.getByText('口播视频工厂'));

    await waitFor(() => expect(ta.value).toBe('@app:/Users/me/ClawDao/apps/kb '));
  });

  /**
   * 文件根必须是**当前应用**目录。CEO 会话不在 `state.session.sessions`
   * 里（住 `ceoChat.sessions`），只传 sessionId 时 resolveSessionCwd 会一路
   * 落到 ⑤ 默认工作区 —— 那时列出来的是 `~/ClawDao/` 而不是应用文件。
   */
  it('文件根取 projectId 对应的应用目录，不是默认工作区', async () => {
    const invokeMock = (await import('../../../services/tauri')).invoke as unknown as ReturnType<
      typeof vi.fn
    >;
    const { ta } = mount({ projectId: 'app-1' });
    type(ta, '@');

    await waitFor(() => expect(document.body.textContent).toContain('项目文件'));
    expect(invokeMock).toHaveBeenCalledWith('list_directory', { root: '/ws/demo', path: '.' });
  });

  it('没有 projectId 时回落默认工作区（保持旧行为）', async () => {
    const invokeMock = (await import('../../../services/tauri')).invoke as unknown as ReturnType<
      typeof vi.fn
    >;
    const { ta } = mount();
    type(ta, '@');

    await waitFor(() => expect(document.body.textContent).toContain('项目文件'));
    expect(invokeMock).toHaveBeenCalledWith('list_directory', { root: '/ws/fallback', path: '.' });
  });
});
