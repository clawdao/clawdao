import { describe, expect, it } from 'vitest';
import type { Session, SessionMessage } from '../../store/sessionSlice';
import { cleanAndTruncate, resolveDisplayName, resolveProjectSubtitle } from './derive';

const userMsg = (content: string, timestamp = '2026-07-16T10:00:00Z'): SessionMessage => ({
  id: 'm1', role: 'user', content, timestamp,
});

const asstMsg = (content: string): SessionMessage => ({
  id: 'm2', role: 'agent', content, timestamp: '2026-07-16T10:00:01Z',
});

const session = (over: Partial<Session> = {}): Session => ({
  id: 's1',
  title: '',
  agentIds: [],
  messages: [],
  characterId: null,
  avatarType: null,
  avatarModelUrl: null,
  createdAt: '2026-07-16T10:00:00Z',
  updatedAt: '2026-07-16T10:00:00Z',
  ...over,
});

const NOW = Date.parse('2026-07-16T10:01:00Z'); // 1 min after the default fixture

describe('cleanAndTruncate (§2.2)', () => {
  it('drops fenced code blocks', () => {
    expect(cleanAndTruncate('前面 ```const x = 1``` 后面', 64)).toBe('前面 后面');
  });

  it('replaces inline backticks with placeholder', () => {
    expect(cleanAndTruncate('用 `npm i` 装一下', 64)).toBe('用 代码 装一下');
  });

  it('strips URLs but keeps surrounding text', () => {
    expect(cleanAndTruncate('看 https://example.com/foo 那个站', 64)).toBe('看 那个站');
  });

  it('collapses all whitespace runs to a single space', () => {
    expect(cleanAndTruncate('多\t空白\n合并', 64)).toBe('多 空白 合并');
  });

  it('cuts at the first sentence boundary when present', () => {
    expect(cleanAndTruncate('一句。两句。', 64)).toBe('一句。');
  });

  it('enforces the CN 24-char cap with ellipsis', () => {
    const long = '一'.repeat(30);
    expect(cleanAndTruncate(long)).toHaveLength(25); // 24 chars + …
  });

  it('enforces the EN 48-char cap with ellipsis', () => {
    const long = 'a'.repeat(60);
    expect(cleanAndTruncate(long)).toHaveLength(49); // 48 chars + …
  });

  it('returns empty string for purely whitespace / codeless input', () => {
    expect(cleanAndTruncate('   ```\n```  ')).toBe('');
  });
});

describe('resolveDisplayName (§2.1 priority chain)', () => {
  it('returns the sticky title when set, ignoring messages', () => {
    const s = session({ title: '我的 clawdao', messages: [userMsg('清理一下')] });
    expect(resolveDisplayName(s, 1)).toBe('我的 clawdao');
  });

  it('falls back to cleaned first user message when title is empty', () => {
    const s = session({ messages: [userMsg('请帮我把项目计划梳理一下')] });
    expect(resolveDisplayName(s, 0)).toMatch(/^请帮我把项目计划梳理/);
  });

  it('falls back to assistant message when no user message exists', () => {
    const s = session({ messages: [asstMsg('这是助理先说一句')] });
    expect(resolveDisplayName(s, 0)).toBe('这是助理先说一句');
  });

  it('returns the ordinal fallback when nothing is usable', () => {
    expect(resolveDisplayName(session(), 7)).toBe('未命名会话 #7');
  });
});

describe('resolveProjectSubtitle (§3 30s gate + fallbacks)', () => {
  it('returns "尚未发起对话" for an empty project', () => {
    expect(resolveProjectSubtitle([], NOW)).toBe('尚未发起对话');
  });

  it('uses the first landed session — skips unlanded (created <30s ago)', () => {
    const fresh = session({
      id: 'fresh', createdAt: '2026-07-16T10:00:45Z', // 15s before NOW
      messages: [userMsg('刚发的')],
    });
    const old = session({
      id: 'old', createdAt: '2026-07-16T09:50:00Z', // 11 min before NOW
      messages: [userMsg('老的已落地的')],
    });
    expect(resolveProjectSubtitle([fresh, old], NOW)).toBe('老的已落地的');
  });

  it('falls back to the freshest session when nothing has landed yet', () => {
    const fresh = session({
      title: '已命名但未落地',
      createdAt: '2026-07-16T10:00:30Z', // 30s before NOW — still in window
      messages: [userMsg('随便聊')],
    });
    expect(resolveProjectSubtitle([fresh], NOW)).toBe('已命名但未落地');
  });

  it('returns aggregate fallback when all sessions are unnamed / contentless', () => {
    const a = session({ id: 'a', title: '', createdAt: '2026-07-15T10:00:00Z', messages: [] });
    const b = session({ id: 'b', title: '', createdAt: '2026-07-16T09:50:00Z', messages: [] });
    expect(resolveProjectSubtitle([a, b], NOW)).toBe('静默活动 2 条');
  });

  it('truncates the subtitle to <=32 unicode chars (whichever cap fired first)', () => {
    // CN_MAX=24 inside resolveDisplayName fires first for long Chinese.
    // SUBTITLE_MAX=32 outside is the upper bound for shorter inputs.
    const long = '中'.repeat(40);
    const s = session({
      title: '',
      createdAt: '2026-07-16T09:50:00Z',
      messages: [userMsg(long)],
    });
    expect([...resolveProjectSubtitle([s], NOW)].length).toBeLessThanOrEqual(33);
    // Mixed short text — only the subtitle cap fires, output capped at 32 + …
    const short = '中'.repeat(20);
    const s2 = session({
      title: '',
      createdAt: '2026-07-16T09:50:00Z',
      messages: [userMsg(short)],
    });
    expect([...resolveProjectSubtitle([s2], NOW)].length).toBe(20);
  });
});

describe('resolveDisplayName — injected project-context strip (2026-09-08)', () => {
  // Sidecar prepends `<project cwd>` XML + 项目目录规则 bullets before the
  // real user input; bug 003 family left those markers in derived titles.
  const INJECTED =
    '<project cwd="/Users/x/proj"><context from="CLAUDE.md">守则</context></project>\n' +
    '## 项目目录规则（v1.0.24-pi+ U9 — 必读）\n- 先读 CLAUDE.md\n\n查一下这个报错';

  it('heals a dirty persisted title that still carries the injected XML', () => {
    const s = session({ title: INJECTED });
    expect(resolveDisplayName(s, 1)).toBe('查一下这个报错');
  });

  it('strips the XML before deriving the fallback title from the first user message', () => {
    const s = session({ title: '', messages: [userMsg(INJECTED)] });
    expect(resolveDisplayName(s, 1)).toBe('查一下这个报错');
  });
});
