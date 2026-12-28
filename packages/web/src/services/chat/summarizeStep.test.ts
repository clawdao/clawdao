/**
 * services/chat/summarizeStep.test.ts — v1.0.33 / plan 077
 *
 * 「人话层」纯函数的单测。
 *
 * ⭐ 这一层是**渲染契约的地基**：步骤标题 / 摘要行都从这里出。
 *   它一旦漂移（又开始吐原始 JSON），UI 就退回到 plan 077 修之前的样子
 *   ⇒ 所以口径必须在这里钉死，而不是等到组件测试才发现。
 */
import { describe, it, expect } from 'vitest';
import {
  basename,
  buildSummaryLine,
  countLines,
  firstMeaningfulLine,
  formatBytes,
  humanizeToolName,
  inferBashAction,
  parseToolArgs,
  summarizeGroup,
  summarizePlan,
  summarizeStep,
} from './summarizeStep';
import type { ExecStep } from './types';

const step = (over: Partial<ExecStep> = {}): ExecStep => ({
  id: over.id ?? 's1',
  callId: over.callId ?? 'c1',
  messageId: over.messageId ?? 'm1',
  kind: over.kind ?? 'bash',
  command: over.command ?? 'bash',
  status: over.status ?? 'completed',
  startedAt: over.startedAt ?? '2026-10-24T11:11:58.106Z',
  finishedAt: over.finishedAt,
  durationMs: over.durationMs,
  argsPreview: over.argsPreview,
  output: over.output,
});

