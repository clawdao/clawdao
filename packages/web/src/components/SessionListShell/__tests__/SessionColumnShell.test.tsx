/**
 * SessionColumnShell.test.tsx —— 会话列共享外壳的行为量具。
 *
 * 批注 2026-12-13 三次：「会话列表栏可以折叠进左侧边沿」⇒ 外壳必须：
 *   G1 展开态渲染 children + 拖宽手柄；
 *   G2 点折叠把手 ⇒ 收成左侧窄轨、children 卸载、状态落 localStorage；
 *   G3 点窄轨上的展开按钮 ⇒ 恢复 children；
 *   G4 折叠状态跨挂载持久化（重启语义）。
 * `SessionGroupHeader` 的「+ 为应用建会话」也在这里一起锁（G5）。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SessionColumnShell } from '../SessionColumnShell';
import { SessionGroupHeader } from '../SessionGroupHeader';

describe('SessionColumnShell —— 会话列共享外壳（批注 2026-12-13 三次）', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  const renderShell = () =>
    render(
      <SessionColumnShell storageKey="test:shell" defaultWidth={300} testId="shell">
        <div data-testid="shell-children">列表内容</div>
      </SessionColumnShell>,
    );

  it('G1 展开态：渲染 children + 拖宽手柄 + 折叠把手', () => {
    renderShell();
    expect(screen.getByTestId('shell')).toBeTruthy();
    expect(screen.getByTestId('shell-children')).toBeTruthy();
    expect(screen.getByTestId('shell-collapse')).toBeTruthy();
  });

  it('G2 点折叠把手 ⇒ 收成窄轨、children 卸载、状态落 localStorage', () => {
    renderShell();
    fireEvent.click(screen.getByTestId('shell-collapse'));
    expect(screen.queryByTestId('shell-children')).toBeNull();
    expect(screen.queryByTestId('shell')).toBeNull();
    expect(window.localStorage.getItem('test:shell:collapsed')).toBe('1');
  });

  it('G3 折叠态点展开按钮 ⇒ children 回来、折叠标记清掉', () => {
    window.localStorage.setItem('test:shell:collapsed', '1');
    renderShell();
    expect(screen.queryByTestId('shell-children')).toBeNull();
    fireEvent.click(screen.getByTitle('展开会话列表'));
    expect(screen.getByTestId('shell-children')).toBeTruthy();
    expect(window.localStorage.getItem('test:shell:collapsed')).toBe('0');
  });

  it('G4 折叠状态跨挂载持久化（重启语义）', () => {
    window.localStorage.setItem('test:shell:collapsed', '1');
    const unmount = renderShell().unmount;
    unmount();
    renderShell();
    expect(screen.queryByTestId('shell-children')).toBeNull();
  });
});

describe('SessionGroupHeader —— 应用分组头（老板页 / 员工页共享）', () => {
  const base = (overrides: Partial<React.ComponentProps<typeof SessionGroupHeader>> = {}) => ({
    name: 'ddn-hub',
    collapsed: false,
    onToggle: vi.fn(),
    ...overrides,
  });

  it('G5 点「+」⇒ 触发 onCreateSession 且不冒泡成折叠开关', () => {
    const onCreateSession = vi.fn();
    const onToggle = vi.fn();
    render(
      <SessionGroupHeader
        {...base({ onCreateSession, onToggle })}
        createSessionTestId="group-create-session"
      />,
    );
    fireEvent.click(screen.getByTestId('group-create-session'));
    expect(onCreateSession).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('G6 点名称行 ⇒ 触发折叠开关；不传 onCreateSession ⇒ 不渲染「+」', () => {
    const onToggle = vi.fn();
    render(<SessionGroupHeader {...base({ onToggle })} />);
    fireEvent.click(screen.getByRole('button', { name: /ddn-hub/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('group-create-session')).toBeNull();
  });
});
