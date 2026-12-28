/**
 * components/chat/__tests__/execSummaryReloadParity.test.ts — v1.0.33 / plan 077
 *
 * 守卫「重载后 = 实时」这条不变量。
 *
 * ── 背景（plan 077 §1 取证）────────────────────────────────────────────
 * 用户报：执行中是一条干净的时间线，**重启后**同一份 session 变成一坨
 * 原始工具输出。真实样本 `~/ClawDao/sessions/ceo/ceo-1792840261794-1.jsonl`
 * 实测：324 条消息 → 320 条 assistant 气泡（其中 167 条是纯工具输出）；
 * 167 个步骤里 15 个**永远停在 running**（并行调用结果配错）。
 *
 * 这五条守卫分别钉住那三个断点 + 两个体验契约：
 *   G1 工具结果**不得**再变成对话气泡（根因 B）
 *   G2 重载后的步骤数 == 磁盘 toolCall 数，且没有步骤卡在 running（根因 C）
 *   G3 并行 toolCall 的结果必须回到**各自**的步骤（根因 C）
 *   G4 步骤标题**不得**出现原始 JSON（人话层契约）
 *   G5 每条 assistant 气泡都要能拿到步骤（根因 A：CEO 曾只给最后一条）
 *
 * ⭐ 这些守卫是**量具**：每条都必须在「修复前的代码」上变红。
 *   变异验证记录见 plan 077 §6。
 */
import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { bucketEntries } from '../../../services/chat/hydrateFromSidecar';
import { toRenderableMessage } from '../../../services/chat/types';
import { summarizeStep, buildSummaryLine, inferBashAction } from '../../../services/chat/summarizeStep';
import { deriveExecStepKind } from '../../../services/chat/types';
import { ChatBubble } from '../../ChatBubble';
import type {
  ChatMessage,
  ChatSessionMeta,
  ExecStep,
  ToolCallEntry,
} from '../../../services/chat/types';

beforeEach(() => {
  (globalThis as any).IntersectionObserver = class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    root = null; rootMargin = ''; thresholds = [];
  };
});

// ── 夹具：真实 Pi SDK JSONL 形状（截取自真实会话） ────────────────────
//
// ⭐ 形状与磁盘真值一致：
//   assistant 消息的 content = [text?, toolCall?] 块数组
//   toolResult 消息带 **toolCallId / toolName / isError / durationMs**
const FIXTURE = [
  {
    type: 'message',
    id: 'a1',
    parentId: 'u1',
    timestamp: '2026-10-24T11:11:58.106Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '我先看看项目结构' },
        { type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'cd /p && ls -la' } },
        { type: 'toolCall', id: 'call_2', name: 'bash', arguments: { command: 'cd /p && cat package.json' } },
      ],
    },
  },
  {
    type: 'message',
    id: 'tr1',
    parentId: 'a1',
    timestamp: '2026-10-24T11:11:58.108Z',
    message: {
      role: 'toolResult',
      toolCallId: 'call_1',
      toolName: 'bash',
      content: [{ type: 'text', text: 'total 1440\npackage.json' }],
      isError: false,
      durationMs: 420,
    },
  },
  {
    type: 'message',
    id: 'tr2',
    parentId: 'a1',
    timestamp: '2026-10-24T11:11:59.108Z',
    message: {
      role: 'toolResult',
      toolCallId: 'call_2',
      toolName: 'bash',
      content: [{ type: 'text', text: '{"name":"clawdao-image-factory"}' }],
      isError: false,
      durationMs: 130,
    },
  },
];

