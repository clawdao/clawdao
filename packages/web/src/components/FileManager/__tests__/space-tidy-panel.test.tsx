/**
 * SpaceTidyPanel 守卫 —— plan 166 §4.26（L1 规则层 + L4 AI 整理合并后的唯一面板）。
 *
 * ⭐⭐ 这个面板的用户批注裁决是「**从文件状态出发**」，它承担七件**不能错**的事：
 *
 * 1. **状态机只有三个态，页签 = 状态，按钮 = 转移**：每行只有
 *    `[✓ 保留]` `[🗑 移入垃圾箱]` 两个按钮 —— 旧的「接受 / 已阅 / 忽略」全部消失；
 * 2. **保留（规则）** = 本机记 `kept`（下次扫描不再揪出），文件不动；
 *    **保留（AI actionable）** = `applyAiProposal` 真写盘（服务端全有或全无）；
 *    **保留（AI 仅提示）** = `decideAiProposal('acknowledged')` 只标记；
 * 3. **移入垃圾箱** = 既有 `deleteFiles`（进 `.trash/`，30 天可还原），不是永久删除；
 *    AI 行同时把提案记 `ignored`；
 * 4. **批量移入垃圾箱必须二次确认**；**去重**只删 `duplicate` 候选（每组保留一份）；
 * 5. 成稿未触碰 / 模型调用 0 次 / 索引没建过 / 截断 —— 四个「如实」一个都不能丢；
 * 6. 待处理超过一页 ⇒ 分页（12/页）；
 * 7. 决定持久化只走 `tidyDecisions`，删除只走 `deleteFiles`，AI 可否写入只看服务端
 *    `actionable`（源码守卫钉死）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import SpaceTidyPanel from '../SpaceTidyPanel';
import * as spaceOrganize from '../../../services/space/spaceOrganize';
import * as ai from '../../../services/space/spaceAiOrganize';
import * as spaceLinks from '../../../services/space/spaceLinks';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const mockDispatch = vi.fn();
/** 面板的模型下拉框数据源：两个 enabled 的 LLM 条目，active = DeepSeek。 */
const mockModelState = {
  entries: [
    {
      id: 'm-ds',
      name: 'DeepSeek',
      type: 'llm',
      enabled: true,
      defaultModel: 'deepseek-flash',
      models: ['deepseek-flash'],
    },
    {
      id: 'm-qwen',
      name: 'ollama (local)',
      type: 'llm',
      enabled: true,
      defaultModel: 'qwen3.5',
      models: ['qwen3.5'],
    },
  ],
  activeModelIds: { llm: 'm-ds', stt: null, tts: null, vision: null, image: null },
};
vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (fn: (s: unknown) => unknown) => fn({ model: mockModelState }),
}));

const mockDeleteFiles = vi.fn((payload: unknown) => ({ type: 'file/deleteFiles', payload }));
vi.mock('../../../store/slices/file.slice', () => ({ deleteFiles: (p: unknown) => mockDeleteFiles(p) }));

vi.mock('../../../services/space/spaceLinks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceLinks')>();
  return { ...actual, ensureSpaceIndexed: vi.fn() };
});

vi.mock('../../../services/space/spaceOrganize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceOrganize')>();
  return { ...actual, scanOrganizeSuggestions: vi.fn() };
});

vi.mock('../../../services/space/spaceAiOrganize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceAiOrganize')>();
  return {
    ...actual,
    fetchAiSettings: vi.fn(async () => ({ frequency: 'monthly' as const, updatedAt: null })),
    setAiFrequency: vi.fn(async (frequency: 'weekly' | 'monthly' | 'off') => ({
      frequency,
      updatedAt: null,
    })),
    fetchAiProposals: vi.fn(async () => [] as never),
    fetchAiRuns: vi.fn(async () => [] as never),
    runSpaceAiOrganize: vi.fn(),
    decideAiProposal: vi.fn(),
    applyAiProposal: vi.fn(),
  };
});

