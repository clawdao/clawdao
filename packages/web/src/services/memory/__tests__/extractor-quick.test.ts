/**
 * services/memory/__tests__/extractor-quick.test.ts — Layer 2.
 *
 * Locks the 4 regex patterns in extractor/quick.ts. Each pattern is
 * one-character-edit fragile; this test catches the regression where a
 * widened character class accidentally starts matching unrelated sentences.
 *
 * No mocks — extractQuickFacts is a pure function.
 */

import { describe, it, expect } from 'vitest';
import { extractQuickFacts } from '../extractor/quick';

const ctx = { scope: 'global' as const, scopeOwner: null };

function only(memories: ReturnType<typeof extractQuickFacts>, type: string) {
  return memories.filter((m) => m.type === type);
}

describe('extractQuickFacts — pattern 1: preference (我喜欢/讨厌/...)', () => {
  it('matches "我喜欢简洁的回答" → preference with verb=喜欢', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我喜欢简洁的回答' }], ctx);
    const prefs = only(out, 'preference');
    expect(prefs).toHaveLength(1);
    expect(prefs[0].subject).toBe('user');
    expect(prefs[0].predicate).toBe('喜欢');
    expect(prefs[0].content).toContain('简洁的回答');
  });

  it('matches all 6 verb variants', () => {
    const verbs = ['喜欢', '讨厌', '不喜欢', '不爱', '不想', '想要', '需要'];
    for (const verb of verbs) {
      const out = extractQuickFacts([{ role: 'user', content: `我${verb}X的内容` }], ctx);
      const prefs = only(out, 'preference');
      if (verb === '不爱') {
        // 不爱 only matches as substring of "我不爱X"; verify caught
        expect(prefs.length).toBeGreaterThanOrEqual(1);
      } else {
        expect(prefs.length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('does NOT match "我们喜欢" — the regex requires literal 我 before the verb', () => {
    // Pattern 1 requires 我 + verb as a contiguous substring. "我们喜欢" starts
    // with 我们, not 我, so the pattern is silent. This documents the
    // current behavior so a future tightening (e.g. \b我\b) shows up as a
    // deliberate test change.
    const out = extractQuickFacts([{ role: 'user', content: '我们喜欢蓝色' }], ctx);
    const prefs = only(out, 'preference');
    expect(prefs.length).toBe(0);
  });
});

describe('extractQuickFacts — pattern 2: identity (我叫/我是 X)', () => {
  it('matches "我叫 Alice" → fact with predicate=name', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我叫 Alice' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'name');
    expect(facts).toHaveLength(1);
    expect(facts[0].content).toContain('Alice');
    expect(facts[0].priority).toBe('permanent');
  });

  it('matches "我是张三" without a space', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我是张三' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'name');
    expect(facts).toHaveLength(1);
    expect(facts[0].content).toContain('张三');
  });

  it('stops at the first punctuation', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我叫 Alice，今年 20 岁' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'name');
    expect(facts[0].content).toContain('Alice');
    expect(facts[0].content).not.toContain('20');
  });
});

describe('extractQuickFacts — pattern 3: tooling (X 使用/用 Y)', () => {
  it('matches "项目使用 React" → fact with predicate=uses-tool, subject normalized to project', () => {
    const out = extractQuickFacts([{ role: 'user', content: '项目使用 React' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'uses-tool');
    expect(facts).toHaveLength(1);
    expect(facts[0].subject).toBe('project');
    expect(facts[0].content).toContain('React');
  });

  it('normalizes "我们" subject to "project"', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我们用 pnpm' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'uses-tool');
    expect(facts).toHaveLength(1);
    expect(facts[0].subject).toBe('project');
  });

  it('normalizes "系统" subject to "project"', () => {
    const out = extractQuickFacts([{ role: 'user', content: '系统使用 Docker' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'uses-tool');
    expect(facts).toHaveLength(1);
    expect(facts[0].subject).toBe('project');
  });

  it('accepts version-suffixed tool names', () => {
    const out = extractQuickFacts([{ role: 'user', content: '系统使用 Node.js' }], ctx);
    const facts = only(out, 'fact').filter((m) => m.predicate === 'uses-tool');
    expect(facts[0].content).toContain('Node.js');
  });
});

describe('extractQuickFacts — pattern 4: 记住 / remember', () => {
  it('matches "记住：X" with full-width colon', () => {
    const out = extractQuickFacts([{ role: 'user', content: '记住：周一开会' }], ctx);
    const remembers = only(out, 'fact').filter((m) => (m.tags ?? []).includes('user-marked'));
    expect(remembers).toHaveLength(1);
    expect(remembers[0].content).toBe('周一开会');
    expect(remembers[0].confidence).toBe(0.9);
  });

  it('matches "记住，X" with full-width comma', () => {
    const out = extractQuickFacts([{ role: 'user', content: '记住，密码不要泄漏' }], ctx);
    const remembers = only(out, 'fact').filter((m) => (m.tags ?? []).includes('user-marked'));
    expect(remembers).toHaveLength(1);
    expect(remembers[0].content).toBe('密码不要泄漏');
  });

  it('matches "记住: X" with ASCII colon', () => {
    const out = extractQuickFacts([{ role: 'user', content: '记住: 测试覆盖率 > 70%' }], ctx);
    const remembers = only(out, 'fact').filter((m) => (m.tags ?? []).includes('user-marked'));
    expect(remembers).toHaveLength(1);
  });
});

describe('extractQuickFacts — guards + dedup', () => {
  it('ignores ultra-short utterances (< 4 chars)', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我喜欢' }], ctx);
    expect(out).toEqual([]);
  });

  it('ignores ultra-long utterances (> 400 chars)', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我喜欢 ' + 'X'.repeat(500) }], ctx);
    expect(out).toEqual([]);
  });

  it('only processes user-role messages', () => {
    const out = extractQuickFacts([
      { role: 'assistant', content: '记住：这是助手说的话' },
      { role: 'system', content: '记住：这是系统消息' },
    ], ctx);
    expect(out).toEqual([]);
  });

  it('dedups same content+type within a batch', () => {
    const out = extractQuickFacts([
      { role: 'user', content: '我喜欢蓝色' },
      { role: 'user', content: '我喜欢蓝色' },
    ], ctx);
    const prefs = only(out, 'preference');
    expect(prefs).toHaveLength(1);
  });

  it('propagates ctx.scope + scopeOwner into every extracted memory', () => {
    const agentCtx = { scope: 'agent' as const, scopeOwner: 'alice' };
    const out = extractQuickFacts([{ role: 'user', content: '我叫 Bob' }], agentCtx);
    expect(out[0].scope).toBe('agent');
    expect(out[0].scopeOwner).toBe('alice');
  });

  it('tags each memory with quick-rule + a pattern-specific tag', () => {
    const out = extractQuickFacts([{ role: 'user', content: '我喜欢简洁' }], ctx);
    expect(out[0].tags).toEqual(expect.arrayContaining(['quick-rule', 'preference']));
  });

  it('handles messages with content that is not a string', () => {
    // Skips silently.
    const out = extractQuickFacts(
      // @ts-expect-error simulate malformed input
      [{ role: 'user', content: { not: 'a string' } }],
      ctx,
    );
    expect(out).toEqual([]);
  });
});
