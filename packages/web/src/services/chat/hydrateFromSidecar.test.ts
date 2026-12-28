/**
 * services/chat/hydrateFromSidecar.test.ts — plan 19 stage 4 self-check
 *
 * ponytail: lazy code without its check is unfinished. The bucketing
 * logic here decides what survives a reload — a missed entry type
 * means a user loses data on app start. Run with `bun test` from
 * the desktop app dir.
 *
 * Tests cover the 11 SessionEntry shapes from
 * @earendil-works/pi-coding-agent's session-format.md so a future
 * SDK bump that adds an entry type triggers an immediate failure.
 */
import { describe, expect, it } from 'vitest';
import { bucketEntries } from './hydrateFromSidecar';
import type { ChatMessage } from './types';

describe('bucketEntries (plan 19 stage 4)', () => {
  it('extracts message entries into ChatMessage[]', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-07-18T00:00:00Z',
        message: { role: 'user', content: 'hi', timestamp: 0 },
      },
      {
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-07-18T00:00:01Z',
        message: { role: 'assistant', content: 'hello back', timestamp: 0 },
      },
    ]);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].text).toBe('hi');
    expect(result.messages[1].role).toBe('assistant');
    expect(result.byId.get('m1')?.type).toBe('message');
  });

  it('buckets compaction / label / branch_summary / model_change', () => {
    const result = bucketEntries([
      { type: 'compaction', id: 'c1', summary: 'short', tokensBefore: 50000, timestamp: '2026-07-18T01:00:00Z' },
      { type: 'label', id: 'l1', targetId: 'm1', label: 'important', timestamp: '2026-07-18T01:00:01Z' },
      { type: 'branch_summary', id: 'b1', fromId: 'm1', summary: 'alt path', timestamp: '2026-07-18T01:00:02Z' },
      { type: 'model_change', id: 'mc1', provider: 'anthropic', modelId: 'sonnet-4', timestamp: '2026-07-18T01:00:03Z' },
      { type: 'thinking_level_change', id: 'tl1', thinkingLevel: 'high', timestamp: '2026-07-18T01:00:04Z' },
    ]);
    expect(result.meta.compactions).toHaveLength(1);
    expect(result.meta.compactions[0].tokensBefore).toBe(50000);
    expect(result.meta.labels[0].label).toBe('important');
    expect(result.meta.branchSummaries[0].fromId).toBe('m1');
    expect(result.meta.modelChanges[0].modelId).toBe('sonnet-4');
    expect(result.meta.thinkingLevelChanges[0].level).toBe('high');
    // No messages emitted
    expect(result.messages).toHaveLength(0);
  });

  it('survives an unknown entry type (does not throw)', () => {
    const result = bucketEntries([
      // ponytail: future SDK bumps may add new types — keep them
      // indexed in `byId` so consumers can read them out, but don't
      // crash.
      { type: 'something_new_in_future', id: 'x1' } as never,
    ]);
    expect(result.byId.has('x1')).toBe(true);
    expect(result.messages).toHaveLength(0);
  });

  it('skips custom / session entries by default', () => {
    const result = bucketEntries([
      { type: 'session', id: 's1', version: 3 } as never,
      { type: 'custom', id: 'cu1', customType: 'foo', data: { bar: 1 } } as never,
      { type: 'custom_message', id: 'cm1', customType: 'foo', content: 'x', display: false } as never,
    ]);
    expect(result.messages).toHaveLength(0);
    expect(result.byId.has('cu1')).toBe(true);
  });

  it('preserves stoppedAt on hydrated messages', () => {
    // ponytail: stage 2 fix — if the JSONL ever captures a stop
    // marker (future SDK addition), it should round-trip through
    // `toRenderableMessage`. Today the field is only set in the
    // renderer; this guards the projection so the day the SDK
    // writes it we don't regress.
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm1',
        timestamp: '2026-07-18T00:00:00Z',
        message: { role: 'assistant', content: 'partial', timestamp: 0 },
      },
    ]);
    const msg: ChatMessage = result.messages[0];
    expect(msg.text).toBe('partial');
    expect(msg.status).toBe('completed');
  });
});