// 面板里挂了 L2 段；它自己的行为由 space-ai-classify-section.test.tsx 守，这里钉成惰性。
vi.mock('../../../services/space/spaceAiClassify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceAiClassify')>();
  return {
    ...actual,
    fetchClassifyStatus: vi.fn(async () => ({
      enabled: false,
      total: 0,
      classified: 0,
      pending: 0,
      excluded: { final: 0, empty: 0, tempArtifact: 0, ratedUseless: 0, unhashable: 0 },
      lastRun: null,
    })),
    setL2Enabled: vi.fn(),
    runSpaceAiClassify: vi.fn(),
  };
});

// ⭐ §4.29 —— 整理入口改走「先给说明、用户自己发」：服务整体 mock（跳转/取消都是外部边界）
vi.mock('../../../services/space/spaceAiDispatch', () => ({
  // 定时链路（weekly / monthly）仍在用派工；面板**不许**再调它（下面有守卫）
  dispatchSpaceAiOrganize: vi.fn(),
  pollTidyRunSettle: vi.fn(async () => 'done' as const),
  openTidySession: vi.fn(),
  prepareSpaceAiOrganize: vi.fn(),
  cancelTidyRun: vi.fn(async () => ({ ok: true, status: 'failed' })),
  entryToDispatchModel: vi.fn((entry: { defaultModel?: string; models?: string[] }) => ({
    provider: 'test-wire',
    name: entry.defaultModel || entry.models?.[0] || 'test-model',
  })),
}));

// ⭐ v1.0.38 —— 预填输入框走 hooks/useChatDraft 的单一真源（键只在那里拼）
vi.mock('../../../hooks/useChatDraft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/useChatDraft')>();
  return { ...actual, writeChatDraft: vi.fn(() => true) };
});

// ⭐ §4.35 —— 临时目录区块的读侧整体 mock（面板测试只关心面板自己的行为；
//   区块自己的行为由 space-tidy-temp-dirs.test.tsx 守）。默认空清单 ⇒ 区块不渲染。
vi.mock('../../../services/space/spaceTidyTempDirs', () => ({
  fetchTempDirs: vi.fn(async () => ({ ok: true, rootPath: '/ws/demo', dirs: [] })),
  unindexedCount: (d: { fileCount: number; indexedCount: number }) =>
    Math.max(0, d.fileCount - d.indexedCount),
}));

const mockScan = vi.mocked(spaceOrganize.scanOrganizeSuggestions);
const mockEnsureIndexed = vi.mocked(spaceLinks.ensureSpaceIndexed);
const mockProposals = vi.mocked(ai.fetchAiProposals);
const mockRuns = vi.mocked(ai.fetchAiRuns);
const mockDecide = vi.mocked(ai.decideAiProposal);
const mockApply = vi.mocked(ai.applyAiProposal);
import * as tidyDispatch from '../../../services/space/spaceAiDispatch';
import { writeChatDraft } from '../../../hooks/useChatDraft';
const mockDispatchRun = vi.mocked(tidyDispatch.dispatchSpaceAiOrganize);
const mockPrepare = vi.mocked(tidyDispatch.prepareSpaceAiOrganize);
const mockCancel = vi.mocked(tidyDispatch.cancelTidyRun);
const mockOpen = vi.mocked(tidyDispatch.openTidySession);
const mockWriteDraft = vi.mocked(writeChatDraft);

function candidate(
  filePath: string,
  over: Partial<spaceOrganize.SpaceOrganizeCandidate> = {},
): spaceOrganize.SpaceOrganizeCandidate {
  return {
    filePath,
    reasons: ['empty'],
    duplicateOf: null,
    size: 10,
    mtimeMs: 1,
    rating: null,
    maturity: 'draft',
    suggestion: 'trash',
    ...over,
  };
}

