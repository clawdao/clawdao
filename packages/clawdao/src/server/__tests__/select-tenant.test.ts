/**
 * select-tenant.test.ts — plan 159 守卫
 *
 * 钉住五条不能退化的行为：
 *  1. submitAnswer 命中 pending → resolve（用户选中的 daoId 回传给 AI）
 *  2. submitAnswer 未命中 → false（幂等重放）
 *  3. 超时 → fail-closed（timeout / undeliverable，绝不返回 daoId）
 *  4. cancelled → fail-closed
 *  5. 答案格式：selected 带 daoId；其余 kind 一律不给 daoId（AI 不得猜组织）
 */
import { describe, expect, test } from 'bun:test';
import {
  _resetPending,
  _seedPendingForTest,
  listPendingQuestions,
  submitAnswer,
  SELECT_TENANT_TOOL_NAME,
} from '../extensions/select-tenant';
import { SELECT_ORG_REQUEST_KIND } from '../../shared/desktop-command-kinds';

describe('select-tenant extension (plan 159)', () => {
  test('工具名与事件名常量', () => {
    expect(SELECT_TENANT_TOOL_NAME).toBe('select_tenant');
    expect(SELECT_ORG_REQUEST_KIND).toBe('ask:select-org');
  });

  test('1. submitAnswer 命中 selected → resolve 带 daoId', async () => {
    _resetPending();
    const promise = _seedPendingForTest('call-1');
    const ok = submitAnswer('call-1', {
      kind: 'selected',
      daoId: 'dao-uuid-1',
      daoName: '测试组织',
    });
    expect(ok).toBe(true);
    const answer = await promise;
    expect(answer.kind).toBe('selected');
    if (answer.kind === 'selected') {
      expect(answer.daoId).toBe('dao-uuid-1');
      expect(answer.daoName).toBe('测试组织');
    }
  });

  test('2. submitAnswer 未命中 → false（重放幂等）', () => {
    _resetPending();
    expect(submitAnswer('unknown', { kind: 'cancelled' })).toBe(false);
  });

  test('3. 超时答案 fail-closed（不带 daoId）', async () => {
    _resetPending();
    const promise = _seedPendingForTest('call-timeout');
    expect(submitAnswer('call-timeout', { kind: 'timeout' })).toBe(true);
    const answer = await promise;
    expect(answer.kind).toBe('timeout');
    expect('daoId' in answer).toBe(false);
  });

  test('4. cancelled 答案 fail-closed（不带 daoId）', async () => {
    _resetPending();
    const promise = _seedPendingForTest('call-cancel');
    expect(submitAnswer('call-cancel', { kind: 'cancelled' })).toBe(true);
    const answer = await promise;
    expect(answer.kind).toBe('cancelled');
    expect('daoId' in answer).toBe(false);
  });

  test('5. listPendingQuestions 暴露 pending（前端兜底补画）', async () => {
    _resetPending();
    const promise = _seedPendingForTest('call-pending', 'session-x');
    const list = listPendingQuestions();
    expect(list.length).toBe(1);
    expect(list[0].callId).toBe('call-pending');
    expect(list[0].sessionKey).toBe('session-x');
    submitAnswer('call-pending', { kind: 'cancelled' });
    await promise;
    expect(listPendingQuestions().length).toBe(0);
  });
});
