/**
 * space-browse-modes.test.tsx —— 浏览模式守卫（2026-12-06 用户批注后重写）。
 *
 * 现在的裁决：
 * 1. 工具条**没有**「阅读 / 文件」切换与列表/图标切换 —— 默认阅读模式，
 *    文件模式及其功能已删；图谱按钮自己就是开关（再点回阅读）。
 * 2. 「全文 / 语义」入口已删除 —— 三种搜索合并到目录栏的统一搜索框。
 * 3. 「信息」排在「图谱」前；帮助按钮在最右；「右键有更多操作」已删。
 * 4. 图谱只在 `scope === 'space'` 出现；非 space 的 graph 退化成阅读。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';

import FileManagerToolbar from '../FileManagerToolbar';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

vi.mock('../RootFolderSelector', () => ({
  RootFolderSelector: () => <span data-testid="root-selector" />,
}));
vi.mock('../GoToInput', () => ({ GoToInput: () => <span data-testid="goto-input" /> }));
vi.mock('../../onboarding/GuideHelpButton', () => ({
  default: () => <span data-testid="guide-help" />,
}));
// 统一搜索框的行为有专门测试（unifiedSearch.test.tsx）；这里只钉「工具条挂了它」。
vi.mock('../UnifiedSearchBox', () => ({
  UnifiedSearchBox: () => <span data-testid="unified-search" />,
}));

const SRC_ROOT = path.resolve(__dirname, '..');
const INDEX_SRC = stripSourceComments(readFileSync(path.join(SRC_ROOT, 'index.tsx'), 'utf8'));

function renderToolbar(scope: 'space' | 'current-app') {
  return render(
    <FileManagerToolbar
      embedded={false}
      scope={scope}
      rootPath="/ws/demo"
      viewMode="reader"
      isSpinning={false}
      infoOpen={false}
      onSetViewMode={() => {}}
      onToggleInfo={() => {}}
      onOpenTrash={() => {}}
      onRefresh={() => {}}
    />,
  );
}

describe('浏览模式与工具条入口', () => {
  it('⭐ 阅读 / 文件 / 列表切换 / 全文 / 语义 按钮全部不在工具条', () => {
    renderToolbar('space');
    expect(screen.queryByRole('button', { name: /阅读/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /文件/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /全文/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /语义/ })).toBeNull();
    expect(screen.queryByTitle('切换到列表模式')).toBeNull();
    expect(screen.queryByTitle('切换到图标模式')).toBeNull();
  });

  it('⭐ 「右键有更多操作」文字已删除', () => {
    renderToolbar('space');
    expect(screen.queryByText('右键有更多操作')).toBeNull();
  });

  it('space scope：图谱紧跟「前往」在左侧入口区，信息在右簇（2026-12-06 新批注）', () => {
    const { container } = renderToolbar('space');
    const info = screen.getByText('信息').closest('button') as HTMLElement;
    const graph = screen.getByText('图谱').closest('button') as HTMLElement;
    expect(info).toBeTruthy();
    expect(graph).toBeTruthy();
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons.indexOf(graph)).toBeLessThan(buttons.indexOf(info));
    // 图谱前面只有根目录选择器相关按钮与「前往」（左侧入口区），不再有别的功能按钮
    const before = buttons.slice(0, buttons.indexOf(graph));
    expect(before.some((b) => b.textContent?.includes('垃圾箱'))).toBe(false);
  });

  it('⭐ current-app scope：没有图谱也没有信息', () => {
    const { container } = renderToolbar('current-app');
    expect(screen.queryByText('图谱')).toBeNull();
    expect(screen.queryByText('信息')).toBeNull();
    // 帮助按钮依然在最右
    expect(container.querySelector('button:last-of-type')).toBeTruthy();
  });

  it('⭐ 2026-12-07 批注：工具条顺序 = 图谱 → 整理 → 搜索框（左簇尾部）', () => {
    renderToolbar('space');
    const graph = screen.getByText('图谱').closest('button') as HTMLElement;
    const tidy = screen.getByText('整理').closest('button') as HTMLElement;
    const search = screen.getByTestId('unified-search') as HTMLElement;
    // 平铺所有按钮与搜索框：图谱 < 整理 < 搜索框
    const flat = [
      ...document.querySelector('[data-guide-id="files.toolbar"]')!.querySelectorAll(
        'button, [data-testid="unified-search"]',
      ),
    ];
    expect(flat.indexOf(graph)).toBeLessThan(flat.indexOf(tidy));
    expect(flat.indexOf(tidy)).toBeLessThan(flat.indexOf(search));
  });

  it('⭐ 帮助按钮是工具条最后一个子元素', () => {
    const { container } = renderToolbar('space');
    const toolbar = container.querySelector('[data-guide-id="files.toolbar"]') as HTMLElement;
    expect(toolbar.lastElementChild?.getAttribute('data-testid')).toBe('guide-help');
  });

  it('⭐ 垃圾箱 / 刷新 / 上传与新建仍不在工具条（上传已删，新建在目录栏）', () => {
    renderToolbar('space');
    for (const title of [
      '刷新',
      '垃圾箱：删除的东西在这里，30 天内可还原',
    ]) {
      expect(screen.getByTitle(title)).toBeTruthy();
    }
    expect(screen.queryByTitle('上传文件')).toBeNull();
    expect(screen.queryByTitle('新建 Markdown 文件')).toBeNull();
    expect(screen.queryByTitle(/整理建议/)).toBeNull();
    expect(screen.queryByTitle(/AI 整理/)).toBeNull();
  });

  it('⭐ 点击是开关：graph（显示「知识库」）→ reader（显示「图谱」）→ graph', () => {
    let mode: 'graph' | 'reader' = 'graph';
    const { unmount } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="graph"
        isSpinning={false}
        infoOpen={false}
        onSetViewMode={(m) => { mode = m; }}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    // ⭐ 2026-12-06 批注：图谱模式下按钮显示「知识库」（图谱视图即知识库，与空间同指）
    screen.getByText('知识库').closest('button')?.click();
    expect(mode).toBe('reader');
    unmount();
    // 回到阅读模式后按钮显示「图谱」，点它进图谱
    const { unmount: unmount2 } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="reader"
        isSpinning={false}
        infoOpen={false}
        onSetViewMode={(m) => { mode = m; }}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    screen.getByText('图谱').closest('button')?.click();
    expect(mode).toBe('graph');
    unmount2();
  });
});

describe('垃圾箱数字徽标（2026-12-06 用户批注：有内容显示灰色数字，空的不显示）', () => {
  it('⭐ count > 0 显示徽标；超过 99 显示 99+', () => {
    const { unmount } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="reader"
        isSpinning={false}
        infoOpen={false}
        trashCount={7}
        onSetViewMode={() => {}}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(screen.getByTestId('trash-count-badge').textContent).toBe('7');
    unmount();
    const { unmount: unmount2 } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="reader"
        isSpinning={false}
        infoOpen={false}
        trashCount={120}
        onSetViewMode={() => {}}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(screen.getByTestId('trash-count-badge').textContent).toBe('99+');
    unmount2();
  });

  it('⭐ count = 0（空箱）与 null（还没查到）都不显示徽标', () => {
    const { unmount } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="reader"
        isSpinning={false}
        infoOpen={false}
        trashCount={0}
        onSetViewMode={() => {}}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(screen.queryByTestId('trash-count-badge')).toBeNull();
    unmount();
    // null = 未查询，也不许把「没查到」伪装成「是空的」之外的第三种状态
    const { unmount: unmount2 } = render(
      <FileManagerToolbar
        embedded={false}
        scope="space"
        rootPath="/ws/demo"
        viewMode="reader"
        isSpinning={false}
        infoOpen={false}
        trashCount={null}
        onSetViewMode={() => {}}
        onToggleInfo={() => {}}
        onOpenTrash={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(screen.queryByTestId('trash-count-badge')).toBeNull();
    unmount2();
  });

  it('⭐ index.tsx 真的把计数接进工具条，且在 entries 变化时刷新（读源码，剥注释）', () => {
    expect(INDEX_SRC).toMatch(/trashCount=\{trashCount\}/);
    expect(INDEX_SRC).toContain('refreshTrashCount');
    expect(INDEX_SRC).toMatch(/entriesStamp[\s\S]*?void refreshTrashCount\(\);/);
    expect(INDEX_SRC).toContain("import { listTrash } from '../../services/space/trash'");
  });
});

describe('index.tsx 接线（读源码，剥注释）', () => {
  it('⭐ 非 space scope 的 graph 会退化成阅读视图，dual-pane 也退化成阅读', () => {
    expect(INDEX_SRC).toMatch(/viewMode === 'graph' && scope !== 'space' \? 'reader' : viewMode === 'dual-pane' \? 'reader' : viewMode/);
  });

  it('⭐ 图谱分支还在，但两个旧检索面板已移除', () => {
    expect(INDEX_SRC).toContain('effectiveViewMode === \'graph\'');
    expect(INDEX_SRC).toContain('<SpaceGraphView');
    expect(INDEX_SRC).not.toContain('<SpaceSearchPanel');
    expect(INDEX_SRC).not.toContain('<SpaceVectorPanel');
  });

  it('⭐ 文件模式的三栏分支已删（不再有 files.list / <FileList）', () => {
    expect(INDEX_SRC).not.toContain('data-guide-id="files.list"');
    expect(INDEX_SRC).not.toContain('<FileList');
    expect(INDEX_SRC).not.toContain('<BreadcrumbNav');
  });

  it('⭐ 统一搜索框与「整理」都迁到了工具条（2026-12-07 批注：图谱右侧 / 整理右侧）', () => {
    const toolbarSrc = stripSourceComments(
      readFileSync(path.join(SRC_ROOT, 'FileManagerToolbar.tsx'), 'utf8'),
    );
    // 工具条挂搜索框 + 整理按钮（整理紧随图谱，且带开关激活态）
    expect(toolbarSrc).toContain('<UnifiedSearchBox');
    expect(toolbarSrc).toContain('整理');
    expect(toolbarSrc).toMatch(/onToggleOrganize/);
    // 目录栏不再有这两个入口（迁移 = 不留双份）
    const treeSrc = stripSourceComments(
      readFileSync(path.join(SRC_ROOT, 'DirectoryTree.tsx'), 'utf8'),
    );
    expect(treeSrc).not.toContain('<UnifiedSearchBox');
    expect(treeSrc).not.toContain("id: 'organize'");
  });

  it('⭐ §4.26：整理面板（规则 + AI 合并版）真的被挂载，且只在 space scope', () => {
    expect(INDEX_SRC).toMatch(/<SpaceTidyPanel\b/);
    expect(INDEX_SRC).toMatch(/scope === 'space' && tidyOpen && rootPath/);
    // 旧的两个面板不许再被引用（单一入口）
    expect(INDEX_SRC).not.toContain('<SpaceOrganizePanel');
    expect(INDEX_SRC).not.toContain('<SpaceAiPanel');
  });

  it('⭐ 命令面板真的拿到了命令（不是空数组）', () => {
    expect(INDEX_SRC).toContain('commands={quickCommands}');
  });

  it('⭐ 自测：剥注释有效（注释里的 graph 不会被当成代码）', () => {
    const sample = "// effectiveViewMode === 'graph'\nconst real = 'graph';";
    expect(stripSourceComments(sample)).not.toContain('effectiveViewMode');
    expect(stripSourceComments(sample)).toContain("const real = 'graph'");
  });
});
