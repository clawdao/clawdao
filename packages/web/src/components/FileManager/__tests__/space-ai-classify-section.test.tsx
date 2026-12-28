/**
 * space-ai-classify-section.test.tsx —— plan 166 W2-3 **L2 轻量分类面板段**守卫。
 *
 * ⭐ 它承担五件**不能错**的事：
 *
 * 1. **默认关**：L2 要调模型，用户没开就不跑（按钮如实显示「已关闭」）；
 * 2. **覆盖率与候选如实显示**，且**被排除的项也要写出来**（否则用户会以为
 *    「为什么我的文件一直没被分类」）；
 * 3. **token 消耗 `null` ⇒ 显示「未回报」**，**不许显示 0**；
 * 4. **排队如实说**（`skippedCount > 0`）；
 * 5. **读取失败 ⇒ 显示错误，不许白屏**。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SpaceAiClassifySection from '../SpaceAiClassifySection';
import * as classify from '../../../services/space/spaceAiClassify';
import type {
  SpaceAiClassifyRun,
  SpaceAiClassifyStatus,
} from '../../../services/space/spaceAiClassify';

const CREDS = { provider: 'openai', model: 'gpt-x', apiKey: 'k' };

vi.mock('react-redux', () => ({
  useSelector: (fn: (s: unknown) => unknown) => fn({ model: { entries: [] } }),
}));
vi.mock('../../../services/memory/llmCredentials', () => ({
  resolveLlmCredentials: vi.fn(() => CREDS),
}));

vi.mock('../../../services/space/spaceAiClassify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceAiClassify')>();
  return {
    ...actual,
    fetchClassifyStatus: vi.fn(),
    setL2Enabled: vi.fn(),
    runSpaceAiClassify: vi.fn(),
  };
});

const mockStatus = vi.mocked(classify.fetchClassifyStatus);
const mockSetEnabled = vi.mocked(classify.setL2Enabled);
const mockRun = vi.mocked(classify.runSpaceAiClassify);

function run(over: Partial<SpaceAiClassifyRun> = {}): SpaceAiClassifyRun {
  return {
    id: 'r1',
    trigger: 'auto',
    status: 'done',
    model: 'gpt-x',
    tokensUsed: 1234,
    fileCount: 5,
    skippedCount: 0,
    savedCount: 5,
    droppedCount: 0,
    error: null,
    startedAt: '2026-12-06T00:00:00Z',
    finishedAt: '2026-12-06T00:01:00Z',
    ...over,
  };
}

function status(over: Partial<SpaceAiClassifyStatus> = {}): SpaceAiClassifyStatus {
  return {
    enabled: false,
    total: 10,
    classified: 4,
    pending: 6,
    excluded: { final: 1, empty: 2, tempArtifact: 0, ratedUseless: 1, unhashable: 0 },
    lastRun: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStatus.mockResolvedValue(status());
  mockSetEnabled.mockResolvedValue({ enabled: true, updatedAt: null });
});

describe('SpaceAiClassifySection', () => {
  it('① 默认关：按钮显示「已关闭」，覆盖率与候选如实显示', async () => {
    const { container } = render(<SpaceAiClassifySection />);
    // 覆盖率那一行由多个文本节点拼成 ⇒ 按整段文本断言（不给它改渲染结构的机会）
    await waitFor(() =>
      expect(container.textContent).toContain('已分类 4 / 10 个文件 · 待分类 6 个'),
    );
    expect(screen.getByTitle('开启自动分类（会调用模型）').textContent).toBe('已关闭');
    // 被排除的项也要写出来
    expect(container.textContent).toContain('不进候选：成稿 1 · 空文件 2 · 标了无用 1');
  });

  it('② 点开关 ⇒ 调 setL2Enabled(true) 并刷新', async () => {
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    mockStatus.mockResolvedValue(status({ enabled: true }));
    await userEvent.click(screen.getByTitle('开启自动分类（会调用模型）'));
    expect(mockSetEnabled).toHaveBeenCalledWith(true);
    await waitFor(() =>
      expect(screen.getByTitle('关闭自动分类').textContent).toBe('已开启'),
    );
  });

  it('③ 「立即分类」⇒ trigger=manual；结果如实显示（token 未回报不许显示 0）', async () => {
    mockRun.mockResolvedValue({
      ran: true,
      runId: 'r1',
      status: 'done',
      saved: 3,
      dropped: [{ index: 3, reason: 'stale-hash' }],
      tokensUsed: null,
    });
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    await userEvent.click(screen.getByTitle('按当前候选跑一次分类（会调用模型）'));

    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(mockRun.mock.calls[0][0].trigger).toBe('manual');
    await waitFor(() =>
      expect(
        screen.getByText('本次入库 3 条分类，另有 1 条被校验丢弃；token 消耗上游未回报'),
      ).toBeTruthy(),
    );
  });

  it('④ 没凭据 ⇒ 如实说「没有可用的 LLM」，不假装跑了', async () => {
    mockRun.mockResolvedValue({ ran: false, reason: 'no-llm-credentials' });
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    await userEvent.click(screen.getByTitle('按当前候选跑一次分类（会调用模型）'));
    await waitFor(() =>
      expect(
        screen.getByText(/没有发起分类：没有可用的 LLM（请先在模型设置里启用一个）/),
      ).toBeTruthy(),
    );
  });

  it('⑤ 最近一次运行：token 未回报 / 排队 / 校验丢弃都如实显示', async () => {
    mockStatus.mockResolvedValue(
      status({
        lastRun: run({ tokensUsed: null, skippedCount: 7, droppedCount: 2 }),
      }),
    );
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(screen.getByText(/最近一次：/)).toBeTruthy());
    const text = screen.getByText(/最近一次：/).textContent ?? '';
    expect(text).toContain('候选 5 个（另有 7 个排队到下次）');
    expect(text).toContain('入库 5 条');
    expect(text).toContain('校验丢弃 2');
    expect(text).toContain('消耗 未回报');
    expect(text).not.toContain('消耗 0 token');
  });

  it('⑥ 读取失败 ⇒ 显示错误，不许白屏', async () => {
    mockStatus.mockRejectedValue(new Error('sidecar 挂了'));
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(screen.getByText(/出错了：sidecar 挂了/)).toBeTruthy());
  });

  it('⑦ 分类失败 ⇒ 显示失败原因', async () => {
    mockRun.mockResolvedValue({ ran: true, runId: 'r1', status: 'failed', saved: 0, error: '模型炸了' });
    render(<SpaceAiClassifySection />);
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    await userEvent.click(screen.getByTitle('按当前候选跑一次分类（会调用模型）'));
    await waitFor(() => expect(screen.getByText(/出错了：模型炸了/)).toBeTruthy());
  });
});
