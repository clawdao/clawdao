/**
 * ProjectChip.test.tsx — v1.0.29-pi plan 23 stage 5
 *
 * Verifies the two-mode chip behavior:
 *  - `locked={true}`  → read-only, no CreateProjectMenu wrapper
 *  - `locked={false}` → wraps the trigger inside CreateProjectMenu (popover
 *                          opens on click, contains the three actions)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));

import projectReducer from '../../store/slices/project.slice';
import { ProjectChip } from './ProjectChip';
import { ProjectSettingsHostProvider } from '../../apps/project/components/ProjectSettingsHost';

function makeStore(active: { id: string; name: string; path: string } | null) {
  return configureStore({
    reducer: { project: projectReducer },
    preloadedState: {
      project: {
        projects: active
          ? [
              {
                id: active.id,
                name: active.name,
                path: active.path,
                description: '',
                sourceType: 'local' as const,
                tags: [],
                version: '1.0.0',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                pinned: false,
                status: 'active' as const,
              },
            ]
          : [],
        activeProjectId: active?.id ?? null,
        loading: false,
        error: null,
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ProjectChip', () => {
  it('locked=true renders a read-only chip with the active project name', () => {
    render(
      <Provider store={makeStore({ id: 'p', name: 'MyProject', path: '/work/p' })}>
        <ProjectChip locked />
      </Provider>
    );
    const chip = screen.getByTestId('project-chip-locked');
    expect(chip.textContent).toContain('MyProject');
    // pointer-events: none prevents the user from clicking to swap
    // projects. The tailwind class is on the rendered span.
    expect(chip.className).toMatch(/pointer-events-none/);
  });

  it('locked=true with no active project falls back to "空间"（默认知识库）', () => {
    // ⭐ v1.0.34 / plan 094 W1 —— 用户 2026-11-06 批注 ①：
    // 「这里默认是『无应用』，是否可以默认选择『空间』目录？这样默认把『空间』作为我的知识库」。
    // ⇒ 没有绑定应用时，chip 显示的是「**空间**」（默认知识库 = 空间根目录），
    //    **不再**是「无应用」。
    // ⇒ 断言必须跟着改，否则它守的就是**用户已经推翻**的旧口径。
    render(
      <Provider store={makeStore(null)}>
        <ProjectChip locked />
      </Provider>
    );
    const chip = screen.getByTestId('project-chip-locked');
    expect(chip.textContent).toContain('空间');
    expect(chip.textContent).not.toContain('无应用');
  });

  it('locked=false wraps a CreateProjectMenu trigger that opens on click', () => {
    render(
      <Provider store={makeStore({ id: 'p', name: 'MyProject', path: '/work/p' })}>
        {/* v1.0.32 — ProjectChip → CreateProjectMenu 调 useProjectSettings()，
            测试必须包 ProjectSettingsHostProvider 才能 render。 */}
        <ProjectSettingsHostProvider onSave={() => undefined}>
          <ProjectChip />
        </ProjectSettingsHostProvider>
      </Provider>
    );
    const trigger = screen.getByTestId('project-chip-trigger');
    expect(trigger.textContent).toContain('MyProject');
    fireEvent.click(trigger);
    // Popover actions visible after click
    expect(screen.getByText('新建空白应用')).toBeTruthy();
    expect(screen.getByText('使用现有文件夹')).toBeTruthy();
  });
});