function proposal(over: Partial<ai.SpaceAiProposal>): ai.SpaceAiProposal {
  return {
    id: 'p1',
    runId: 'r1',
    kind: 'add-tags',
    actionable: true,
    status: 'pending',
    title: '给 2 个文件补标签',
    reason: '正文有明确主题词',
    files: ['x.md', 'y.md'],
    payload: {},
    result: null,
    createdAt: '2026-12-06T10:00:00Z',
    decidedAt: null,
    ...over,
  } as ai.SpaceAiProposal;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mockDispatch.mockReset();
  mockDispatch.mockReturnValue({ unwrap: () => Promise.resolve() });
  mockEnsureIndexed.mockResolvedValue(false);
  mockScan.mockResolvedValue({
    rootPath: '/ws/demo',
    indexedFiles: 12,
    candidates: [candidate('blank.md'), candidate('notes/copy.md', { reasons: ['duplicate'], duplicateOf: 'notes/orig.md' })],
    ruleCounts: {
      'rated-useless': 0,
      'temp-artifact': 0,
      empty: 1,
      duplicate: 1,
      'stale-orphan': 0,
    },
    skippedFinal: 3,
    skippedUseful: 0,
    truncated: false,
    truncatedBy: null,
    staleDays: 180,
    maxCandidates: 200,
    modelCalls: 0,
  });
  mockProposals.mockResolvedValue([] as never);
  mockRuns.mockResolvedValue([] as never);
  mockDecide.mockImplementation(async (_id, decision) =>
    proposal({ id: 'p1', status: decision === 'ignored' ? 'ignored' : 'acknowledged' }),
  );
  mockApply.mockImplementation(async (id) => ({
    proposalId: id,
    status: 'applied',
    changed: [],
    result: 'ok',
    proposal: proposal({ id, status: 'applied' }),
  }));
  // ⭐ §4.29 —— 手动整理默认走 prepare（不派工）：返回任务说明 + 整理员会话 key
  mockPrepare.mockResolvedValue({
    ok: true,
    runId: 'r-new',
    prompt: '任务说明：先按元数据判去留，再按需深读。',
    employeeId: 'tidier-1',
    employeeName: '整理员',
    employeeSessionKey: 'clawdao:employee:tidier-1',
    model: 'deepseek-flash',
    fileCount: 2,
    skippedCount: 0,
    createdEmployee: false,
  });
  mockWriteDraft.mockReturnValue(true);
  mockCancel.mockResolvedValue({ ok: true, status: 'failed' });
});

function renderPanel(over: Partial<React.ComponentProps<typeof SpaceTidyPanel>> = {}) {
  const onChanged = vi.fn();
  const onClose = vi.fn();
  const onOpenTrash = vi.fn();
  render(
    <SpaceTidyPanel
      rootPath="/ws/demo"
      onClose={onClose}
      onChanged={onChanged}
      onOpenTrash={onOpenTrash}
      {...over}
    />,
  );
  return { onChanged, onClose, onOpenTrash };
}