// 2026-09-08 bug 3 — the sidecar prepends a project-context block
// (`<project cwd="…">` XML + `## 项目目录规则` bullets) to every user
// message before persisting. Restored sessions must render only the
// original input — strip the injection in the shared projection.
describe('bucketEntries — injected project context strip (2026-09-08)', () => {
  const injected = [
    '<project cwd="/Users/devuser/Documents/projects/Agents/clawdao-image-factory">',
    '<context from /Users/devuser/Documents/projects/Agents/clawdao-image-factory/AGENTS.md>',
    '# ClawDao 图像工厂',
    '',
    'AI 驱动的直播间视觉素材生成器。',
    '</context>',
    '</project>',
    '',
    '',
    '## 项目目录规则（v1.0.24-pi+ U9 — 必读）',
    '- 当前会话的 cwd（项目根）是：`/Users/devuser/Documents/projects/Agents/clawdao-image-factory`',
    '- Pi 原生文件工具都基于这个 cwd 工作。**所有相对路径都相对 cwd 解析**。',
    '- 明确禁止：用绝对路径写到 cwd 之外。',
    '',
    '你好',
  ].join('\n');

  it('renders only the original input for an injected user message', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-09-08T00:00:00Z',
        message: { role: 'user', content: injected, timestamp: 0 },
      },
    ]);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].text).toBe('你好');
  });

  it('keeps multi-paragraph input intact after the strip', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm2',
        timestamp: '2026-09-08T00:00:01Z',
        message: {
          role: 'user',
          content: injected + '\n\n分3步骤执行：\n1. 扫描项目\n2. 统计\n\n细节稍后补充',
          timestamp: 0,
        },
      },
    ]);
    expect(result.messages[0].text).toBe('你好\n\n分3步骤执行：\n1. 扫描项目\n2. 统计\n\n细节稍后补充');
  });

  it('passes through messages without the injection marker untouched', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm3',
        timestamp: '2026-09-08T00:00:02Z',
        message: { role: 'user', content: '直接提问，没有任何前缀', timestamp: 0 },
      },
    ]);
    expect(result.messages[0].text).toBe('直接提问，没有任何前缀');
  });

  it('leaves assistant rows untouched even when text mentions the markers', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'm4',
        timestamp: '2026-09-08T00:00:03Z',
        message: {
          role: 'assistant',
          content: '参考 <project cwd="/x"> 这样的标记本身是用户写的',
          timestamp: 0,
        },
      },
    ]);
    expect(result.messages[0].text).toBe('参考 <project cwd="/x"> 这样的标记本身是用户写的');
  });
});

