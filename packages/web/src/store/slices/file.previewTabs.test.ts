/**
 * file.slice 多标签页守卫（v1.0.33 / fix-51）。
 *
 * 用户反馈：右侧文件预览「一次性只能查看一个文件」，希望「每点击一个文件
 * 都能新建 Tab 页面」。
 *
 * 标签状态放在 `file.slice`（按 scope 隔离），这里钉住 reducer 的**全部**
 * 契约 —— UI（PreviewTabs / PreviewPanel）只负责展示：
 *   G1  打开第二个文件 ⇒ 追加标签，不替换；激活的是新文件
 *   G2  再次打开同一文件 ⇒ 复用（不重复、顺序不变）
 *   G3  绝对路径 vs 相对路径 ⇒ 归一到同一个标签
 *   G4  关当前标签 ⇒ 激活右邻（没有右邻取左邻），预览不会直接清空
 *   G5  关非当前标签 ⇒ 当前文件不变
 *   G6  关闭其他 / 关闭全部
 *   G7  关闭多标签偏好 ⇒ 退化成单文件，列表只剩当前一个
 *   G8  超过上限 ⇒ 淘汰最久打开的非当前标签
 *   G9  重命名 / 删除 ⇒ 标签跟着改 / 移除，并激活相邻标签
 *   G10 两个 scope 的标签互不串味
 *   G11 换 root 清标签；在目录间导航**不清**标签（否则标签留不住）
 *   G12 不变量：previewFile 非空 ⇒ 一定在 previewTabs 里
 */
import { describe, expect, it } from 'vitest';
import fileReducer, {
  activatePreviewTab,
  closeAllPreviewTabs,
  closeOtherPreviewTabs,
  closePreviewTab,
  deleteFiles,
  initialFileState,
  navigateUp,
  renameFile,
  setCurrentPath,
  setRootPath,
  setPreviewFile,
  type FileScopeState,
  type FsEntry,
} from './file.slice';

const ROOT = '/ws/app';

function entry(name: string, overrides: Partial<FsEntry> = {}): FsEntry {
  const dot = name.lastIndexOf('.');
  return {
    name,
    path: name,
    is_dir: false,
    size: 10,
    modified_at: '2026-10-31T00:00:00.000Z',
    extension: dot > 0 ? name.slice(dot + 1) : null,
    ...overrides,
  };
}

function withRoot(scope: 'space' | 'current-app' = 'space') {
  return fileReducer(undefined, setRootPath({ scope, path: ROOT }));
}

function scopeState(state: ReturnType<typeof withRoot>, scope: 'space' | 'current-app' = 'space') {
  return state.scopes[scope] as FileScopeState;
}

function openA(state: ReturnType<typeof withRoot>) {
  return fileReducer(state, setPreviewFile({ scope: 'space', file: entry('a.md') }));
}

