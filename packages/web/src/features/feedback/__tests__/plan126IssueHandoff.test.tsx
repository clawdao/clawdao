/**
 * features/feedback/__tests__/plan126IssueHandoff.test.tsx —— plan 126 的守卫与行为测试
 *
 * 覆盖 plan 126 §3 的守卫：
 * - **S1** 契约唯一：客户端**不得**出现 `toFixerView` 字段表的第二份拷贝
 *   （⇒ sidecar 的 `AgentIssue` 键集合 == 服务端 W0.1 冻结表 ∪ 服务端额外字段）；
 * - **S2** 令牌不出渲染进程：`packages/web/**` 源码里**不得**出现 `leaseToken`；
 * - **S3** 不推断判据：客户端**不得**自己判断「能不能领 / 有没有到点」；
 * - **S4** 代发标注：本机代发的评论在 UI 上带「由本机 ClawDao 代发」；
 * - **S6** 交接稿字段：交接稿含 `env`/`answers`/`crash`；**服务端没给 `crash` 时不含**。
 *
 * ⚠️ **源码级守卫必须先剥注释再匹配**（仓库铁律：不剥注释的守卫恒绿）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import { listSourceFiles } from '@/test-utils/sourceFiles';
import { stripSourceComments } from '@/test-utils/stripSourceComments';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));

import { bindIssue, clearBoundIssue, getBoundIssue } from '../sessionBinding';
import { buildIssueDraftText } from '../openInBoss';
import { SelectionPanel } from '../components/SelectionPanel';
import { FeedbackSidePanel } from '../components/FeedbackSidePanel';
import type { FeedbackIssue } from '../types';

const FEATURE_DIR = join(__dirname, '..');
const WEB_SRC = join(__dirname, '..', '..', '..');
const SIDECAR_SRC = join(WEB_SRC, '..', '..', 'clawdao', 'src', 'server');

function makeIssue(overrides: Partial<FeedbackIssue> = {}): FeedbackIssue {
  return {
    publicNo: 'CL-1',
    type: 'crash',
    status: 'in_progress',
    priority: 0,
    title: '应用启动即崩溃',
    ...overrides,
  };
}

beforeEach(() => {
  invoke.mockReset();
});

/* ------------------------------------------------------------------ S1 */