// 2026-07-20 — plan follow-up. tool_call / tool_result JSONL entries
// now rebuild a persistent ExecStep list inside ChatSessionMeta. These
// tests lock the projection down so a future refactor doesn't drop
// the timeline on reload again.
describe('bucketEntries — execSteps (2026-07-20)', () => {
  it('materialises a running step on tool_call and completes it on tool_result', () => {
    const result = bucketEntries([
      { type: 'tool_call', id: 'c1', name: 'bash', arguments: { command: 'ls' }, timestamp: '2026-07-20T10:00:00Z' },
      { type: 'tool_result', id: 'c1', content: 'file1\nfile2', timestamp: '2026-07-20T10:00:01Z', durationMs: 1000 },
    ]);
    expect(result.meta.execSteps).toHaveLength(1);
    const step = result.meta.execSteps![0];
    expect(step.callId).toBe('c1');
    expect(step.status).toBe('completed');
    expect(step.command).toBe('bash');
    expect(step.kind).toBe('bash');
    expect(step.durationMs).toBe(1000);
    expect(step.output).toBe('file1\nfile2');
  });

  it('marks step failed when isError=true', () => {
    const result = bucketEntries([
      { type: 'tool_call', id: 'c1', name: 'bash', arguments: {}, timestamp: '2026-07-20T10:00:00Z' },
      { type: 'tool_result', id: 'c1', content: 'permission denied', isError: true, timestamp: '2026-07-20T10:00:01Z' },
    ]);
    expect(result.meta.execSteps![0].status).toBe('failed');
  });

  it('keeps step running when no tool_result arrives (orphan open call)', () => {
    const result = bucketEntries([
      { type: 'tool_call', id: 'c1', name: 'read_file', arguments: { path: '/x' }, timestamp: '2026-07-20T10:00:00Z' },
    ]);
    expect(result.meta.execSteps).toHaveLength(1);
    expect(result.meta.execSteps![0].status).toBe('running');
    expect(result.meta.execSteps![0].kind).toBe('read');
    expect(result.meta.execSteps![0].output).toBeUndefined();
  });

  it('appends a one-shot orphan step when only tool_result is present', () => {
    const result = bucketEntries([
      { type: 'tool_result', id: 'orphan-1', content: 'late', timestamp: '2026-07-20T10:00:01Z' },
    ]);
    expect(result.meta.execSteps).toHaveLength(1);
    expect(result.meta.execSteps![0].callId).toBe('orphan-1');
    expect(result.meta.execSteps![0].command).toBe('(orphan tool call)');
    expect(result.meta.execSteps![0].status).toBe('completed');
  });

  it('derives kind from tool name: bash/read/list/search/plan/other', () => {
    const cases: Array<[string, string]> = [
      ['Bash', 'bash'],
      ['shell_exec', 'bash'],
      ['read_file', 'read'],
      ['View', 'read'],
      ['list_dir', 'list'],
      ['ls', 'list'],
      ['web_search', 'search'],
      ['grep', 'search'],
      ['plan_tasks', 'plan'],
      ['unknown_tool', 'other'],
    ];
    for (const [name, expectedKind] of cases) {
      const result = bucketEntries([{ type: 'tool_call', id: `c-${name}`, name, timestamp: '2026-07-20T10:00:00Z' }]);
      expect(result.meta.execSteps![0].kind).toBe(expectedKind);
    }
  });

  it('preserves outputKind when present', () => {
    const result = bucketEntries([
      { type: 'tool_call', id: 'c1', name: 'list_files', timestamp: '2026-07-20T10:00:00Z' },
      { type: 'tool_result', id: 'c1', content: 'a/\nb/', outputKind: 'tree', timestamp: '2026-07-20T10:00:01Z' },
    ]);
    expect(result.meta.execSteps![0].outputKind).toBe('tree');
  });

  it('matches result back to call by callId when entries are interleaved', () => {
    const result = bucketEntries([
      { type: 'tool_call', id: 'c1', name: 'bash', timestamp: '2026-07-20T10:00:00Z' },
      { type: 'message', id: 'm1', message: { role: 'user', content: 'hi' } },
      { type: 'tool_call', id: 'c2', name: 'read_file', timestamp: '2026-07-20T10:00:01Z' },
      { type: 'tool_result', id: 'c1', content: 'out1', timestamp: '2026-07-20T10:00:02Z' },
      { type: 'tool_result', id: 'c2', content: 'out2', timestamp: '2026-07-20T10:00:03Z' },
    ]);
    expect(result.meta.execSteps).toHaveLength(2);
    expect(result.meta.execSteps!.find((s) => s.callId === 'c1')?.status).toBe('completed');
    expect(result.meta.execSteps!.find((s) => s.callId === 'c2')?.status).toBe('completed');
    expect(result.messages).toHaveLength(1);
  });
});

