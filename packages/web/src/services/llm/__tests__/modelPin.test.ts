/**
 * modelPin.test.ts —— 「本轮生效的 pin」推导的守卫。
 *
 * ⭐ v1.0.33 / fix-37 —— 这条推导是**网关令牌能否取到**的前提：
 *   判据若用会话创建时捕获的 pin ⇒ 会出现「pin 指向网关、令牌却没带」⇒ 401。
 *
 * 纯函数 ⇒ 行为级断言，不需要静态钉。
 */
import { describe, it, expect } from 'vitest';
import { effectiveModelPin } from '../modelPin';

describe('effectiveModelPin —— 本轮 pin 优先于会话创建时的 pin', () => {
  it('① 本轮给了 ⇒ 用本轮的（派工路每轮解析一次员工的模型）', () => {
    const pin = effectiveModelPin(
      { modelProvider: 'minimax-cn', modelName: 'MiniMax-M3.1-Flash' },
      { modelProvider: 'deepseek', modelName: 'deepseek-chat' },
    );
    expect(pin.modelProvider).toBe('minimax-cn');
    expect(pin.modelName).toBe('MiniMax-M3.1-Flash');
  });

  it('② 本轮没给 ⇒ 回落会话创建时的 pin（老行为不变）', () => {
    const pin = effectiveModelPin(
      undefined,
      { modelProvider: 'minimax-cn', modelName: 'MiniMax-M3' },
    );
    expect(pin.modelProvider).toBe('minimax-cn');
    expect(pin.modelName).toBe('MiniMax-M3');
  });

  it('③ 本轮只给了 provider ⇒ 模型名回落会话级的（不拼出半截 pin）', () => {
    const pin = effectiveModelPin(
      { modelProvider: 'minimax-cn' },
      { modelProvider: 'deepseek', modelName: 'deepseek-chat' },
    );
    expect(pin.modelProvider).toBe('minimax-cn');
    expect(pin.modelName).toBe('deepseek-chat');
  });

  it('④ 两边都没有 ⇒ 空 pin（调用方据此「不发 pin」，让 sidecar 自己选）', () => {
    const pin = effectiveModelPin(undefined, {});
    expect(pin.modelProvider).toBeUndefined();
    expect(pin.modelName).toBeUndefined();
  });
});