describe('⭐ S1 —— 契约唯一：客户端不得出现字段表的第二份拷贝', () => {
  /**
   * 服务端 W0.1 冻结表（ddn-hub `v1.8.14/023` §2 W0.1）。
   *
   * ⚠️ 这是**测试的判据**（oracle），不是客户端的第二份实现。
   */
  const W0_1_KEYS = [
    'publicNo', 'type', 'status', 'priority', 'title', 'bodyMd', 'visibility',
    'authorType', 'authorAlias', 'env', 'labels', 'answers', 'requiredInfo',
    'votes', 'comments', 'subscriberCount', 'resolution', 'resolvedVersion',
    'firstResponseAt', 'resolvedAt', 'closedAt', 'createdAt', 'updatedAt', 'crash',
  ];
  /** 服务端在 W0.1 之外**额外**保留、且 agent 路径确实下发的字段。 */
  const SERVER_EXTRA_KEYS = ['claimable', 'claimBlockedReason', 'autoManage'];

  it('⭐⭐ sidecar 的 AgentIssue 键集合 == W0.1 ∪ 服务端额外字段', () => {
    const source = readFileSync(join(SIDECAR_SRC, 'issue-agent', 'client.ts'), 'utf-8');
    const file = ts.createSourceFile('client.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let keys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === 'AgentIssue') {
        keys = node.members
          .filter(ts.isPropertySignature)
          .map(member => (member.name as ts.Identifier).text);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);

    expect(keys.length).toBeGreaterThan(0);
    // W0.1 的每一个键都必须在（不多不少）。
    for (const key of W0_1_KEYS) {
      expect(keys).toContain(key);
    }
    const extra = keys.filter(key => !W0_1_KEYS.includes(key));
    expect(extra.sort()).toEqual([...SERVER_EXTRA_KEYS].sort());
  });

  it('⭐⭐ web 的 FeedbackIssue 也声明了 W0.1 的全部键（前端不丢字段）', () => {
    const source = readFileSync(join(FEATURE_DIR, 'types.ts'), 'utf-8');
    const file = ts.createSourceFile('types.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let keys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === 'FeedbackIssue') {
        keys = node.members
          .filter(ts.isPropertySignature)
          .map(member => (member.name as ts.Identifier).text);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);

    for (const key of W0_1_KEYS) {
      expect(keys).toContain(key);
    }
  });

  it('⭐ 客户端**不得**出现 toFixerView / 字段白名单的第二份实现', () => {
    const dirs = [
      join(SIDECAR_SRC, 'issue-agent'),
      join(SIDECAR_SRC, 'managed-issues'),
      join(FEATURE_DIR),
    ];
    const offenders: string[] = [];
    for (const dir of dirs) {
      for (const path of listSourceFiles(dir, { includeTests: false })) {
        // ⚠️ 剥注释再匹配（不剥注释的守卫恒绿 —— 本仓踩过三次）。
        const source = stripSourceComments(readFileSync(path, 'utf-8'));
        if (/toFixerView|FIXER_VIEW_KEYS|FIXER_VIEW_FIELDS/.test(source)) offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ------------------------------------------------------------------ S2 */

describe('⭐ S2 —— 令牌不出渲染进程', () => {
  it('⭐⭐ packages/web/** 源码里**不得**出现 leaseToken 明文（剥注释后匹配）', () => {
    const files = listSourceFiles(WEB_SRC, { includeTests: false });
    expect(files.length).toBeGreaterThan(10);

    const offenders: string[] = [];
    for (const path of files) {
      const source = stripSourceComments(readFileSync(path, 'utf-8'));
      // ⚠️ `leaseTokenMasked` 是**掩码**（界面合法展示）⇒ 先把它摘掉再找明文。
      const withoutMask = source.replace(/leaseTokenMasked/g, '');
      if (/leaseToken/.test(withoutMask)) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐⭐ web 侧只带**编号**，不带任何令牌字段（issueMode 接线）', () => {
    const files = listSourceFiles(WEB_SRC, { includeTests: false });
    const offenders: string[] = [];
    for (const path of files) {
      const source = stripSourceComments(readFileSync(path, 'utf-8'));
      if (/issueToolContext/.test(source)) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});

/* ------------------------------------------------------------------ S3 */

describe('⭐ S3 —— 客户端不推断判据', () => {
  it('⭐⭐ web 侧**不得**出现「能不能领 / 是否到点 / 租约是否有效」的判据表达式', () => {
    const files = listSourceFiles(FEATURE_DIR, { includeTests: false });
    const offenders: string[] = [];
    for (const path of files) {
      const source = stripSourceComments(readFileSync(path, 'utf-8'));
      // ⛔ 三条都是**服务端判据**（W0.4 #2）：客户端不许自己算。
      //   - `status === 'ready'`  = 「能不能领」（旧实现的白名单判据）；
      //   - `notBefore <= now`    = 「是否到点」；
      //   - `leaseExpiresAt <`    = 「租约是否还有效」。
      if (
        /status\s*===\s*['"]ready['"]/.test(source)
        || /notBefore\s*(===|!==|<|>|<=|>=)/.test(source)
        || /leaseExpiresAt\s*(===|!==|<|>|<=|>=)/.test(source)
        || /CLAIMABLE_TYPES\s*\.\s*includes/.test(source)
      ) {
        offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ------------------------------------------------------------------ S6 */

describe('⭐ S6 —— 交接稿带诊断字段；服务端没给私有栈时**不带**', () => {
  it('⭐⭐ 交接稿含 env / answers / labels / crash（**只搬运服务端原文**）', () => {
    const text = buildIssueDraftText({
      publicNo: 'CL-7',
      title: '启动崩溃',
      type: 'crash',
      priority: 0,
      bodyMd: '一启动就退出。',
      labels: [ 'crash', 'windows' ],
      env: { appVersion: '1.0.35', platform: 'darwin' },
      answers: { repro: '双击即崩' },
      crash: { signal: 'SIGSEGV', stackTop: 'at main (app.ts:42)' },
    });

    expect(text).toContain('#CL-7');
    expect(text).toContain('appVersion');
    expect(text).toContain('1.0.35');
    expect(text).toContain('双击即崩');
    expect(text).toContain('crash');
    expect(text).toContain('windows');
    expect(text).toContain('SIGSEGV');
    expect(text).toContain('at main (app.ts:42)');
  });

  it('⭐⭐⭐ 服务端没给 crash（无租约）⇒ 交接稿**不含**私有栈', () => {
    const text = buildIssueDraftText({
      publicNo: 'CL-8',
      title: '启动崩溃',
      env: { appVersion: '1.0.35' },
      crash: null,
    });

    expect(text).toContain('appVersion');
    expect(text).not.toContain('崩溃摘要');
    expect(text).not.toContain('stackTop');
    expect(text).not.toContain('SIGSEGV');
  });

  it('⭐⭐ bindIssue 搬运服务端给的 context（私有栈**只**在服务端给了才带）', () => {
    clearBoundIssue();
    bindIssue(makeIssue(), {
      crash: { signal: 'SIGSEGV' },
      comments: [],
      similar: [],
    });
    expect(getBoundIssue()?.crash).toEqual({ signal: 'SIGSEGV' });

    clearBoundIssue();
    // ⭐ 服务端说 `crash: null`（无有效租约）⇒ **不带**。
    bindIssue(makeIssue(), { crash: null });
    expect(getBoundIssue()?.crash).toBeUndefined();

    clearBoundIssue();
    // ⭐ 压根没有 context ⇒ **不带**（宁可不带，也不猜）。
    bindIssue(makeIssue());
    expect(getBoundIssue()?.crash).toBeUndefined();
  });

  it('⭐ bindIssue 也搬运 A 档诊断字段（env / answers / labels）', () => {
    clearBoundIssue();
    bindIssue(makeIssue({
      env: { appVersion: '1.0.35' },
      answers: { repro: '双击即崩' },
      labels: [ 'crash' ],
    }));
    const bound = getBoundIssue();
    expect(bound?.env).toEqual({ appVersion: '1.0.35' });
    expect(bound?.answers).toEqual({ repro: '双击即崩' });
    expect(bound?.labels).toEqual([ 'crash' ]);
  });
});

/* ------------------------------------------------------------------ S4 */

describe('⭐ S4 —— 代发标注：本机 ClawDao 代发的评论必须标出来', () => {
  it('⭐⭐ 服务端标 actorType=agent 的评论 ⇒ UI 带「由本机 ClawDao 代发」', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'issue_agent_detail') {
        return {
          issue: makeIssue(),
          context: {
            comments: [
              { id: 1, content: '已定位到空指针', author: '修复者', actorType: 'agent', createdAt: '2026-11-17T00:00:00Z' },
              { id: 2, content: '我这边也遇到了', author: '某用户', actorType: 'human', createdAt: '2026-11-17T00:01:00Z' },
            ],
            similar: [],
          },
        };
      }
      return {};
    });

    render(<SelectionPanel selection={{ kind: 'issue', issue: makeIssue() }} />);

    expect(await screen.findByText('由本机 ClawDao 代发')).toBeTruthy();
    // ⭐ 人的评论**不**带这个标注（不能把人的话也标成机器代发）。
    expect(screen.getAllByText('由本机 ClawDao 代发')).toHaveLength(1);
  });

  it('⭐ 左栏「回报动作」明确说明这些内容是本机代发的', () => {
    render(
      <FeedbackSidePanel
        status={{
          paired: true,
          deviceName: 'mbp',
          leases: [{
            publicNo: 'CL-1',
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            claimedAt: new Date().toISOString(),
            remainingMs: 60_000,
            leaseTokenMasked: '****7f3a',
          }],
        }}
        connection={{ state: 'connected', error: null } as never}
        connectionError={null}
        onRetryConnection={() => {}}
        onReconnect={() => {}}
        onLogin={() => {}}
        onRefreshStatus={() => {}}
        bound={makeIssue()}
        onClearBound={() => {}}
        onOpenSession={() => {}}
        leaseRemainingMs={60_000}
        leaseExpired={false}
      />,
    );

    expect(screen.getByTestId('report-actions-agent-badge').textContent).toContain('本机 ClawDao 代发');
  });
});
