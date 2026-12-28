import { describe, it, expect } from 'vitest';
import { activeMentionRange, applyMention, makeMentionToken } from '../MentionMenu';

describe('activeMentionRange', () => {
  const at = (text: string) => {
    const r = activeMentionRange(text, text.length);
    return r ? { start: r.start, query: r.query } : null;
  };

  it('抓行首的 @', () => {
    expect(at('@doc')).toEqual({ start: 0, query: 'doc' });
  });

  it('抓空白后的 @，start 指向 @ 本身', () => {
    expect(at('看下 @gui')).toEqual({ start: 3, query: 'gui' });
  });

  it('@ 后面跟路径斜杠也算 token（不按 / 断开）', () => {
    expect(at('@docs/guides/x.md')).toEqual({ start: 0, query: 'docs/guides/x.md' });
  });

  it('空 query（刚打完 @）也算，菜单要弹出来', () => {
    expect(at('@')).toEqual({ start: 0, query: '' });
  });

  it('邮箱里的 @ 不算 —— 前面是字母不是空白', () => {
    expect(at('a@b.com')).toBeNull();
  });

  it('光标不在 token 尾部时按光标切，不受后面文字影响', () => {
    // "@gui|de text" —— 光标在 de 之前
    expect(activeMentionRange('@guide text', 4)).toEqual({ start: 0, query: 'gui' });
  });

  it('token 已被空格收尾 → 不再算 active', () => {
    expect(at('@docs/x.md 然后呢')).toBeNull();
  });
});

describe('applyMention', () => {
  it('把 @query 换成 @路径 + 空格，光标落到空格后', () => {
    const r = applyMention('看下 @gui', 7, 'docs/guides/x.md');
    expect(r.text).toBe('看下 @docs/guides/x.md ');
    expect(r.caret).toBe(r.text.length);
  });

  it('保留 token 之后的文本', () => {
    const r = applyMention('@gui 后面还有字', 4, 'a.md');
    expect(r.text).toBe('@a.md  后面还有字');
  });

  it('路径带空格 → 加引号（pi 的 quoted mention 约定）', () => {
    expect(applyMention('@x', 2, 'my docs/a.md').text).toBe('@"my docs/a.md" ');
  });

  it('没有 active token 时原样返回（不要瞎插）', () => {
    expect(applyMention('hello', 5, 'a.md')).toEqual({ text: 'hello', caret: 5 });
  });
});

describe('makeMentionToken', () => {
  it('拖拽落点用：直接生成 token', () => {
    expect(makeMentionToken('src/a.ts')).toBe('@src/a.ts ');
    expect(makeMentionToken('my dir')).toBe('@"my dir" ');
  });
});
