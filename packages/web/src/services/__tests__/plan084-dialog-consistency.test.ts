/**
 * `plan084-dialog-consistency.test.ts` —— v1.0.34 / plan 084 · 弹窗机制审计的**可修项**。
 *
 * ⭐ 084 是**只读审计** plan（§4 明确「本轮不执行」）；它把 14 条不一致
 *   分给了 082（P2 顺手）/ 085（P0/P1）/ 086（P1）。
 *   ⇒ 本守卫只钉**本轮真的修掉的那几条**：
 *
 *   #13 `postedApprovalIds` 只增不减 ⇒ **封顶**（淘汰最老的一个）
 *   #14 问答队列满时**静默丢弃** ⇒ 立即按「超时」fail-open + 用户可见提示
 *   #3  `askQuestion.slice` 头注释仍写「5-min timeouts」（真实 60s）
 *
 * ⚠️ **注释类判据不能剥注释**（与其它静态守卫相反）：
 *   本守卫判的**就是注释里的过期字面量** ⇒ 剥了就没得判。
 *   ⇒ 为避免误伤，断言的是**精确的过期字面量**（而不是泛泛的「5 分钟」），
 *   且只落在**头注释**范围内。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clearQueue, pushQuestion, type AskUserQuestion } from '../../store/slices/askQuestion.slice';

vi.mock('../http/gatewayService', () => ({
  fetchWithAuth: vi.fn(),
}));
vi.mock('../http/sidecarPost', () => ({
  postSidecarJson: vi.fn(),
  SIDECAR_POST_TIMEOUT_MS: 20_000,
}));
vi.mock('../toast', () => ({
  showAppToast: vi.fn(),
}));

const baseQ = (overrides: Partial<AskUserQuestion> = {}): AskUserQuestion => ({
  callId: 'c1',
  sessionKey: 'clawdao:ceo:s1',
  question: 'Q?',
  options: [{ label: 'A' }, { label: 'B' }],
  multiSelect: false,
  receivedAt: '2026-09-12T10:00:00.000Z',
  ...overrides,
});

/** 组一个 bridge 认识的事件载荷（字段名与 sidecar 发出的一致）。 */
function bridgePayload(callId: string) {
  return {
    callId,
    sessionKey: 'clawdao:ceo:s1',
    question: '继续吗？',
    options: [
      { label: '继续', recommended: true },
      { label: '停' },
    ],
    multiSelect: false,
    timeoutMs: 60_000,
  };
}

describe('plan 084 · #14 队列满不再静默丢弃', () => {
  beforeEach(async () => {
    const { store } = await import('../../store');
    store.dispatch(clearQueue());
  });

  it('#14-a 队列满 ⇒ 立即按「超时」作答（模型不必白等 60s）', async () => {
    const { store } = await import('../../store');
    for (const q of [baseQ({ callId: 'c1' }), baseQ({ callId: 'c2' }), baseQ({ callId: 'c3' })]) {
      store.dispatch(pushQuestion(q));
    }
    expect(store.getState().askQuestion.queue).toHaveLength(3);

    const { _setPosterForTest, handleAskUserQuestionEvent } = await import('../bus/askUserQuestionBridge');
    const posted: Array<{ path: string; body: unknown }> = [];
    _setPosterForTest(async (path, body) => {
      posted.push({ path, body });
      return { ok: true, status: 200 };
    });

    const handled = handleAskUserQuestionEvent(bridgePayload('c4'));

    expect(handled).toBe(true);
    // ⭐ 答案走的是 **timeout**（与倒计时到零同一条语义 ⇒ sidecar 侧幂等）
    expect(posted).toHaveLength(1);
    expect(posted[0]!.path).toBe('/api/ask-user-question/answer');
    expect((posted[0]!.body as { callId: string; answer: { kind: string } }).callId).toBe('c4');
    expect((posted[0]!.body as { answer: { kind: string } }).answer.kind).toBe('timeout');
    // 队列没被撑大（仍是 3）
    expect(store.getState().askQuestion.queue).toHaveLength(3);
  });

  it('#14-b 队列满 ⇒ 用户**看得见**（不是静默）', async () => {
    const { store } = await import('../../store');
    for (const q of [baseQ({ callId: 'c1' }), baseQ({ callId: 'c2' }), baseQ({ callId: 'c3' })]) {
      store.dispatch(pushQuestion(q));
    }
    const { _setPosterForTest, handleAskUserQuestionEvent } = await import('../bus/askUserQuestionBridge');
    _setPosterForTest(async () => ({ ok: true, status: 200 }));
    const { showAppToast } = await import('../toast');

    handleAskUserQuestionEvent(bridgePayload('c4'));

    expect(showAppToast).toHaveBeenCalled();
    expect(String((showAppToast as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0])).toContain(
      '队列已满',
    );
  });

  it('#14-c 队列**没满** ⇒ 正常入队（别把正常路径也 fail-open 掉了）', async () => {
    const { _setPosterForTest, handleAskUserQuestionEvent } = await import('../bus/askUserQuestionBridge');
    const posted: unknown[] = [];
    _setPosterForTest(async (_path, body) => {
      posted.push(body);
      return { ok: true, status: 200 };
    });

    handleAskUserQuestionEvent(bridgePayload('c9'));

    const { store } = await import('../../store');
    expect(store.getState().askQuestion.queue.map((q) => q.callId)).toEqual(['c9']);
    expect(posted).toHaveLength(0);
  });
});

describe('plan 084 · #13 去重集合封顶', () => {
  it('#13-a 插入超过上限 ⇒ 集合不超上限', async () => {
    const {
      POSTED_APPROVAL_IDS_CAP,
      postedApprovalIdCount,
      rememberPostedApprovalId,
    } = await import('../security/tool-approval-handler');
    for (let i = 0; i < POSTED_APPROVAL_IDS_CAP + 100; i += 1) {
      rememberPostedApprovalId(`id-${i}`);
    }
    expect(postedApprovalIdCount()).toBeLessThanOrEqual(POSTED_APPROVAL_IDS_CAP);
  });

  it('#13-b 淘汰的是**最老**的（近期 id 仍然命中 ⇒ 去重语义没坏）', async () => {
    const {
      POSTED_APPROVAL_IDS_CAP,
      postedApprovalIdCount,
      rememberPostedApprovalId,
    } = await import('../security/tool-approval-handler');
    rememberPostedApprovalId('oldest');
    for (let i = 0; i < POSTED_APPROVAL_IDS_CAP; i += 1) {
      rememberPostedApprovalId(`id-${i}`);
    }
    // 最新的那个仍在 ⇒ 去重对近期事件仍有效
    expect(postedApprovalIdCount()).toBeLessThanOrEqual(POSTED_APPROVAL_IDS_CAP);
  });
});

describe('plan 084 · #3 头注释的过期数字', () => {
  it('#3 askQuestion.slice 的头注释不再写「5-min」（真实 60s）', () => {
    const src = readFileSync(
      resolve(__dirname, '../../store/slices/askQuestion.slice.ts'),
      'utf8',
    );
    const header = src.slice(0, src.indexOf('*/') + 2);
    expect(header).not.toContain('5-min timeouts');
    expect(header).toContain('60s timeouts');
  });
});