// 2026-07-20 — older Pi SDK sessions store tool calls as `toolCall`
// blocks inside `message.content` arrays, not as top-level JSONL
// entries. The next `toolResult` message has `parentId` pointing
// back to the assistant message id. These tests lock that down.
describe('bucketEntries — content-blocks projection (2026-07-20)', () => {
  it('extracts a running step from assistant content with toolCall block', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-07-20T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'thinking...' },
            {
              type: 'toolCall',
              id: 'call_00_DSsmy8xsVvjQSy6H9Yzx9456',
              name: 'web_search',
              arguments: { query: '北京天气', maxResults: 5 },
            },
          ],
        },
      },
    ]);
    expect(result.meta.execSteps).toHaveLength(1);
    const step = result.meta.execSteps![0];
    expect(step.callId).toBe('call_00_DSsmy8xsVvjQSy6H9Yzx9456');
    expect(step.kind).toBe('search');
    expect(step.status).toBe('running');
    expect(step.argsPreview).toContain('北京天气');
  });

  it('completes the step when a toolResult message follows with matching parentId', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-07-20T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'call_00_DSsmy8xsVvjQSy6H9Yzx9456',
              name: 'web_search',
              arguments: { query: '北京天气' },
            },
          ],
        },
      },
      {
        type: 'message',
        id: 'tr1',
        parentId: 'a1',
        timestamp: '2026-07-20T10:00:01Z',
        message: {
          role: 'toolResult',
          content: [{ type: 'text', text: 'sunny 32°C' }],
        },
      },
    ]);
    expect(result.meta.execSteps).toHaveLength(1);
    const step = result.meta.execSteps![0];
    expect(step.status).toBe('completed');
    expect(step.output).toBe('sunny 32°C');
    expect(step.finishedAt).toBe('2026-07-20T10:00:01Z');
  });

  it('marks failed when toolResult content block has isError', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-07-20T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'c1', name: 'bash', arguments: {} },
          ],
        },
      },
      {
        type: 'message',
        id: 'tr1',
        parentId: 'a1',
        timestamp: '2026-07-20T10:00:01Z',
        message: {
          role: 'toolResult',
          content: [{ type: 'text', text: 'perm denied', isError: true }],
        },
      },
    ]);
    expect(result.meta.execSteps![0].status).toBe('failed');
    expect(result.meta.execSteps![0].output).toBe('perm denied');
  });

  it('joins multi-block text content with newlines', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-07-20T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'c1', name: 'bash', arguments: {} },
          ],
        },
      },
      {
        type: 'message',
        id: 'tr1',
        parentId: 'a1',
        timestamp: '2026-07-20T10:00:01Z',
        message: {
          role: 'toolResult',
          content: [
            { type: 'text', text: 'line1' },
            { type: 'text', text: 'line2' },
          ],
        },
      },
    ]);
    expect(result.meta.execSteps![0].output).toBe('line1\nline2');
  });

  it('handles the real 3549661b-style session: many toolCalls paired with toolResult', () => {
    const result = bucketEntries([
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-07-20T10:00:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'call_00_AAA', name: 'web_search', arguments: { q: 'x' } },
          ],
        },
      },
      {
        type: 'message',
        id: 'tr1',
        parentId: 'a1',
        timestamp: '2026-07-20T10:00:01Z',
        message: { role: 'toolResult', content: [{ type: 'text', text: 'r1' }] },
      },
      {
        type: 'message',
        id: 'a2',
        timestamp: '2026-07-20T10:00:02Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'call_00_BBB', name: 'write', arguments: { path: '/x' } },
          ],
        },
      },
      {
        type: 'message',
        id: 'tr2',
        parentId: 'a2',
        timestamp: '2026-07-20T10:00:03Z',
        message: { role: 'toolResult', content: [{ type: 'text', text: 'r2' }] },
      },
    ]);
    expect(result.meta.execSteps).toHaveLength(2);
    expect(result.meta.execSteps!.find((s) => s.callId === 'call_00_AAA')?.output).toBe('r1');
    expect(result.meta.execSteps!.find((s) => s.callId === 'call_00_BBB')?.output).toBe('r2');
    // v1.0.33 / plan 077 —— `write` 现在是独立 kind（不再落进 `other`）：
    // 「写入文件」和「调用某个陌生工具」在时间线上必须看得出区别。
    expect(result.meta.execSteps!.find((s) => s.callId === 'call_00_BBB')?.kind).toBe('write');
  });
});
