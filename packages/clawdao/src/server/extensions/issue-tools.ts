/**
 * extensions/issue-tools.ts —— 公开 issue 会话的专用工具（plan 099 / Phase 3）
 *
 * 只在 `issueMode` 会话里激活（`tool-gating.ts` 的 ISSUE_TOOLS）：
 *   - `issue_progress`     上报进度（内部事件，不刷公开评论）
 *   - `issue_comment`      发公开/内部评论
 *   - `issue_ask`          一次性向作者提问（置 need_info，结束本轮）
 *   - `issue_request_close` 申请结案（写 closure_request，置 verifying）
 *
 * ⚠️ 这些工具**不碰用户 JWT**：context 里的 client 用设备令牌（cld_...）。
 * ⚠️ context 按 sessionKey 存放；prompt 开始前 set、finally 清 ⇒ 并发不串台。
 *
 * @module server/extensions/issue-tools
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export interface IssueToolClient {
  progress(
    publicNo: string,
    leaseToken: string,
    progress: { percent: number; phase: string; eta?: string; summary: string },
  ): Promise<void>;
  comment(
    publicNo: string,
    leaseToken: string,
    bodyMd: string,
    visibility?: 'public' | 'internal',
  ): Promise<void>;
  ask(
    publicNo: string,
    leaseToken: string,
    questions: Array<Record<string, unknown>>,
  ): Promise<void>;
  requestClose(
    publicNo: string,
    leaseToken: string,
    evidence: Record<string, unknown>,
  ): Promise<void>;
  triage(
    publicNo: string,
    leaseToken: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

export interface IssueToolContext {
  client: IssueToolClient;
  publicNo: string;
  leaseToken: string;
}

const contexts = new Map<string, IssueToolContext>();

export function setIssueToolContext(sessionKey: string, context: IssueToolContext): void {
  contexts.set(sessionKey, context);
}

export function clearIssueToolContext(sessionKey: string): void {
  contexts.delete(sessionKey);
}

export function getIssueToolContext(sessionKey: string): IssueToolContext | undefined {
  return contexts.get(sessionKey);
}

function textResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [ { type: 'text' as const, text } ],
    details: { ok: !details.error, ...details },
  };
}

function failure(message: string) {
  return textResult(JSON.stringify({ ok: false, error: message }), { error: true, message });
}

function requireContext(sessionKey: string): IssueToolContext | null {
  return contexts.get(sessionKey) || null;
}

export function createIssueToolsExtension(ownSessionKey: string) {
  return function issueToolsExtension(pi: ExtensionAPI) {
    pi.registerTool({
      name: 'issue_progress',
      label: 'Issue Progress',
      description:
        'Report progress on the current public issue. Internal event only — do NOT spam the public thread.\n' +
        'Call at meaningful milestones (reproduced, root cause found, fix applied, tests running).',
      promptSnippet: 'issue_progress · 上报当前 issue 进度（内部）',
      parameters: Type.Object({
        percent: Type.Number({ minimum: 0, maximum: 100, description: '0-100 进度' }),
        phase: Type.String({ maxLength: 64, description: '阶段：repro/root-cause/fix/test' }),
        summary: Type.String({ maxLength: 500, description: '一句话说明' }),
        eta: Type.Optional(Type.String({ maxLength: 40, description: '预计完成时间（可选）' })),
      }),
      async execute(_toolCallId, params) {
        const context = requireContext(ownSessionKey);
        if (!context) return failure('当前会话不是 issue 修复会话');
        try {
          await context.client.progress(context.publicNo, context.leaseToken, {
            percent: Math.max(0, Math.min(100, Number(params.percent) || 0)),
            phase: String(params.phase || 'progress').slice(0, 64),
            summary: String(params.summary || '').slice(0, 500),
            ...(params.eta ? { eta: String(params.eta).slice(0, 40) } : {}),
          });
          return textResult(`进度已记录：${params.percent}%`);
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    });

    pi.registerTool({
      name: 'issue_comment',
      label: 'Issue Comment',
      description:
        'Post a comment on the current public issue. Default visibility=public; use internal only for maintainer notes.\n' +
        'Never paste raw crash payloads, install IDs, tokens, chat contents, or file contents.',
      promptSnippet: 'issue_comment · 在 issue 下发评论（公开/内部）',
      parameters: Type.Object({
        bodyMd: Type.String({ maxLength: 6000, description: 'Markdown 正文' }),
        visibility: Type.Optional(
          Type.Union([ Type.Literal('public'), Type.Literal('internal') ], {
            description: '默认 public',
          }),
        ),
      }),
      async execute(_toolCallId, params) {
        const context = requireContext(ownSessionKey);
        if (!context) return failure('当前会话不是 issue 修复会话');
        try {
          await context.client.comment(
            context.publicNo,
            context.leaseToken,
            String(params.bodyMd || '').slice(0, 6000),
            params.visibility === 'internal' ? 'internal' : 'public',
          );
          return textResult('评论已发布');
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    });

    pi.registerTool({
      name: 'issue_ask',
      label: 'Ask Issue Reporter',
      description:
        'Ask the reporter for missing information, ONE round only, then END this turn.\n' +
        'The issue moves to need_info and the lease is released; do not keep working or guess.',
      promptSnippet: 'issue_ask · 向 issue 作者一次性提问（结束本轮）',
      parameters: Type.Object({
        questions: Type.Array(
          Type.Object({
            key: Type.String({ maxLength: 32, description: '稳定 key（英文）' }),
            label: Type.String({ maxLength: 200, description: '给作者看的问题' }),
            type: Type.Optional(
              Type.Union([ Type.Literal('text'), Type.Literal('textarea'), Type.Literal('select') ]),
            ),
          }),
          { minItems: 1, maxItems: 10 },
        ),
      }),
      async execute(_toolCallId, params) {
        const context = requireContext(ownSessionKey);
        if (!context) return failure('当前会话不是 issue 修复会话');
        try {
          await context.client.ask(
            context.publicNo,
            context.leaseToken,
            (params.questions || []).slice(0, 10) as Array<Record<string, unknown>>,
          );
          return textResult('问题已提交给作者。本轮必须结束，等待作者补充后再领任务。');
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    });

    pi.registerTool({
      name: 'issue_triage',
      label: 'Triage Issue',
      description:
        'Set the issue priority/labels/type, mark a duplicate, or ask the reporter for missing info ONCE. ' +
        'Questions move the issue to need_info; otherwise it becomes ready for a fixer.',
      promptSnippet: 'issue_triage · 设置优先级/标签/重复或一次性提问',
      parameters: Type.Object({
        priority: Type.Optional(Type.Number({ minimum: 0, maximum: 3 })),
        labels: Type.Optional(Type.Array(Type.String({ maxLength: 32 }), { maxItems: 10 })),
        type: Type.Optional(Type.String({ maxLength: 16 })),
        duplicateOf: Type.Optional(Type.String({ maxLength: 32, description: '公开编号，如 CL-12' })),
        questions: Type.Optional(Type.Array(
          Type.Object({
            key: Type.String({ maxLength: 32 }),
            label: Type.String({ maxLength: 200 }),
            type: Type.Optional(Type.Union([ Type.Literal('text'), Type.Literal('textarea'), Type.Literal('select') ])),
          }),
          { maxItems: 10 },
        )),
      }),
      async execute(_toolCallId, params) {
        const context = requireContext(ownSessionKey);
        if (!context) return failure('当前会话不是 issue 分诊会话');
        try {
          const result = await context.client.triage(context.publicNo, context.leaseToken, {
            ...(params.priority !== undefined ? { priority: params.priority } : {}),
            ...(params.labels ? { labels: params.labels } : {}),
            ...(params.type ? { type: params.type } : {}),
            ...(params.duplicateOf ? { duplicateOf: params.duplicateOf } : {}),
            ...(params.questions ? { questions: params.questions } : {}),
          });
          return textResult(`分诊完成：${JSON.stringify(result)}`);
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    });

    pi.registerTool({
      name: 'issue_request_close',
      label: 'Request Issue Closure',
      description:
        'Request closure. P0/P1 still needs a human maintainer; this is only a request.\n' +
        'Include the root cause, tests run, and risk. Do not claim fixed without evidence.',
      promptSnippet: 'issue_request_close · 申请结案（P0/P1 仍需人工确认）',
      parameters: Type.Object({
        summary: Type.String({ maxLength: 4000, description: '根因/改动/测试/风险摘要' }),
        resolvedVersion: Type.Optional(Type.String({ maxLength: 32, description: '修复版本' })),
      }),
      async execute(_toolCallId, params) {
        const context = requireContext(ownSessionKey);
        if (!context) return failure('当前会话不是 issue 修复会话');
        try {
          await context.client.requestClose(context.publicNo, context.leaseToken, {
            summary: String(params.summary || '').slice(0, 4000),
            ...(params.resolvedVersion ? { resolvedVersion: String(params.resolvedVersion) } : {}),
            source: 'issue-tools',
          });
          return textResult('结案申请已提交，等待维护者确认。');
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    });
  };
}

export default createIssueToolsExtension;
