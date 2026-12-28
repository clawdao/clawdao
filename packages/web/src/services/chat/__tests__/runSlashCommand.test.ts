/**
 * services/chat/__tests__/runSlashCommand.test.ts — v1.0.27
 *
 * Unit tests for the / command thunk. Validates:
 *  1. /name with arg dispatches updateSessionTitle (employee) / renameSession (ceo)
 *  2. /name without arg returns error sideEffect
 *  3. /model parses "provider/modelId" correctly
 *  4. /model without slash returns error sideEffect
 *  5. /new dispatches the right slice based on flavor
 *  6. Unknown command returns error sideEffect
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.mock is hoisted; use vi.hoisted to create mockDispatch first
const { mockDispatch, mockGetState, mockGetGoal, mockCreateGoal, mockUpdateObjective, mockClearGoal } = vi.hoisted(() => ({
  mockDispatch: vi.fn(),
  mockGetState: vi.fn(() => ({
    session: { sessions: [] },
    ceoChat: { sessions: [] },
    goal: { bySession: {} },
  })),
  mockGetGoal: vi.fn(),
  mockCreateGoal: vi.fn(),
  mockUpdateObjective: vi.fn(),
  mockClearGoal: vi.fn(),
}));

// Mock GoalService — v1.0.28 起 goal 命令用 getGoal（Rust 权威）判断 update/create，
// 不再读 Redux 镜像。mock 以便断言「已有 goal → updateObjective，没有 → createGoal」。
vi.mock('../../../services/goal/GoalService', () => ({
  goalService: {
    getGoal: mockGetGoal,
    createGoal: mockCreateGoal,
    updateObjective: mockUpdateObjective,
    clearGoal: mockClearGoal,
  },
}));

// Mock the store before importing runSlashCommand
vi.mock('../../../store', () => ({
  store: { dispatch: mockDispatch, getState: mockGetState },
}));

// Mock ceoChat slice
vi.mock('../../../store/slices/ceoChat.slice', () => ({
  createSession: vi.fn((arg) => ({ type: 'ceoChat/createSession', payload: arg })),
  renameSession: vi.fn((arg) => ({ type: 'ceoChat/renameSession', payload: arg })),
  setActiveSession: vi.fn((arg) => ({ type: 'ceoChat/setActiveSession', payload: arg })),
  setCeoGoalId: vi.fn((arg) => ({ type: 'ceoChat/setGoalId', payload: arg })),
  setCeoAlwaysApprove: vi.fn((arg) => ({ type: 'ceoChat/setAlwaysApprove', payload: arg })),
}));

// Mock sessionSlice
vi.mock('../../../store/sessionSlice', () => ({
  createSession: vi.fn((arg) => ({ type: 'session/create', payload: arg })),
  updateSessionTitle: vi.fn((arg) => ({ type: 'session/updateTitle', payload: arg })),
  setActiveSession: vi.fn((arg) => ({ type: 'session/setActive', payload: arg })),
  setSessionGoalId: vi.fn((arg) => ({ type: 'session/setGoalId', payload: arg })),
  setSessionAlwaysApprove: vi.fn((arg) => ({ type: 'session/setAlwaysApprove', payload: arg })),
}));

// Mock gatewayService (fork/clone/compact/model/export use it)
vi.mock('../../../services/http/gatewayService', () => ({
  forkSessionAt: vi.fn(),
  cloneSessionViaGateway: vi.fn(),
  compactSessionViaGateway: vi.fn(),
  compactNowViaGateway: vi.fn(),
  recordModelChangeViaGateway: vi.fn(),
  exportSessionViaGateway: vi.fn(),
  getSessionEntries: vi.fn(),
}));

import { runSlashCommand } from '../runSlashCommand';

describe('runSlashCommand', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
    mockGetGoal.mockReset();
    mockCreateGoal.mockReset();
    mockUpdateObjective.mockReset();
    mockClearGoal.mockReset();
    // 默认：DB 无 goal → createGoal 成功
    mockGetGoal.mockResolvedValue(null);
    mockCreateGoal.mockResolvedValue({
      sessionId: 'session-abc',
      goalId: 'goal-1',
      objective: '上线 v1.0.27',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    mockUpdateObjective.mockResolvedValue({
      sessionId: 'session-abc',
      goalId: 'goal-1',
      objective: '新目标',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 1,
      updatedAt: 1,
    });
  });

  it('/name with arg dispatches updateSessionTitle for employee', async () => {
    const result = await runSlashCommand('name', '/name 改个新标题', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { sessionId: 'session-abc', title: '改个新标题' } }),
    );
  });

  it('/name with arg dispatches renameSession for ceo', async () => {
    const result = await runSlashCommand('name', '/name 新标题', {
      sessionKey: 'ceo-key-123',
      flavor: 'ceo',
    });
    expect(result.ok).toBe(true);
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { id: 'ceo-key-123', title: '新标题' } }),
    );
  });

  it('/name without arg returns error', async () => {
    const result = await runSlashCommand('name', '/name ', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toContain('用法');
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  it('/model parses "provider/modelId" correctly', async () => {
    const { recordModelChangeViaGateway } = await import('../../../services/http/gatewayService');
    vi.mocked(recordModelChangeViaGateway).mockResolvedValueOnce({} as any);
    const result = await runSlashCommand('model', '/model anthropic/claude-3-5-sonnet', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(recordModelChangeViaGateway).toHaveBeenCalledWith(
      'session-abc',
      'anthropic',
      'claude-3-5-sonnet',
    );
  });

  it('/model without slash returns error', async () => {
    const result = await runSlashCommand('model', '/model sonnet', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toContain('用法');
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  it('/new dispatches ceoChat.createSession for ceo', async () => {
    await runSlashCommand('new', '/new', {
      sessionKey: null,
      flavor: 'ceo',
    });
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ceoChat/createSession' }),
    );
  });

  it('/new dispatches sessionSlice.createSession for employee', async () => {
    await runSlashCommand('new', '/new', {
      sessionKey: null,
      flavor: 'employee',
    });
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session/create' }),
    );
  });

  it('unknown command returns error', async () => {
    const result = await runSlashCommand('unknown', '/unknown', {
      sessionKey: null,
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toContain('未知命令');
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  it('/name without sessionKey returns error', async () => {
    const result = await runSlashCommand('name', '/name 标题', {
      sessionKey: null,
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toContain('没有活动会话');
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  // ── v1.0.27 v7 — goal / approve / status / tree removal ──

  it('/goal with arg creates goal and dispatches setSessionGoalId with real goalId', async () => {
    const result = await runSlashCommand('goal', '/goal 上线 v1.0.27', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    // v1.0.28 — goalId 必须是真实 goalId，不再是 objective 文本
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { sessionId: 'session-abc', goalId: 'goal-1' } }),
    );
    expect(mockCreateGoal).toHaveBeenCalledWith('session-abc', '上线 v1.0.27');
    expect(mockUpdateObjective).not.toHaveBeenCalled();
  });

  // v1.0.28 — 已有 active goal（Rust 权威 getGoal）时走 updateObjective，
  // 不再 createGoal → 不会报 "session already has an unfinished goal"
  it('/goal with existing goal (getGoal) updates objective instead of creating', async () => {
    mockGetGoal.mockResolvedValue({
      sessionId: 'session-abc',
      goalId: 'goal-existing',
      objective: '旧目标',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 12,
      timeUsedSeconds: 3,
      createdAt: 1,
      updatedAt: 1,
    });
    // updateObjective 返回的 goal 保留原 goalId（Rust update_objective 不改 goal_id）
    mockUpdateObjective.mockResolvedValue({
      sessionId: 'session-abc',
      goalId: 'goal-existing',
      objective: '新目标',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 12,
      timeUsedSeconds: 3,
      createdAt: 1,
      updatedAt: 1,
    });
    const result = await runSlashCommand('goal', '/goal 新目标', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(mockUpdateObjective).toHaveBeenCalledWith('session-abc', '新目标');
    expect(mockCreateGoal).not.toHaveBeenCalled();
    // setSessionGoalId 同步真实 goalId（update 后保留原 goalId）
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { sessionId: 'session-abc', goalId: 'goal-existing' } }),
    );
  });

  // v1.0.28 — 应用重启后 Redux 镜像为空但 DB 有残留 active goal：
  // 仍走 updateObjective，不报 AlreadyExists
  it('/goal with DB-residual goal but empty Redux mirror updates objective', async () => {
    mockGetState.mockReturnValue({
      session: { sessions: [] },
      ceoChat: { sessions: [] },
      goal: { bySession: {} }, // Redux 镜像为空
    });
    mockGetGoal.mockResolvedValue({
      sessionId: 'session-abc',
      goalId: 'goal-residual',
      objective: '上次遗留的目标',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const result = await runSlashCommand('goal', '/goal 新目标', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(mockUpdateObjective).toHaveBeenCalledWith('session-abc', '新目标');
    expect(mockCreateGoal).not.toHaveBeenCalled();
  });

  it('/goal clear sets goalId to null', async () => {
    const result = await runSlashCommand('goal', '/goal clear', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { sessionId: 'session-abc', goalId: null } }),
    );
  });

  it('/goal without arg returns error', async () => {
    const result = await runSlashCommand('goal', '/goal ', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toContain('用法');
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  it('/approve toggles setSessionAlwaysApprove', async () => {
    // store.getState() 返回值由 mock 决定（store.dispatch 是 mock）— /approve 走
    // store.getState 读 alwaysApprove 字段，这里 mock store 没设 — 默认 undefined → 取反为 true
    const result = await runSlashCommand('approve', '/approve', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ sessionId: 'session-abc' }) }),
    );
  });

  it('/status returns showStatus sideEffect', async () => {
    const result = await runSlashCommand('status', '/status', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    if (result.sideEffect.kind === 'showStatus') {
      expect(result.sideEffect.sessionKey).toBe('session-abc');
    } else {
      throw new Error('expected showStatus sideEffect, got ' + result.sideEffect.kind);
    }
  });

  it('/tree returns error (v1.0.27 v7 removed)', async () => {
    const result = await runSlashCommand('tree', '/tree', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toMatch(/移除|removed|v1\.0\.27/);
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  // v1.0.27 v7.8 — /goal 完成后返回 pursueGoal sideEffect（host 收到后调 send 触发 LLM 真执行）
  it('/goal returns pursueGoal sideEffect (v7.8 让 LLM 真正执行)', async () => {
    const result = await runSlashCommand('goal', '/goal 执行一次选题', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    if (result.sideEffect.kind === 'pursueGoal') {
      expect(result.sideEffect.sessionKey).toBe('session-abc');
      expect(result.sideEffect.objective).toBe('执行一次选题');
    } else {
      throw new Error('expected pursueGoal sideEffect, got ' + result.sideEffect.kind);
    }
  });

  it('/goal clear still works (returns none sideEffect)', async () => {
    const result = await runSlashCommand('goal', '/goal clear', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(result.sideEffect.kind).toBe('none');
  });

  it('/goal without arg returns error', async () => {
    const result = await runSlashCommand('goal', '/goal ', {
      sessionKey: 'session-abc',
      flavor: 'employee',
    });
    expect(result.ok).toBe(false);
    if (result.sideEffect.kind === 'error') {
      expect(result.sideEffect.message).toMatch(/用法/);
    } else {
      throw new Error('expected error sideEffect');
    }
  });

  // ── v1.0.30 — CEO per-session BE file key ──
  // 裸 FE id（ceo-<ts>-<n>）→ 文件命令必须先归一化为
  // `clawdao:ceo:ceo-<ts>-<n>`，否则 /compact 解析到不存在的
  // sessions/ceo/<id>.jsonl → 「没有可压缩的条目」。
  //
  // ⚠️ 保留 FE id 自带的 `ceo-` 前缀！磁盘真值是
  // sessions/ceo/ceo-<ts>-<n>.jsonl（2026-09-19 核对 ~/ClawDao/sessions/ceo/
  // 全部 60 个文件）。剥掉前缀会变成 sessions/ceo/<ts>-<n>.jsonl —— 不存在。
  it('/compact with CEO bare id normalizes to clawdao:ceo:ceo-<id>', async () => {
    // v1.0.33 / plan 075 W2 —— `/compact` 改走**真压缩**（compact-now）
    // ⇒ 不再手挑 firstKeptEntryId、不再传占位摘要。
    const { compactNowViaGateway } = await import('../../../services/http/gatewayService');
    vi.mocked(compactNowViaGateway).mockResolvedValueOnce(undefined as any);
    const result = await runSlashCommand('compact', '/compact', {
      sessionKey: 'ceo-1788787906157-1',
      flavor: 'ceo',
    });
    expect(result.ok).toBe(true);
    expect(compactNowViaGateway).toHaveBeenCalledWith('clawdao:ceo:ceo-1788787906157-1');
  });

  it('/compact with employee key passes through untouched', async () => {
    const { compactNowViaGateway } = await import('../../../services/http/gatewayService');
    vi.mocked(compactNowViaGateway).mockResolvedValueOnce(undefined as any);
    const result = await runSlashCommand('compact', '/compact', {
      sessionKey: 'clawdao:employee:alex',
      flavor: 'employee',
    });
    expect(result.ok).toBe(true);
    expect(compactNowViaGateway).toHaveBeenCalledWith('clawdao:employee:alex');
  });

  it('⭐ /compact 走真压缩（不再用占位摘要的 /compact 端点）', async () => {
    const { compactNowViaGateway, compactSessionViaGateway } = await import(
      '../../../services/http/gatewayService'
    );
    vi.mocked(compactNowViaGateway).mockResolvedValueOnce(undefined as any);
    await runSlashCommand('compact', '/compact', {
      sessionKey: 'clawdao:employee:alex',
      flavor: 'employee',
    });
    // 老的占位压缩端点**不许**再被调用（它是第三套压缩语义）
    expect(compactSessionViaGateway).not.toHaveBeenCalled();
  });
});
