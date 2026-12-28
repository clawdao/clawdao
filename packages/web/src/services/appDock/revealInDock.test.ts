/**
 * revealInDock — 「点产物 chip 后在 Dock 里定位文件」的回归锁。
 *
 * 用户报的现象：点 chip 后 Dock 打开、文件在目录树里，但预览区还是
 * "选择一个文件以预览"。根因是 pendingOpen 的消费者只 setCurrentPath
 * （且传的是**文件**路径，当目录导航），`reveal:'preview'` 字段没人读。
 */
import { describe, it, expect, vi } from 'vitest';
import { fsEntryFromPath, parentDirOf, revealPendingPathInScope } from './revealInDock';

describe('parentDirOf', () => {
  it('文件 → 父目录（相对 root）', () => {
    expect(parentDirOf('/app/docs/a.md', '/app')).toBe('docs');
    expect(parentDirOf('/app/deep/nested/a.md', '/app')).toBe('deep/nested');
  });

  it('root 下的文件 → "."（不要导航进文件本身）', () => {
    expect(parentDirOf('/app/a.md', '/app')).toBe('.');
  });

  it('root 带尾斜杠也正确', () => {
    expect(parentDirOf('/app/docs/a.md', '/app/')).toBe('docs');
  });
});

describe('fsEntryFromPath', () => {
  it('合成 previewFile 需要的 FsEntry（name/path/extension）', () => {
    const e = fsEntryFromPath('/app/docs/report.md');
    expect(e).toEqual({
      name: 'report.md',
      path: '/app/docs/report.md',
      is_dir: false,
      size: 0,
      modified_at: '',
      extension: 'md',
    });
  });

  it('无扩展名 / 点开头文件名不误判扩展名', () => {
    expect(fsEntryFromPath('/app/Makefile').extension).toBeNull();
    // dotfile 不算"扩展名"（点在第 0 位）
    expect(fsEntryFromPath('/app/.gitignore').extension).toBeNull();
  });

  it('中文名与空格路径安全', () => {
    expect(fsEntryFromPath('/Users/x/选题智能体/触发词手册.md').name).toBe('触发词手册.md');
    expect(fsEntryFromPath('/Users/x/我的 文档/带空格 的文件.md').name).toBe('带空格 的文件.md');
  });
});

describe('revealPendingPathInScope — pendingOpen 消费共享逻辑', () => {
  // 测试环境 tryCanonicalize 拿不到 Tauri ⇒ isDir=null ⇒ 按文件处理
  //（与 2026-11-23 前的旧行为一致）。
  it('文件：进父目录 + reveal=preview 时塞预览', async () => {
    const dispatch = vi.fn();
    await revealPendingPathInScope({
      absPath: '/app/outputs/cover/prompt.txt',
      root: '/app',
      scope: 'current-app',
      reveal: 'preview',
      dispatch,
    });
    const paths = dispatch.mock.calls.map((c) => c[0]);
    expect(paths).toContainEqual({
      type: expect.stringContaining('setCurrentPath'),
      payload: { scope: 'current-app', path: 'outputs/cover' },
    });
    expect(paths).toContainEqual({
      type: expect.stringContaining('setPreviewFile'),
      payload: { scope: 'current-app', file: expect.objectContaining({ path: '/app/outputs/cover/prompt.txt' }) },
    });
  });

  it('文件：reveal ≠ preview 时只导航不预览', async () => {
    const dispatch = vi.fn();
    await revealPendingPathInScope({
      absPath: '/app/a.md',
      root: '/app',
      scope: 'space',
      reveal: 'reveal-in-tree',
      dispatch,
    });
    const paths = dispatch.mock.calls.map((c) => c[0]);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toEqual({
      type: expect.stringContaining('setCurrentPath'),
      payload: { scope: 'space', path: '.' },
    });
  });

  it('Windows 反斜杠绝对路径的 rel 归一化（isDir 不可知时仍走文件分支）', async () => {
    const dispatch = vi.fn();
    await revealPendingPathInScope({
      absPath: 'C:\\app\\outputs\\cover\\f.png',
      root: 'C:\\app',
      scope: 'current-app',
      reveal: 'preview',
      dispatch,
    });
    const paths = dispatch.mock.calls.map((c) => c[0]);
    expect(paths).toContainEqual({
      type: expect.stringContaining('setCurrentPath'),
      payload: { scope: 'current-app', path: 'outputs/cover' },
    });
  });
});
