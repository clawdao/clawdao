/**
 * `pickBalanceError` 回归（2026-10-16）。
 *
 * ── 这个测试存在的理由 ──────────────────────────────────────────────────────
 *   线上事故：用户报「算力余额获取失败」，界面只给出
 *   「余额获取失败：无法读取算力余额」——一句查不出任何问题的兜底。
 *
 *   真因**不是**「原因没取到」，而是「取到了但没人显示」：
 *   thunk 把网络异常 / HTTP 状态码 / 响应不是合法 JSON 三类**具体原因**
 *   如实写进了 `state.balanceError`，而两个界面组件都去读 `state.error`
 *   （那个兜底文案）。`balanceError` 字段在整个客户端**零消费者**。
 *
 *   ⭐ 本类比「修好之后的样子」重要得多的是下面那条**反向**用例：
 *   它保证「具体原因」不会被悄悄降级回兜底。
 *   只写「有具体原因时显示具体原因」的话，把实现改成 `.error` 也照样绿 ——
 *   而那**正是**这次事故本身。
 */
import { describe, expect, it } from 'vitest';

import reducer, {
  balanceErrorRecorded,
  clearBalance,
  pickBalanceError,
  type OfficialGatewayState,
} from '../officialGatewaySlice';
// ⚠️ thunk 定义在**另一个文件**：slice 只消费它的 action。
//   第一次写成从 slice 一起 import，于是 `fetchOfficialGatewayBalance`
//   是 undefined，报错是 `Cannot read properties of undefined (reading 'pending')`
//   —— 与「reducer 没接 pending」完全无关的假象，排查会被带偏。
import { fetchOfficialGatewayBalance } from '../officialGatewayThunks';

const INITIAL: OfficialGatewayState = {
  balance: null,
  balanceError: null,
  status: 'idle',
  error: null,
  syncReason: null,
};

describe('pickBalanceError —— 界面显示的余额失败原因', () => {
  it('① 有具体原因时用它（不再显示「无法读取算力余额」这句兜底）', () => {
    const s: OfficialGatewayState = {
      ...INITIAL,
      status: 'error',
      error: '无法读取算力余额',
      balanceError: '账号服务响应不是合法 JSON（Unexpected token < in JSON）',
    };
    expect(pickBalanceError(s)).toBe(
      '账号服务响应不是合法 JSON（Unexpected token < in JSON）',
    );
  });

  it('② ⚠️ 反向：只有兜底原因时不能凭空造一个具体原因', () => {
    const s: OfficialGatewayState = {
      ...INITIAL,
      status: 'error',
      error: '无法读取算力余额',
      balanceError: null,
    };
    expect(pickBalanceError(s)).toBe('无法读取算力余额');
  });

  it('③ 没失败时返回 null（界面据此不显示任何错误文案）', () => {
    expect(pickBalanceError(INITIAL)).toBeNull();
    expect(pickBalanceError({ ...INITIAL, status: 'ready', error: null })).toBeNull();
  });

  it('④ balanceError 优先于 error，即使 error 也有值', () => {
    expect(
      pickBalanceError({ ...INITIAL, error: '兜底', balanceError: '具体' }),
    ).toBe('具体');
  });
});

describe('balanceErrorRecorded —— 具体原因的写入与清除', () => {
  it('写入后 pickBalanceError 立刻拿到它', () => {
    const s = reducer(INITIAL, balanceErrorRecorded('账号服务返回 502 Bad Gateway'));
    expect(pickBalanceError(s)).toBe('账号服务返回 502 Bad Gateway');
  });

  // 这条是本文件真正的承重用例：thunk 在**重试开始时**清空原因
  // （见 extraReducers 的 pending 分支）。若那条被去掉，界面会在
  // 「正在重试」的同时继续显示上一次的具体原因 ——
  // 用户会以为问题还在，其实已经换成别的了。
  it('⑤ 重试开始时清空上一次的原因（不让已修好的问题继续显示）', () => {
    let s = reducer(INITIAL, balanceErrorRecorded('账号服务响应不是合法 JSON'));
    expect(pickBalanceError(s)).toBe('账号服务响应不是合法 JSON');

    s = reducer(s, { type: fetchOfficialGatewayBalance.pending.type });
    expect(s.balanceError).toBeNull();
    expect(pickBalanceError(s)).toBeNull();
  });

  it('⑥ clearBalance 一并清掉两个字段', () => {
    let s = reducer(INITIAL, balanceErrorRecorded('具体原因'));
    s = reducer(s, { type: fetchOfficialGatewayBalance.rejected.type });
    expect(s.error).not.toBeNull();

    s = reducer(s, clearBalance());
    expect(s.balanceError).toBeNull();
    expect(s.error).toBeNull();
    expect(pickBalanceError(s)).toBeNull();
  });
});