describe('file slice —— 多标签页（fix-51）', () => {
  it('G1 打开第二个文件 ⇒ 追加标签（不替换），第二个成为当前文件', () => {
    let s = withRoot();
    s = openA(s);
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md') }));

    const scope = scopeState(s);
    expect(scope.previewTabs.map((t) => t.path)).toEqual(['a.md', 'b.md']);
    expect(scope.previewFile?.path).toBe('b.md');
    // 顺序稳定 = 用户找得到刚才那个标签
    expect(scope.previewTabs[0].name).toBe('a.md');
  });

  it('G2 再次打开已打开的文件 ⇒ 复用同一个标签（不重复、不重排）', () => {
    let s = withRoot();
    s = openA(s);
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md') }));
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('a.md') }));

    const scope = scopeState(s);
    expect(scope.previewTabs.map((t) => t.path)).toEqual(['a.md', 'b.md']);
    expect(scope.previewFile?.path).toBe('a.md');
  });

  it('G3 ⭐ 绝对路径（root 内）与相对路径归一到同一个标签', () => {
    let s = withRoot();
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('docs/a.md') }));
    s = fileReducer(
      s,
      setPreviewFile({ scope: 'space', file: entry('a.md', { path: `${ROOT}/docs/a.md` }) }),
    );

    const scope = scopeState(s);
    expect(scope.previewTabs).toHaveLength(1);
    expect(scope.previewTabs[0].path).toBe('docs/a.md');
    // previewFile 的 path 也被归一（否则「在访达中显示」会拼出 /root//abs）
    expect(scope.previewFile?.path).toBe('docs/a.md');
  });

  it('G4 关当前标签 ⇒ 激活右邻；没有右邻取左邻', () => {
    let s = withRoot();
    s = openA(s);
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md') }));
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('c.md') }));

    // 关中间那个（b）⇒ 右邻 c 顶上
    s = fileReducer(s, closePreviewTab({ scope: 'space', path: 'b.md' }));
    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['a.md', 'c.md']);
    expect(scopeState(s).previewFile?.path).toBe('c.md');

    // 关最后一个（c）⇒ 没有右邻，取左邻 a
    s = fileReducer(s, closePreviewTab({ scope: 'space', path: 'c.md' }));
    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['a.md']);
    expect(scopeState(s).previewFile?.path).toBe('a.md');

    // 关上最后一个 ⇒ 回空态
    s = fileReducer(s, closePreviewTab({ scope: 'space', path: 'a.md' }));
    expect(scopeState(s).previewTabs).toEqual([]);
    expect(scopeState(s).previewFile).toBeNull();
  });

  it('G5 关非当前标签 ⇒ 当前文件不变', () => {
    let s = withRoot();
    s = openA(s);
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md') }));
    s = fileReducer(s, closePreviewTab({ scope: 'space', path: 'a.md' }));
    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['b.md']);
    expect(scopeState(s).previewFile?.path).toBe('b.md');
  });

  it('G6 关闭其他 / 关闭全部', () => {
    let s = withRoot();
    for (const name of ['a.md', 'b.md', 'c.md']) {
      s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry(name) }));
    }

    const others = fileReducer(s, closeOtherPreviewTabs({ scope: 'space', path: 'a.md' }));
    expect(scopeState(others).previewTabs.map((t) => t.path)).toEqual(['a.md']);
    // 关闭其他 ⇒ 被保留的那个成为当前文件
    expect(scopeState(others).previewFile?.path).toBe('a.md');

    const all = fileReducer(s, closeAllPreviewTabs('space'));
    expect(scopeState(all).previewTabs).toEqual([]);
    expect(scopeState(all).previewFile).toBeNull();
  });

  it('G7 关闭多标签偏好 ⇒ 单文件模式：列表只剩当前一个', () => {
    const prefs = { tabsEnabled: false, maxTabs: 10 };
    let s = withRoot();
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('a.md'), prefs }));
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md'), prefs }));

    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['b.md']);
    expect(scopeState(s).previewFile?.path).toBe('b.md');
  });

  it('G8 超过上限 ⇒ 淘汰**最久打开**的那一个（不淘汰当前文件）', () => {
    const prefs = { tabsEnabled: true, maxTabs: 3 };
    let s = withRoot();
    for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) {
      s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry(name), prefs }));
    }

    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'd.md']);
    expect(scopeState(s).previewFile?.path).toBe('d.md');
  });

  it('G9 重命名 ⇒ 标签跟着改名；删除 ⇒ 移除标签并激活相邻标签', () => {
    let s = withRoot();
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('a.md') }));
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('b.md') }));

    s = fileReducer(
      s,
      renameFile.fulfilled({ oldPath: 'a.md', newPath: 'a2.md' }, 'req', {
        rootPath: ROOT,
        oldPath: 'a.md',
        newPath: 'a2.md',
      }),
    );
    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['a2.md', 'b.md']);
    expect(scopeState(s).previewTabs[0].name).toBe('a2.md');

    // 删掉当前文件 b.md ⇒ 标签没了，预览落到相邻的 a2.md（不是清空）
    s = fileReducer(
      s,
      deleteFiles.fulfilled(['b.md'], 'req', { rootPath: ROOT, paths: ['b.md'] }),
    );
    expect(scopeState(s).previewTabs.map((t) => t.path)).toEqual(['a2.md']);
    expect(scopeState(s).previewFile?.path).toBe('a2.md');
  });

  it('G10 两个 scope 的标签互不串味', () => {
    let s = withRoot('space');
    s = fileReducer(s, setRootPath({ scope: 'current-app', path: '/ws/other' }));
    s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry('a.md') }));
    s = fileReducer(s, setPreviewFile({ scope: 'current-app', file: entry('x.md') }));

    expect(scopeState(s, 'space').previewTabs.map((t) => t.path)).toEqual(['a.md']);
    expect(scopeState(s, 'current-app').previewTabs.map((t) => t.path)).toEqual(['x.md']);
  });

  it('G11 换 root ⇒ 清标签；目录间导航 ⇒ 标签和预览都保留', () => {
    let s = openA(withRoot());
    s = fileReducer(s, setCurrentPath({ scope: 'space', path: 'docs' }));
    expect(scopeState(s).previewFile?.path).toBe('a.md');
    expect(scopeState(s).previewTabs).toHaveLength(1);

    s = fileReducer(s, navigateUp('space'));
    expect(scopeState(s).previewFile?.path).toBe('a.md');

    s = fileReducer(s, setRootPath({ scope: 'space', path: '/ws/another' }));
    expect(scopeState(s).previewTabs).toEqual([]);
    expect(scopeState(s).previewFile).toBeNull();
  });

  it('G12 不变量：previewFile 非空 ⇒ 一定在 previewTabs 里', () => {
    let s = withRoot();
    for (const name of ['a.md', 'b.md', 'c.png']) {
      s = fileReducer(s, setPreviewFile({ scope: 'space', file: entry(name) }));
      const scope = scopeState(s);
      if (scope.previewFile) {
        expect(scope.previewTabs.some((t) => t.path === scope.previewFile?.path)).toBe(true);
      }
    }
    // 激活任意标签后依然成立
    s = fileReducer(s, activatePreviewTab({ scope: 'space', path: 'a.md' }));
    const scope = scopeState(s);
    expect(scope.previewFile?.path).toBe('a.md');
    expect(scope.previewTabs.some((t) => t.path === 'a.md')).toBe(true);
  });

  it('初始状态：两个 scope 都有独立的 previewTabs 数组', () => {
    expect(initialFileState.scopes.space.previewTabs).not.toBe(
      initialFileState.scopes['current-app'].previewTabs,
    );
    expect(initialFileState.scopes.space.previewTabs).toEqual([]);
  });
});
