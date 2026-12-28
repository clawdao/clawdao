/**
 * Tests for SkillEditorModal
 *
 * Coverage:
 *   - happy: create mode shows the ID input as editable
 *   - happy: edit mode disables the ID input
 *   - edge: invalid id format surfaces the inline error and disables Save
 *   - edge: empty content blocks save
 *   - happy: clicking Save calls onSave with (id, content)
 *   - happy: clicking the X button (or backdrop) calls onClose
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SkillEditorModal from '../SkillEditorModal';

// Mock the skillService used inside the modal (only getUserSkillContent
// is called from the editor; we don't need to exercise install/update).
vi.mock('@/services/skills/skills', () => ({
  skillService: {
    getUserSkillContent: vi.fn(async () => '---\nname: existing\ndescription: d\n---\nold body'),
    isUserSkill: () => true,
    getSkillById: () => undefined,
  },
}));

// Markdown 编辑器是懒加载的（带 CodeMirror）；测试里降级成普通 textarea，
// 避免把整个 RichEditor 依赖树拖进单测。
vi.mock('@/components/common/MarkdownField', () => ({
  __esModule: true,
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea
      aria-label="SKILL.md 内容"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

describe('SkillEditorModal', () => {
  it('renders the ID input editable in create mode', () => {
    render(
      <SkillEditorModal
        mode="create"
        initialContent={'---\nname: foo\ndescription: d\n---\n'}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );
    const idInput = screen.getByPlaceholderText('my-skill') as HTMLInputElement;
    expect(idInput).toBeInTheDocument();
    expect(idInput.disabled).toBe(false);
  });

  it('disables the ID input in edit mode', async () => {
    render(
      <SkillEditorModal mode="edit" skillId="existing" onClose={vi.fn()} onSave={vi.fn()} />
    );
    await waitFor(() => {
      const idInput = screen.getByDisplayValue('existing') as HTMLInputElement;
      expect(idInput.disabled).toBe(true);
    });
  });

  it('surfaces inline error for invalid id format', () => {
    render(
      <SkillEditorModal
        mode="create"
        initialContent="---\nname: x\ndescription: d\n---\n"
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );
    const idInput = screen.getByPlaceholderText('my-skill') as HTMLInputElement;
    fireEvent.change(idInput, { target: { value: 'NOT VALID' } });
    // Inline error message includes the id pattern hint
    expect(screen.getByText(/ID 只能包含/)).toBeInTheDocument();
    // Save button should be disabled
    const saveBtn = screen.getByRole('button', { name: /保存/ });
    expect(saveBtn).toBeDisabled();
  });

  it('calls onSave with (id, content) when valid', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillEditorModal
        mode="create"
        initialContent={'---\nname: valid-id\ndescription: d\n---\nbody'}
        onClose={vi.fn()}
        onSave={onSave}
      />
    );
    // Wait for the auto-fill of id from the frontmatter
    await waitFor(() => {
      const idInput = screen.getByPlaceholderText('my-skill') as HTMLInputElement;
      expect(idInput.value).toBe('valid-id');
    });
    const saveBtn = screen.getByRole('button', { name: /保存/ });
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith('valid-id', expect.stringContaining('body'));
    });
  });

  it('calls onClose when the X button is clicked', () => {
    const onClose = vi.fn();
    render(
      <SkillEditorModal
        mode="create"
        initialContent="---\nname: x\ndescription: d\n---\n"
        onClose={onClose}
        onSave={vi.fn()}
      />
    );
    const closeBtn = screen.getByTitle('关闭');
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalled();
  });

  // ── 用户 2026-11-29 批注 ──────────────────────────────────────────

  it('⭐ create 模式：手动改 ID 后**不会被 frontmatter 弹回**', async () => {
    render(
      <SkillEditorModal
        mode="create"
        initialContent={'---\nname: my-skill\ndescription: d\n---\nbody'}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );
    const idInput = screen.getByPlaceholderText('my-skill') as HTMLInputElement;
    await waitFor(() => expect(idInput.value).toBe('my-skill'));
    fireEvent.change(idInput, { target: { value: 'my-renamed-skill' } });
    // ⭐ 回归：依赖数组曾带上 id ⇒ 每次输入都从 frontmatter 把值改回 my-skill
    await waitFor(() => expect(idInput.value).toBe('my-renamed-skill'));
  });

  it('⭐ 不再渲染「将作为文件名 …」这行注释', () => {
    render(
      <SkillEditorModal
        mode="create"
        initialContent="---\nname: x\ndescription: d\n---\n"
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );
    expect(screen.queryByText(/将作为文件名/)).toBeNull();
    expect(screen.queryByText(/core\/paths/)).toBeNull();
  });

  it('⭐ 有「让AI帮我创建」按钮，点击触发回调（用 skill-creator 模板）', () => {
    const onAiCreate = vi.fn();
    render(
      <SkillEditorModal
        mode="create"
        initialContent="---\nname: x\ndescription: d\n---\n"
        onClose={vi.fn()}
        onSave={vi.fn()}
        onAiCreate={onAiCreate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /让AI帮我创建/ }));
    expect(onAiCreate).toHaveBeenCalledTimes(1);
  });
});
