/**
 * tidyDecisions 守卫 —— plan 166 §4.26（文件状态机唯一持久层）。
 *
 * ⭐ 守四件事：
 * 1. 决定写入 / 覆盖 / 删除（重新处理）都幂等可靠；
 * 2. **旧「忽略列表」迁移**：旧键路径并入为 `kept`，且旧键被清掉（迁移幂等）；
 * 3. 坏 JSON / localStorage 抛错 ⇒ 不抛，当作没有决定；
 * 4. 形状消毒：非 kept/trashed 的 `d`、非字符串路径一律丢弃。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  decideTidyPath,
  loadTidyDecisions,
  undecideTidyPath,
} from '../tidyDecisions';

beforeEach(() => {
  localStorage.clear();
});

describe('tidyDecisions —— 文件状态机持久层', () => {
  it('⭐ 决定写入 / 覆盖 / 重新处理（删除）', () => {
    expect(loadTidyDecisions()).toEqual({});
    decideTidyPath('a.md', 'kept', 'rule');
    decideTidyPath('b.md', 'trashed', 'ai');
    let map = loadTidyDecisions();
    expect(map['a.md']).toMatchObject({ d: 'kept', src: 'rule' });
    expect(map['b.md']).toMatchObject({ d: 'trashed', src: 'ai' });
    expect(map['a.md']!.at).toBeGreaterThan(0);

    // 覆盖：同一文件重新决定
    decideTidyPath('a.md', 'trashed', 'rule');
    map = loadTidyDecisions();
    expect(map['a.md']!.d).toBe('trashed');

    // ↩ 重新处理 = 删记录
    map = undecideTidyPath('a.md');
    expect(map['a.md']).toBeUndefined();
    expect(map['b.md']).toBeDefined();
    // 没有记录 ⇒ 幂等
    expect(() => undecideTidyPath('ghost.md')).not.toThrow();
  });

  it('⭐⭐ 旧「忽略列表」迁移：并入为 kept 且旧键被删（幂等）', () => {
    localStorage.setItem(
      'clawdao:space:organizeIgnored',
      JSON.stringify(['old1.md', 'old2.md']),
    );
    const map = loadTidyDecisions();
    expect(map['old1.md']).toMatchObject({ d: 'kept', src: 'rule' });
    expect(map['old2.md']).toMatchObject({ d: 'kept' });
    expect(localStorage.getItem('clawdao:space:organizeIgnored')).toBeNull();
    // 已有新决定不被覆盖；再读一次（幂等，旧键已删）
    decideTidyPath('old1.md', 'trashed', 'rule');
    const again = loadTidyDecisions();
    expect(again['old1.md']!.d).toBe('trashed');
  });

  it('⭐ 坏 JSON / localStorage 抛错 ⇒ 当作没有决定，不抛', () => {
    localStorage.setItem('clawdao:space:tidyDecisions', '{oops');
    expect(loadTidyDecisions()).toEqual({});
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    expect(() => decideTidyPath('a.md', 'kept', 'rule')).not.toThrow();
    spy.mockRestore();
  });

  it('⭐ 形状消毒：非法条目丢弃，不进状态机', () => {
    localStorage.setItem(
      'clawdao:space:tidyDecisions',
      JSON.stringify({
        good: { d: 'kept', at: 5, src: 'ai' },
        badD: { d: 'destroy', at: 5, src: 'rule' },
        notObj: 'oops',
        noPath: null,
      }),
    );
    const map = loadTidyDecisions();
    expect(Object.keys(map)).toEqual(['good']);
    expect(map['good']).toEqual({ d: 'kept', at: 5, src: 'ai' });
  });
});