describe('summarizeStep — 人话层', () => {
  describe('parseToolArgs', () => {
    it('解析完整 JSON', () => {
      expect(parseToolArgs('{"command":"ls -la"}')).toEqual({ command: 'ls -la' });
    });

    it('截断的 JSON 也能抠出已知键', () => {
      const args = parseToolArgs('{"command":"cd /Users/devuser/Documents/projects/Agents/clawdao-ima');
      expect(args?.command).toBe('cd /Users/devuser/Documents/projects/Agents/clawdao-ima');
    });

    it('不是 JSON ⇒ undefined（不猜）', () => {
      expect(parseToolArgs('ls -la')).toBeUndefined();
      expect(parseToolArgs(undefined)).toBeUndefined();
      expect(parseToolArgs('')).toBeUndefined();
    });
  });

  describe('inferBashAction', () => {
    it('识别常见命令', () => {
      expect(inferBashAction('npm test').title).toBe('运行测试');
      expect(inferBashAction('yarn build').title).toBe('构建项目');
      expect(inferBashAction('npm install').title).toBe('安装依赖');
      expect(inferBashAction('git status').title).toBe('查看 Git 状态');
      expect(inferBashAction('git log --oneline').title).toBe('查看提交记录');
      expect(inferBashAction('ls -la').title).toBe('列出目录');
      expect(inferBashAction('cat package.json').title).toBe('查看文件');
      expect(inferBashAction('rg "foo" src').title).toBe('搜索内容');
      expect(inferBashAction('node scripts/build.ts').title).toBe('运行脚本');
    });

    it('链式命令取最后一段有意义的动作，cd 段当上下文', () => {
      const r = inferBashAction('cd /p/project && ls -la && echo "=== package.json ===" && cat package.json');
      expect(r.title).toBe('查看文件');
      expect(r.target).toBe('package.json');
    });

    it('认不出来 ⇒ 「运行命令」，绝不瞎猜', () => {
      const r = inferBashAction('frobnicate --wat');
      expect(r.title).toBe('运行命令');
      expect(r.target).toContain('frobnicate');
    });
  });

  describe('summarizeStep', () => {
    it('read ⇒ 「查看文件」+ 文件名 + 行数', () => {
      const s = summarizeStep(step({
        kind: 'read',
        argsPreview: JSON.stringify({ path: '/p/src/html-render.ts' }),
        output: 'line1\nline2\nline3',
      }));
      expect(s.title).toBe('查看文件');
      expect(s.target).toBe('html-render.ts');
      expect(s.note).toBe('3 行');
    });

    it('write ⇒ 「写入文件」+ 行数 + 体积', () => {
      const s = summarizeStep(step({
        kind: 'write',
        argsPreview: JSON.stringify({ path: '/p/configs/schema.md', content: 'a\nb\nc' }),
      }));
      expect(s.title).toBe('写入文件');
      expect(s.target).toBe('schema.md');
      expect(s.note).toContain('3 行');
    });

    it('edit ⇒ 「编辑文件」+ 改动处数（从回执解析）', () => {
      const s = summarizeStep(step({
        kind: 'edit',
        argsPreview: JSON.stringify({ path: '/p/a.ts', edits: [{}] }),
        output: 'Successfully replaced 3 block(s) in /p/a.ts.',
      }));
      expect(s.title).toBe('编辑文件');
      expect(s.note).toBe('改动 3 处');
    });

    it('update_plan ⇒ 「更新计划」+ 当前进行中的那一条', () => {
      const plan = [
        { step: '扫描项目结构', status: 'completed' },
        { step: '定义 HTML schema', status: 'in_progress' },
        { step: '实现映射器', status: 'pending' },
      ];
      const s = summarizeStep(step({
        kind: 'plan',
        argsPreview: JSON.stringify({ plan }),
      }));
      expect(s.title).toBe('更新计划');
      expect(s.target).toBe('定义 HTML schema');
      expect(s.note).toContain('已完成 1');
    });

    it('bash 失败 ⇒ 标题仍是人话，note 是错误首行', () => {
      const s = summarizeStep(step({
        kind: 'bash',
        status: 'failed',
        argsPreview: JSON.stringify({ command: 'npm test' }),
        output: 'FAIL src/a.test.ts\n  expected 16 blocks, got 15',
      }));
      expect(s.title).toBe('运行测试');
      expect(s.note).toContain('FAIL src/a.test.ts');
    });

    it('其它工具 ⇒ 工具名人性化 + 关键参数', () => {
      const s = summarizeStep(step({
        kind: 'other',
        command: 'ask_user_question',
        argsPreview: JSON.stringify({ question: '下一步先做哪条？' }),
      }));
      expect(s.title).toBe('向你提问');
      expect(s.target).toBe('下一步先做哪条？');
    });

    it('⭐ 标题永远不含原始 JSON（plan 077 契约）', () => {
      const samples = [
        step({ kind: 'bash', argsPreview: JSON.stringify({ command: 'ls -la' }) }),
        step({ kind: 'read', argsPreview: JSON.stringify({ path: '/x/y.ts' }) }),
        step({ kind: 'plan', argsPreview: JSON.stringify({ plan: [{ step: 'a', status: 'pending' }] }) }),
        step({ kind: 'other', command: 'weird_tool', argsPreview: JSON.stringify({ foo: 'bar' }) }),
      ];
      for (const s of samples) {
        const sum = summarizeStep(s);
        expect(sum.title).not.toContain('{"');
        expect(sum.title).not.toContain('"command"');
        expect(sum.title.trim().length).toBeGreaterThan(0);
      }
    });
  });

  describe('summarizeGroup', () => {
    it('连续的 read 合并成「查看 N 个文件」+ 文件名列表', () => {
      const g = summarizeGroup([
        step({ kind: 'read', argsPreview: JSON.stringify({ path: '/p/a.md' }) }),
        step({ kind: 'read', argsPreview: JSON.stringify({ path: '/p/b.md' }) }),
      ]);
      expect(g.title).toBe('查看 2 个文件');
      expect(g.items).toEqual(['a.md', 'b.md']);
    });
  });

  describe('buildSummaryLine', () => {
    it('统计归类 + 状态徽章 + 总耗时', () => {
      const line = buildSummaryLine([
        step({ kind: 'read', durationMs: 100 }),
        step({ kind: 'read', durationMs: 200 }),
        step({ kind: 'write', durationMs: 300 }),
        step({ kind: 'bash', durationMs: 400 }),
      ]);
      expect(line.count).toBe(4);
      expect(line.badge).toBe('全部成功');
      expect(line.totalMs).toBe(1000);
      // ⭐ 量词按「动作对象」选（Codex 口径）：「查看 2 个文件」而不是「read 2 次」
      expect(line.chips.map((c) => c.label)).toEqual([
        '查看 2 个文件', '写入 1 个文件', '执行 1 条命令',
      ]);
    });

    it('有失败 ⇒ 徽章「有失败」；有 running ⇒ 「进行中」', () => {
      expect(buildSummaryLine([step({ status: 'failed' })]).badge).toBe('有失败');
      expect(buildSummaryLine([step({ status: 'running' })]).badge).toBe('进行中');
    });

    it('⭐ chip 顺序固定（每次摘要行长一样）', () => {
      const line = buildSummaryLine([
        step({ kind: 'bash' }),
        step({ kind: 'plan' }),
        step({ kind: 'read' }),
      ]);
      expect(line.chips.map((c) => c.label)).toEqual([
        '查看 1 个文件', '执行 1 条命令', '更新 1 次计划',
      ]);
    });
  });

  describe('小工具', () => {
    it('basename / formatBytes / countLines / firstMeaningfulLine', () => {
      expect(basename('/a/b/c.md')).toBe('c.md');
      expect(basename('/a/b/')).toBe('b');
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(2048)).toBe('2.0 KB');
      expect(countLines('a\nb')).toBe('2 行');
      expect(firstMeaningfulLine('\n\n  oops  \nmore')).toBe('oops');
    });

    it('humanizeToolName', () => {
      expect(humanizeToolName('ask_user_question')).toBe('向你提问');
      expect(humanizeToolName('update_plan')).toBe('更新计划');
      expect(humanizeToolName('my_custom_tool')).toBe('my custom tool');
    });

    it('summarizePlan 空计划 ⇒ 空对象', () => {
      expect(summarizePlan(undefined)).toEqual({});
      expect(summarizePlan({ plan: [] })).toEqual({});
    });
  });
});
