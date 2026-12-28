/**
 * CreateEntryDialog.test.tsx — Plan fix-01 (v1.0.29) · hotfix-11
 *
 * 2026-09-10 hotfix-11 — pin the contract: a successful
 * `onConfirm` MUST close the dialog. Before the fix, the
 * success branch in `handleSubmit` only did
 * `setSubmitting(false)`; the dialog stayed mounted even
 * though the parent had already dispatched `loadDirectory`
 * (so the file tree refreshed, but the modal overlay lingered
 * and forced the user to click 取消 to see the result).
 * Failure must still keep the dialog open with the error
 * message so the user can correct the name and retry.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CreateEntryDialog } from './CreateEntryDialog';

describe('CreateEntryDialog (hotfix-11)', () => {
  it('closes the dialog on successful onConfirm (folder)', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(
      <CreateEntryDialog kind="folder" defaultName="新建文件夹" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith('新建文件夹');
  });

  it('closes the dialog on successful onConfirm (file)', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(
      <CreateEntryDialog kind="file" defaultName="未命名.md" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });

  it('keeps the dialog open when onConfirm rejects (folder)', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('disk full'));
    const onCancel = vi.fn();
    render(
      <CreateEntryDialog kind="folder" defaultName="新建文件夹" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    // Wait for the rejected promise's catch to land in
    // setError; the dialog must NOT close on failure.
    await waitFor(() => expect(screen.getByText('创建文件夹失败')).toBeInTheDocument());
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('keeps the dialog open when onConfirm rejects (file)', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('eacces'));
    const onCancel = vi.fn();
    render(
      <CreateEntryDialog kind="file" defaultName="未命名.md" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() => expect(screen.getByText('创建文件失败')).toBeInTheDocument());
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('rejects empty names without calling onConfirm or onCancel', () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(<CreateEntryDialog kind="folder" defaultName="" onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByText('名称不能为空')).toBeInTheDocument();
  });

  it('rejects names containing "/"', () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(
      <CreateEntryDialog kind="folder" defaultName="bad/name" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('名称不能包含斜杠')).toBeInTheDocument();
  });

  it('Escape closes the dialog (unchanged baseline)', () => {
    const onCancel = vi.fn();
    render(<CreateEntryDialog kind="folder" defaultName="x" onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.keyDown(screen.getByPlaceholderText('例如 docs'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