describe('SpaceTidyPanel —— 状态机（用户 v2 裁决）', () => {
  it('⭐ 每行只有 [✓ 保留][🗑 移入垃圾箱] 两个按钮；旧按钮全部消失', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));
    expect(screen.queryByText('接受')).toBeNull();
    expect(screen.queryByText('已阅')).toBeNull();
    expect(screen.queryByText('忽略')).toBeNull();
    expect(screen.queryByText('应用')).toBeNull();
    // 两个引擎的行统一出现在待处理页签
    expect(screen.getByText(/blank\.md/)).toBeTruthy();
    expect(screen.getByText(/与 notes\/orig\.md 内容相同/)).toBeTruthy();
  });

  it('⭐⭐ 规则行「保留」⇒ 本机记 kept，条目离开待处理、出现在已保留，可重新处理', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));

    await user.click(screen.getAllByText('✓ 保留')[0]!);
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('clawdao:space:tidyDecisions') ?? '{}');
      expect(Object.values(saved).some((e) => (e as { d: string }).d === 'kept')).toBe(true);
    });
    // 从待处理消失（重新扫描 mock 不变，但决定把这条滤掉）
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(1));
    // 已保留页签可见
    await user.click(screen.getByTestId('tidy-tab-kept'));
    expect(screen.getAllByTestId('tidy-kept-row').length).toBeGreaterThanOrEqual(1);
    // ↩ 重新处理 ⇒ 回待处理
    await user.click(screen.getAllByTitle(/撤销保留决定/)[0]!);
    await user.click(screen.getByTestId('tidy-tab-pending'));
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));
  });

  it('⭐⭐ 规则行「移入垃圾箱」⇒ 走既有 deleteFiles（30 天可还原）+ 记 trashed + 刷新文件树', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));

    await user.click(screen.getAllByTitle('移入垃圾箱（30 天内可还原）')[0]!);
    await waitFor(() => expect(mockDeleteFiles).toHaveBeenCalled());
    expect(mockDeleteFiles).toHaveBeenCalledWith({ rootPath: '/ws/demo', paths: ['blank.md'] });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('clawdao:space:tidyDecisions') ?? '{}');
      expect(Object.values(saved).some((e) => (e as { d: string }).d === 'trashed')).toBe(true);
    });
    // 已删除页签显示 + 有打开垃圾箱的还原入口
    await user.click(screen.getByTestId('tidy-tab-trashed'));
    expect(screen.getAllByTestId('tidy-trashed-row').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('打开垃圾箱')).toBeTruthy();
  });

  it('⭐⭐ AI actionable「保留」⇒ applyAiProposal（真写盘）；仅提示「保留」⇒ 只标记 acknowledged', async () => {
    const user = userEvent.setup();
    mockProposals.mockResolvedValue([
      proposal({ id: 'p-act', actionable: true }),
      proposal({ id: 'p-hint', actionable: false, kind: 'flag-orphan-topic', title: '孤立主题' }),
    ] as never);
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(4));

    // actionable 行：按钮悬停文案写明「写入」
    const actRow = screen.getAllByTestId('tidy-row').find((el) => el.textContent?.includes('补标签'))!;
    await user.click(within(actRow).getByText('✓ 保留'));
    await waitFor(() => expect(mockApply).toHaveBeenCalledWith('p-act'));
    expect(mockDecide).not.toHaveBeenCalled();

    // 仅提示行：不写盘，只标记；文案明说「保留只标记，不写文件」
    const hintRow = screen.getAllByTestId('tidy-row').find((el) => el.textContent?.includes('孤立主题'))!;
    expect(within(hintRow).getByText(/保留只标记，不写文件/)).toBeTruthy();
    await user.click(within(hintRow).getByText('✓ 保留'));
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('p-hint', 'acknowledged'));
    expect(mockApply).toHaveBeenCalledTimes(1); // 没有第二个 apply
  });

  it('⭐⭐ AI 行「移入垃圾箱」⇒ 提案记 ignored + 涉及文件走 deleteFiles', async () => {
    const user = userEvent.setup();
    mockProposals.mockResolvedValue([proposal({ id: 'p1' })] as never);
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(3));

    const aiRow = screen.getAllByTestId('tidy-row').find((el) => el.textContent?.includes('补标签'))!;
    await user.click(within(aiRow).getByTitle('移入垃圾箱（30 天内可还原）'));
    await waitFor(() => expect(mockDeleteFiles).toHaveBeenCalled());
    expect(mockDeleteFiles).toHaveBeenCalledWith({
      rootPath: '/ws/demo',
      paths: ['x.md', 'y.md'],
    });
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('p1', 'ignored'));
  });

  it('⭐⭐ 批量移入垃圾箱必须二次确认；批量保留不需要', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));

    // 批量保留：勾第一条 → 点「✓ 保留」直接执行（文件不动，可逆）
    const rows = screen.getAllByTestId('tidy-row');
    await user.click(within(rows[0]!).getByRole('checkbox'));
    const bar = screen.getByTestId('tidy-batch-bar');
    // 批量条按钮序：[✓ 保留][🗑 移入垃圾箱][清空选择]
    await user.click(bar.querySelectorAll('button')[0]!);
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('clawdao:space:tidyDecisions') ?? '{}');
      expect(Object.keys(saved)).toHaveLength(1);
    });

    // 批量移入垃圾箱：勾剩下的那条 → 点「🗑 移入垃圾箱」只出确认条，绝不 dispatch
    const rest = screen.getAllByTestId('tidy-row');
    await user.click(within(rest[0]!).getByRole('checkbox'));
    await user.click(screen.getByTestId('tidy-batch-bar').querySelectorAll('button')[1]!);
    expect(mockDeleteFiles).not.toHaveBeenCalled();
    await user.click(screen.getByText('确认'));
    await waitFor(() => expect(mockDeleteFiles).toHaveBeenCalled());
  });

  it('⭐ 去重 = 集中处理：只删 duplicate 候选（每组保留一份），需确认', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(2));

    await user.click(screen.getByTitle(/每组保留一份/));
    expect(mockDeleteFiles).not.toHaveBeenCalled(); // 确认前不动
    await user.click(screen.getByText('确认去重'));
    await waitFor(() => expect(mockDeleteFiles).toHaveBeenCalledWith({
      rootPath: '/ws/demo',
      paths: ['notes/copy.md'], // duplicateOf 指向的 orig.md 不在候选里
    }));
  });

  it('⭐ 待处理超过 12 条 ⇒ 分页器出现且可翻页', async () => {
    const user = userEvent.setup();
    mockScan.mockResolvedValue({
      rootPath: '/ws/demo',
      indexedFiles: 30,
      candidates: Array.from({ length: 15 }, (_, i) => candidate(`f${i}.md`)),
      ruleCounts: {
        'rated-useless': 0,
        'temp-artifact': 0,
        empty: 15,
        duplicate: 0,
        'stale-orphan': 0,
      },
      skippedFinal: 0,
      skippedUseful: 0,
      truncated: false,
      truncatedBy: null,
      staleDays: 180,
      maxCandidates: 200,
      modelCalls: 0,
    });
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(12));
    expect(screen.getByText(/第 1 \/ 2 页/)).toBeTruthy();
    await user.click(screen.getByTestId('tidy-page-next'));
    expect(screen.getAllByTestId('tidy-row')).toHaveLength(3);
  });

  it('⭐⭐ §4.35 「全选本页」是**累加**：翻页后再全选，上一页的选择不能丢（真机 2026-12-08）', async () => {
    const user = userEvent.setup();
    mockScan.mockResolvedValue({
      rootPath: '/ws/demo',
      indexedFiles: 30,
      candidates: Array.from({ length: 15 }, (_, i) => candidate(`f${i}.md`)),
      ruleCounts: {
        'rated-useless': 0,
        'temp-artifact': 0,
        empty: 15,
        duplicate: 0,
        'stale-orphan': 0,
      },
      skippedFinal: 0,
      skippedUseful: 0,
      truncated: false,
      truncatedBy: null,
      staleDays: 180,
      maxCandidates: 200,
      modelCalls: 0,
    });
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(12));

    await user.click(screen.getByRole('button', { name: '全选本页' }));
    expect(screen.getByTestId('tidy-batch-bar').textContent).toContain('已选 12 条');

    await user.click(screen.getByTestId('tidy-page-next'));
    expect(screen.getAllByTestId('tidy-row')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: '全选本页' }));
    // ⭐ 旧实现是整页覆盖 ⇒ 这里会是「已选 3 条」
    expect(screen.getByTestId('tidy-batch-bar').textContent).toContain('已选 15 条');
  });

  it('⭐⭐ §4.36 临时目录是**页签**：位置在「已保留」之后、「已删除」之前；底部不再有折叠块', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('space-tidy-panel')).toBeTruthy());

    const tabs = screen
      .getAllByRole('button')
      .map((b) => b.textContent ?? '')
      .filter((t) => /^(待处理|已保留|临时目录|已删除)（/.test(t));
    expect(tabs).toEqual([
      expect.stringMatching(/^待处理（/),
      expect.stringMatching(/^已保留（/),
      expect.stringMatching(/^临时目录（/),
      expect.stringMatching(/^已删除（/),
    ]);

    // 点进去是列表本体（不是底部折叠块）
    await user.click(screen.getByTestId('tidy-tab-temp'));
    expect(screen.getByTestId('tidy-temp-dirs')).toBeTruthy();
  });

  it('⭐ 四个「如实」：成稿未触碰 / 模型调用 0 / 索引没建过 / 截断', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('space-tidy-panel')).toBeTruthy());
    const panel = screen.getByTestId('space-tidy-panel');
    expect(within(panel).getAllByText(/成稿/).length).toBeGreaterThanOrEqual(1);
    expect(within(panel).getAllByText(/模型调用/).length).toBeGreaterThanOrEqual(1);

    mockScan.mockResolvedValue({
      rootPath: '/ws/demo',
      indexedFiles: 0,
      candidates: [],
      ruleCounts: { 'rated-useless': 0, 'temp-artifact': 0, empty: 0, duplicate: 0, 'stale-orphan': 0 },
      skippedFinal: 0,
      skippedUseful: 0,
      truncated: false,
      truncatedBy: null,
      staleDays: 180,
      maxCandidates: 200,
      modelCalls: 0,
    });
    renderPanel();
    await waitFor(() => expect(screen.getByText(/索引还没建过/)).toBeTruthy());

    mockScan.mockResolvedValue({
      rootPath: '/ws/demo',
      indexedFiles: 500,
      candidates: [candidate('a.md')],
      ruleCounts: { 'rated-useless': 0, 'temp-artifact': 0, empty: 1, duplicate: 0, 'stale-orphan': 0 },
      skippedFinal: 0,
      skippedUseful: 0,
      truncated: true,
      truncatedBy: 'maxCandidates',
      maxCandidates: 1,
      staleDays: 180,
      modelCalls: 0,
    });
    renderPanel();
    await waitFor(() => expect(screen.getByText(/只列了前 1 个/)).toBeTruthy());
  });

  it('⭐ 来源 / 类型 chips 筛选真的过滤列表', async () => {
    const user = userEvent.setup();
    mockProposals.mockResolvedValue([proposal({ id: 'p1' })] as never);
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(3));

    await user.click(screen.getByTestId('tidy-src-rule'));
    expect(screen.getAllByTestId('tidy-row')).toHaveLength(2);
    await user.click(screen.getByTestId('tidy-src-ai'));
    expect(screen.getAllByTestId('tidy-row')).toHaveLength(1);
    await user.click(screen.getByTestId('tidy-src-all'));
    await user.click(screen.getByTestId('tidy-type-duplicate'));
    expect(screen.getAllByTestId('tidy-row')).toHaveLength(1);
  });

  it('⭐ AI 运行控制：频率 / 立即整理 / 模型下拉（默认跟随 CEO，可换且记住）', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('tidy-model-select')).toBeTruthy());
    const sel = screen.getByTestId('tidy-model-select') as HTMLSelectElement;
    // ⭐ 默认 = 「跟随 CEO 会话」（派工的兜底解析；不再悄悄选默认条目）
    expect(sel.value).toBe('');
    // 换成另一个 enabled 条目 ⇒ 选择被记住（服务层持久化，面板不碰 localStorage）
    await user.selectOptions(sel, 'm-qwen');
    expect(localStorage.getItem('clawdao:space:tidyModelId')).toBe('m-qwen');
    // 再开面板（重挂载）⇒ 上次的选择还在
    cleanup();
    renderPanel();
    expect((screen.getByTestId('tidy-model-select') as HTMLSelectElement).value).toBe('m-qwen');
    // ⭐ 点「AI 整理」= prepare（不派工），任务说明先给用户看
    await user.click(screen.getAllByText('✨ AI 整理')[0]!);
    await waitFor(() => expect(mockPrepare).toHaveBeenCalled());
    expect(mockPrepare.mock.calls[0]?.[0]).toMatchObject({ trigger: 'manual' });
    expect(mockDispatchRun).not.toHaveBeenCalled();
  });

  it('⭐⭐ §4.29 手动整理不直接开干：prepare → 跳整理员会话 → 预填输入框 → 面板让位', async () => {
    const user = userEvent.setup();
    const { onClose } = renderPanel();
    await waitFor(() => expect(mockScan).toHaveBeenCalled());

    await user.click(screen.getAllByText('✨ AI 整理')[0]!);
    await waitFor(() => expect(mockOpen).toHaveBeenCalledWith('clawdao:employee:tidier-1'));
    // 任务说明写进**整理员会话**的输入框 ⇒ 用户可以改完再发
    expect(mockWriteDraft).toHaveBeenCalledWith(
      'clawdao:employee:tidier-1',
      expect.stringContaining('先按元数据判去留'),
    );
    // 面板让位给会话窗口
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // ⭐ 绝不后台派工、绝不轮询（用户要的是「先给我看提示词」）
    expect(mockDispatchRun).not.toHaveBeenCalled();
  });

  it('⭐⭐ §4.29 如实失败：空候选不跳会话；prepare 失败给原因；预填失败明说', async () => {
    const user = userEvent.setup();
    const { onClose } = renderPanel();
    await waitFor(() => expect(mockScan).toHaveBeenCalled());

    // 空候选 ⇒ skipped：明说未发起，且不跳会话
    mockPrepare.mockResolvedValue({ ok: true, skipped: true, runId: 'r-x', fileCount: 0 });
    await user.click(screen.getAllByText('✨ AI 整理')[0]!);
    await waitFor(() => expect(screen.getByText(/没有候选文件/)).toBeTruthy());
    expect(mockOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // prepare 失败 ⇒ error 有原因
    mockPrepare.mockResolvedValue({ ok: false, error: '整理员创建后仍找不到（落库异常）' });
    await user.click(screen.getAllByText('✨ AI 整理')[0]!);
    await waitFor(() => expect(screen.getByText(/整理员创建后仍找不到/)).toBeTruthy());
    expect(mockOpen).not.toHaveBeenCalled();

    // 预填失败（存储不可用）⇒ 如实提示去手动粘贴，且**不**跳走（否则说明丢了）
    mockPrepare.mockResolvedValue({
      ok: true,
      runId: 'r-2',
      prompt: '任务说明',
      employeeSessionKey: 'clawdao:employee:tidier-1',
    });
    mockWriteDraft.mockReturnValue(false);
    await user.click(screen.getAllByText('✨ AI 整理')[0]!);
    await waitFor(() => expect(screen.getByText(/没能写进输入框/)).toBeTruthy());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('⭐⭐ §4.29 在飞的整理可取消（否则那条 running 会一直挡住下一次）', async () => {
    const user = userEvent.setup();
    mockRuns.mockResolvedValue([
      {
        id: 'r-run',
        trigger: 'deep',
        status: 'running',
        model: null,
        tokensUsed: null,
        fileCount: 800,
        skippedCount: 0,
        finalCount: 0,
        proposalCount: 0,
        droppedCount: 0,
        appliedCount: 0,
        error: null,
        note: null,
        startedAt: '2026-12-08T10:00:00Z',
        finishedAt: null,
      },
    ] as never);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('tidy-running-banner')).toBeTruthy());
    expect(screen.getByText(/任务说明在「整理员」会话的输入框里/)).toBeTruthy();
    await user.click(screen.getByTestId('tidy-cancel-run'));
    await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('r-run'));
    await waitFor(() => expect(screen.getByText(/已取消这轮整理/)).toBeTruthy());
  });

  it('⭐ 统计卡片：待处理 / 已保留 / 已删除 / 成稿未触碰 四个数字', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-stat')).toHaveLength(4));
    const cards = screen.getAllByTestId('tidy-stat').map((el) => el.textContent ?? '');
    expect(cards[0]).toContain('2'); // 待处理（2 条规则候选）
    expect(cards[1]).toContain('已保留');
    expect(cards[2]).toContain('已删除');
    expect(cards[3]).toContain('3'); // 成稿 skippedFinal = 3
  });

  it('⭐ 全部保留需要确认：确认后规则行记 kept、AI 行走提案', async () => {
    const user = userEvent.setup();
    mockProposals.mockResolvedValue([proposal({ id: 'p-act', actionable: true })] as never);
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('tidy-row')).toHaveLength(3));

    await user.click(screen.getByText('全部保留'));
    expect(mockApply).not.toHaveBeenCalled(); // 确认前不动
    await user.click(screen.getByText('确认保留'));
    await waitFor(() => expect(mockApply).toHaveBeenCalledWith('p-act'));
    const saved = JSON.parse(localStorage.getItem('clawdao:space:tidyDecisions') ?? '{}');
    expect(Object.keys(saved)).toHaveLength(2); // 两条规则行也记了 kept
  });

  it('⭐ 重新扫描按钮真的重扫（空索引文案引用的按钮必须存在）', async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1));
    await user.click(screen.getByTitle('重新扫描规则层（零模型成本）'));
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(2));
  });

  it('⭐ 运行历史：多次运行可展开逐条查看，失败原因原文可见（§4.28 S1）', async () => {
    mockRuns.mockResolvedValue([
      {
        id: 'r2',
        trigger: 'manual',
        status: 'failed',
        model: 'qwen3.5',
        tokensUsed: 14123,
        fileCount: 40,
        skippedCount: 1169,
        finalCount: 0,
        proposalCount: 0,
        droppedCount: 0,
        appliedCount: 0,
        error: 'unable to parse LLM response',
        note: null,
        startedAt: '2026-12-06T15:25:07Z',
        finishedAt: '2026-12-06T15:26:10Z',
      },
      {
        id: 'r1',
        trigger: 'deep',
        status: 'completed',
        model: 'deepseek-flash',
        tokensUsed: 122395,
        fileCount: 300,
        skippedCount: 912,
        finalCount: 0,
        proposalCount: 17,
        droppedCount: 0,
        appliedCount: 1,
        error: null,
        note: null,
        startedAt: '2026-12-06T13:35:14Z',
        finishedAt: '2026-12-06T13:40:00Z',
      },
    ] as never);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('tidy-latest-run')).toBeTruthy());
    // 2 条记录 ⇒ 历史列表出现，展开后逐条可见、错误原文可见
    const history = screen.getByTestId('tidy-run-history');
    expect(history.querySelector('summary')?.textContent).toContain('2 次');
    (history.querySelector('summary') as HTMLElement).click();
    const items = screen.getAllByTestId('tidy-run-history-item');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('unable to parse LLM response'); // 失败原因不吞
    expect(items[0]!.textContent).toContain('qwen3.5');
    expect(items[1]!.textContent).toContain('deepseek-flash');
  });

  it('⭐ 只有 1 次运行 ⇒ 不显示运行历史列表（最近一次摘要已覆盖）', async () => {
    mockRuns.mockResolvedValue([
      {
        id: 'r1',
        trigger: 'deep',
        status: 'completed',
        model: 'deepseek-flash',
        tokensUsed: 122395,
        fileCount: 300,
        skippedCount: 0,
        finalCount: 0,
        proposalCount: 17,
        droppedCount: 0,
        appliedCount: 1,
        error: null,
        note: null,
        startedAt: '2026-12-06T13:35:14Z',
        finishedAt: null,
      },
    ] as never);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('tidy-latest-run')).toBeTruthy());
    expect(screen.queryByTestId('tidy-run-history')).toBeNull();
  });

  it('⭐⭐ 源码守卫：删除只走 deleteFiles；决定只走 tidyDecisions；actionable 不许自己判', () => {
    const src = stripSourceComments(
      readFileSync(resolve(__dirname, '..', 'SpaceTidyPanel.tsx'), 'utf-8'),
    );
    expect(src).toContain('deleteFiles');
    expect(src).toContain('decideTidyPath');
    expect(src).toContain('loadTidyDecisions');
    // 不许绕过服务自己 invoke / 碰 localStorage / 按 kind 判 actionable
    expect(src).not.toContain("'space_organize_scan'");
    expect(src).not.toContain("'space_ai_proposal_apply'");
    expect(src).not.toContain('localStorage');
    expect(src).not.toMatch(/kind\s*===\s*['"]add-tags/);
    // ⭐ v1.0.38：面板不许再自己派工 / 轮询（用户要「先改提示词再发」）
    expect(src).not.toContain('dispatchSpaceAiOrganize');
    expect(src).not.toContain('pollTidyRunSettle');
  });

  it('⭐⭐ 源码守卫：整理入口在 useTidyPrepare 里走 prepare + 预填，不许回退成直接派工', () => {
    const src = stripSourceComments(
      readFileSync(resolve(__dirname, '..', 'useTidyPrepare.ts'), 'utf-8'),
    );
    expect(src).toContain('prepareSpaceAiOrganize');
    expect(src).toContain('openTidySession');
    expect(src).toContain('writeChatDraft');
    expect(src).not.toContain('dispatchSpaceAiOrganize');
    expect(src).not.toContain('pollTidyRunSettle');
    // 预填键不许在别处拼（单一真源在 hooks/useChatDraft）
    expect(src).not.toContain('clawdao:ceo-chat:draft');
  });
});