describe('plan 077 — 重载后 = 实时（守卫）', () => {
  // ── G1 ───────────────────────────────────────────────────────────────
  it('G1 · 工具结果不再变成对话气泡（根因 B）', () => {
    const { messages } = bucketEntries(FIXTURE as any);

    // ① 消息里**没有**工具结果行
    expect(messages, 'toolResult 被推进了 messages ⇒ 它会变成一个对话气泡').toHaveLength(1);
    expect(messages[0].role).toBe('assistant');

    // ② 原始工具输出**不在**任何一条消息正文里
    const bodies = messages.map((m) => toRenderableMessage({
      id: m.id, role: m.role, content: m.text, timestamp: m.timestamp, status: 'completed',
    }).text);
    expect(bodies.join('\n')).not.toContain('total 1440');
    expect(bodies.join('\n')).not.toContain('clawdao-image-factory"}');

    // ③ 角色映射表本身也得认 toolResult（防御性：即使有人把它塞进 messages）
    const asTool = toRenderableMessage({
      id: 'x', role: 'toolResult', content: 'whatever', status: 'completed',
    });
    expect(asTool.role, '`toolResult` 角色没被映射 ⇒ 兜底成 assistant ⇒ 又是气泡').toBe('tool');
  });

  // ── G2 ───────────────────────────────────────────────────────────────
  it('G2 · 步骤数 == 磁盘 toolCall 数，且没有步骤卡在 running（根因 C）', () => {
    const { meta } = bucketEntries(FIXTURE as any);
    const steps = meta.execSteps ?? [];

    const toolCallCount = FIXTURE.filter((e) => e.type === 'message').reduce((acc, e: any) => {
      const c = e.message?.content;
      if (!Array.isArray(c)) return acc;
      return acc + c.filter((b: any) => b.type === 'toolCall').length;
    }, 0);

    expect(steps).toHaveLength(toolCallCount);
    expect(
      steps.filter((s) => s.status === 'running'),
      '有步骤永远停在 running ⇒ 结果没配对回来',
    ).toHaveLength(0);
    expect(steps.every((s) => typeof s.output === 'string' && s.output.length > 0)).toBe(true);
  });

  // ── G3 ───────────────────────────────────────────────────────────────
  it('G3 · 并行 toolCall 的结果回到各自的步骤（不串台）', () => {
    const { meta } = bucketEntries(FIXTURE as any);
    const byCall = new Map((meta.execSteps ?? []).map((s) => [s.callId, s]));

    expect(byCall.get('call_1')?.output).toContain('total 1440');
    expect(byCall.get('call_1')?.output).not.toContain('clawdao-image-factory"}');
    expect(byCall.get('call_2')?.output).toContain('clawdao-image-factory"}');
    expect(byCall.get('call_2')?.output).not.toContain('total 1440');

    // 耗时也要各归各位（真实 SDK 在 toolResult 消息上带 durationMs）
    expect(byCall.get('call_1')?.durationMs).toBe(420);
    expect(byCall.get('call_2')?.durationMs).toBe(130);
  });

  // ── G4 ───────────────────────────────────────────────────────────────
  it('G4 · 步骤标题不得出现原始 JSON（人话层契约）', () => {
    const { meta } = bucketEntries(FIXTURE as any);
    for (const step of meta.execSteps ?? []) {
      const sum = summarizeStep(step);
      expect(sum.title, '标题里带原始 JSON').not.toContain('{"');
      expect(sum.title).not.toContain('"command"');
      expect(sum.title.trim().length).toBeGreaterThan(0);
    }

    // 汇总行同理：不得把 args JSON 摊到摘要上
    const line = buildSummaryLine(meta.execSteps ?? []);
    expect(line.chips.join(' ')).not.toContain('{"');
    expect(line.chips.length).toBeGreaterThan(0);
  });

  // ── G5 ───────────────────────────────────────────────────────────────
  it('G5 · 非最后一条 assistant 气泡也要能渲染出自己的步骤（根因 A）', () => {
    const step: ExecStep = {
      id: 's1', callId: 'c1', messageId: 'msg-1', kind: 'bash',
      command: 'bash', status: 'completed',
      argsPreview: JSON.stringify({ command: 'ls -la' }),
      startedAt: '2026-10-24T11:11:58.106Z', finishedAt: '2026-10-24T11:11:58.528Z',
      durationMs: 420, output: 'total 1440',
    };
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: '我先看看项目结构',
      status: 'completed', createdAt: '2026-10-24T11:11:58.106Z',
      thinkingBlocks: [], toolCalls: [], toolResults: [],
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [], execSteps: [],
    };

    // ⭐ 宿主把步骤全集通过 `execSteps` 通道交给**每一条**气泡
    //   （`meta` 只挂最后一条 —— 会话级徽章要整屏只显示一次）。
    render(<ChatBubble msg={msg} meta={meta} execSteps={[step]} />);
    // 折叠行是**人话细节**（Codex 式）
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();

    // 展开后能看到人话标题（不是 `bash · {"command":…`）
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    expect(screen.getByText(/列出目录/)).toBeTruthy();
    expect(screen.queryByText(/\{"command"/)).toBeNull();
  });

  it('G5 · 两个宿主都必须把步骤接到每一条气泡上（静态）', () => {
    const ROOT = path.resolve(__dirname, '../../../..'); // packages/web
    const ceo = readFileSync(path.join(ROOT, 'src/stage/components/ceo-chat.tsx'), 'utf-8');
    const panel = readFileSync(path.join(ROOT, 'src/components/SessionPanel/index.tsx'), 'utf-8');

    for (const [name, src] of [['ceo-chat.tsx', ceo], ['SessionPanel/index.tsx', panel]] as const) {
      expect(
        src.includes('execSteps='),
        `${name} 没有把 execSteps 传给 <MemoChatBubble /> ⇒ 重载后历史消息的步骤会消失`,
      ).toBe(true);
    }
    // CEO 的 meta 必须仍然是「只给最后一条」（会话级徽章整屏只显示一次）
    expect(ceo).toContain('msgIdx === visibleMessagesList.length - 1 ? ceoSessionMeta : undefined');
  });

  // ── G9 ───────────────────────────────────────────────────────────────
  it('G9 · CEO 实时路径：步骤必须用**原始 args**，不能用 50 字截断的 argsPreview', () => {
    // ⭐ 2026-10-25 用户实测截图的根因：
    //   CEO 实时路径的 `ToolCallEntry.argsPreview` 是**渲染层给「人看」的
    //   50 字截断摘要**（`ceo-chat-service.summarizeArgs`）⇒ 真实命令的
    //   **关键尾巴**被砍掉（`… && git log --oneline` 只剩 `cd /very/long/pa`）
    //   ⇒ 人话层拿不到动作 ⇒ 整屏兜底成「运行命令」（用户原话：
    //   「这种笼统的执行命令、更新计划，对用户来说，毫无意义」）。
    //
    // ⇒ 判据：**渲染出来必须是具体动作**，不能是兜底。
    const args = {
      command: 'cd /very/long/path/to/project && echo "=== COMMITS ===" && git log --oneline -10',
    };
    const truncatedPreview = `${JSON.stringify(args).slice(0, 50)}…`;
    const toolCalls: ToolCallEntry[] = [
      {
        id: 'tc-1',
        name: 'bash',
        args,                                  // ← 原始参数（真身）
        argsPreview: truncatedPreview,         // ← 50 字截断摘要（给人看的）
        startedAt: '2026-10-25T10:51:35Z',
        status: 'completed',
      },
    ];
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: '看提交记录',
      status: 'completed', createdAt: '2026-10-25T10:51:35Z',
      thinkingBlocks: [], toolCalls, toolResults: [],
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [], execSteps: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    // ⭐ 必须是**具体**动作，不是「运行命令」兜底
    expect(screen.getByText(/查看提交记录/)).toBeTruthy();
    expect(screen.queryByText(/运行命令/)).toBeNull();
  });

  it('G9 · update_plan：plan 数组在 50 字截断之外 ⇒ 必须仍能拿到计划内容', () => {
    const args = {
      plan: [
        { step: '扫描项目结构与目录状态', status: 'in_progress' },
        { step: '检查 git 状态与最近提交', status: 'pending' },
      ],
    };
    const truncatedPreview = `${JSON.stringify(args).slice(0, 50)}…`;
    const toolCalls: ToolCallEntry[] = [
      {
        id: 'tc-2', name: 'update_plan', args, argsPreview: truncatedPreview,
        startedAt: '2026-10-25T10:51:33Z', status: 'completed',
      },
    ];
    const msg: ChatMessage = {
      id: 'msg-2', role: 'assistant', text: '开始扫描',
      status: 'completed', createdAt: '2026-10-25T10:51:33Z',
      thinkingBlocks: [], toolCalls, toolResults: [],
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [], execSteps: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    // ⭐ 计划的具体内容（当前进行中的那一步）必须能显示
    expect(screen.getByText(/扫描项目结构与目录状态/)).toBeTruthy();
  });

  // ── G6 ───────────────────────────────────────────────────────────────
  it('G6 · CEO 的 meta 必须按会话隔离（切会话不能拿到别的会话的步骤）', () => {
    const ROOT = path.resolve(__dirname, '../../../..'); // packages/web
    const ceo = readFileSync(path.join(ROOT, 'src/stage/components/ceo-chat.tsx'), 'utf-8');
    const slice = readFileSync(path.join(ROOT, 'src/store/slices/ceoChat.slice.ts'), 'utf-8');

    // ① 渲染层必须走 slice 的**纯函数选择器**
    //    （⚠️ 不能只查「文件里出现过 metaBySession 这个字符串」——
    //      实测过：把组件里的选择表达式换掉，字符串守卫仍然绿 ⇒ 量具不成立。）
    // ⚠️ 必须查**调用形式**（带左括号），不能只查符号出现 ——
    //   实测：只把调用换掉、import 留着，字符串守卫仍然绿 ⇒ 量具不成立。
    expect(
      /selectCeoSessionMeta\s*\(/.test(ceo),
      'ceo-chat.tsx 没有**调用** `selectCeoSessionMeta(...)` ⇒ 选择逻辑漂移，守卫失效',
    ).toBe(true);
    expect(
      slice.includes('export const selectCeoSessionMeta'),
      'ceoChat.slice 少了 `selectCeoSessionMeta` ⇒ 组件拿不到按会话隔离的 meta',
    ).toBe(true);
    // ② ⭐ v1.0.36 / plan 140 —— **按会话隔离的 meta 写入必须还在**
    //    （W2 之后它从「恢复期给每个会话批量写」搬到了「**激活期**写」
    //      ⇒ 守卫跟着搬家，但**不变量不变**：切会话不能拿到别的会话的步骤。）
    //    ⚠️ 必须查**调用形式**（带左括号 + sessionId 键），
    //      不能只查符号出现 —— 这个文件自己的教训。
    expect(
      /setSessionMetaForSession\(\{/.test(slice),
      'ceoChat.slice 没有按会话写 meta（setSessionMetaForSession）⇒ 切会话会拿到别的会话的步骤',
    ).toBe(true);
    // ③ ⭐ W2：恢复期**不再**拉正文 ⇒ 判据改成按**元数据** `messageCount` 过滤
    //    （守卫「它没有偷偷回去拉全文」）。
    expect(
      /row\.messageCount/.test(slice),
      'restoreCeoChatFromDisk 没有按元数据 messageCount 过滤 ⇒ 它还在拉正文',
    ).toBe(true);
  });

  it('G6 · 行为级：切会话拿到的是**那个会话**的 meta（选择器 + reducer）', async () => {
    const { default: reducer, selectCeoSessionMeta, setSessionMetaForSession, setSessionMeta } =
      await import('../../../store/slices/ceoChat.slice');

    const metaA = {
      compactions: [], labels: [], branchSummaries: [], modelChanges: [],
      thinkingLevelChanges: [], execSteps: [{ id: 'a', callId: 'ca', messageId: 'ma', kind: 'bash' as const, command: 'bash', status: 'completed' as const, startedAt: '2026-10-24T00:00:00Z' }],
    };
    const metaB = {
      ...metaA,
      execSteps: [{ id: 'b', callId: 'cb', messageId: 'mb', kind: 'read' as const, command: 'read', status: 'completed' as const, startedAt: '2026-10-24T00:00:00Z' }],
    };

    let state = reducer(undefined, { type: '@@init' });
    state = reducer(state, setSessionMetaForSession({ sessionId: 'A', meta: metaA }));
    state = reducer(state, setSessionMetaForSession({ sessionId: 'B', meta: metaB }));
    // 根槽 = active 会话（A）
    state = reducer(state, setSessionMeta(metaA));

    const pick = (id: string) => selectCeoSessionMeta({ ceoChat: state }, id)?.execSteps?.[0]?.id;

    expect(pick('A')).toBe('a');
    expect(pick('B')).toBe('b');
    // ⭐ 关键：B 会话不能拿到 A 的步骤
    expect(pick('B')).not.toBe('a');
    // 未按会话写过的会话 ⇒ 退回根槽（兜底，老 session 路径）
    expect(pick('C')).toBe('a');
    expect(selectCeoSessionMeta({ ceoChat: state }, null)).toBeUndefined();
  });

  // ── G7 ───────────────────────────────────────────────────────────────
  it('G7 · 跨端一致性：CLI 与桌面端对同一次工具调用说**同一句话**', async () => {
    // ⭐ 人话层的**实现**住在 `packages/clawdao/src/shared/exec-summary.ts`
    //   （唯一真相源）⇒ 两端共用一份 ⇒ 措辞必然一致。
    //   这里守的是**适配层**：web 的 summarizeStep（ExecStep 形状）
    //   与 CLI 的 describeToolEvent（tool_event 载荷形状）
    //   喂同一批夹具 ⇒ 必须给出同样的 title / target。
    const { describeToolEvent } = await import('@clawdao/clawdao/cli/exec-summary');

    const fixtures: Array<{ name: string; args: unknown; kind?: ExecStep['kind'] }> = [
      { name: 'bash', args: { command: 'cd /p && ls -la && cat package.json' } },
      { name: 'bash', args: { command: 'npm test' } },
      { name: 'read', args: { path: '/p/src/html-render.ts' } },
      { name: 'write', args: { path: '/p/configs/schema.md', content: 'a\nb' } },
      { name: 'edit', args: { path: '/p/a.ts', edits: [{}] } },
      { name: 'update_plan', args: { plan: [{ step: 'a', status: 'completed' }, { step: 'b', status: 'in_progress' }] } },
      { name: 'ask_user_question', args: { question: '先做哪条？' } },
    ];

    for (const f of fixtures) {
      const cli = describeToolEvent({ toolName: f.name, args: f.args });
      const web = summarizeStep({
        id: 'x', callId: 'c', messageId: 'm',
        kind: f.kind ?? deriveExecStepKind(f.name),
        command: f.name,
        argsPreview: JSON.stringify(f.args),
        status: 'completed',
        startedAt: '2026-10-24T00:00:00Z',
      });
      expect(web.title, `CLI 与桌面端对「${f.name}」的说法不一致`).toBe(cli?.title);
      expect(web.target).toBe(cli?.target);
    }
  });

  // ── 人话层：命令推断 ────────────────────────────────────────────────
  it('人话层 · bash 命令推断出可读动作', () => {
    expect(inferBashAction('cd /p && ls -la && echo "=== package.json ===" && cat package.json').title)
      .toBe('查看文件');
    expect(inferBashAction('npm test').title).toBe('运行测试');
    expect(inferBashAction('git status').title).toBe('查看 Git 状态');
    expect(inferBashAction('mkdir -p /p/out').title).toBe('创建目录');
    // 认不出来 ⇒ 退化成「运行命令」，**不猜**
    expect(inferBashAction('frobnicate --wat').title).toBe('运行命令');
  });
});
