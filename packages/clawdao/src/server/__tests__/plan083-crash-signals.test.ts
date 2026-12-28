/**
 * `plan083-crash-signals.test.ts` —— v1.0.34 / plan 083 · sidecar 侧崩溃信号守卫。
 *
 * ⭐ **行为级**（不 mock 替身）：真的走 approval-gate → 真的写审计 JSONL
 *   ⇒ 守卫量的就是**生产路径**（AGENTS.md Δ317 的教训）。
 *
 * 覆盖：
 *   · A4   ⇒ 注入 3 次审批超时 ⇒ 出现 `signal='E6'` 且 `approval.streak === 3`
 *   · G-E6a ⇒ 熔断**之前**（第 1、2 次）不落盘
 *   · G-E6b ⇒ 用户**明确拒绝**（不是超时）⇒ 不落 E6
 *   · G-E7  ⇒ E7 走同一个写入口，字段形状一致
 *   · G-S1  ⇒ **唯一写入口**（静态，剥注释）：调用点不再直接 `auditAppend`
 *   · G-S2  ⇒ **不新建存储**（静态，剥注释）：不出现第二个写文件出口
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ExtensionAPI, ToolCallEvent } from '@earendil-works/pi-coding-agent';

import {
  clearApprovalContext,
  setApprovalContext,
  __resetApprovalState,
} from '../approval-state';
import approvalGateExtension from '../extensions/approval-gate';
import {
  getApprovalTimeoutStreak,
  resetApprovalTimeoutStreak,
} from '../extensions/approval-gate';
import { busSubscribe } from '../ws-bus';
import { appendCrashSignal } from '../crash-signals';
import { _resetAuditPruneClockForTests } from '../audit-store';
import { stripComments } from './helpers/strip-comments';

const SESSION = 'clawdao:employee:plan083';

let tmpHome = '';
let prevConfigHome: string | undefined;
let prevTimeout: string | undefined;

/** 读回临时目录里所有审计 JSONL 的内容（逐行解析）。 */
function readAuditRecords(): Array<Record<string, unknown>> {
  const dir = join(tmpHome, 'audit');
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<Record<string, unknown>> = [];
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    const raw = readFileSync(join(dir, f), 'utf8');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try {
        out.push(JSON.parse(t) as Record<string, unknown>);
      } catch {
        // 半行（写了一半）忽略
      }
    }
  }
  return out;
}

/** 只挑崩溃信号记录。 */
function crashRecords(): Array<Record<string, unknown>> {
  return readAuditRecords().filter(
    (r) => r.kind === 'server_error' && typeof r.target === 'string' && r.target.startsWith('E'),
  );
}

function captureHandler(): (event: ToolCallEvent) => Promise<unknown> {
  let handler: ((event: ToolCallEvent) => Promise<unknown>) | null = null;
  const fakePi = {
    on: (_name: string, h: (event: ToolCallEvent) => Promise<unknown>) => {
      handler = h;
    },
  } as unknown as ExtensionAPI;
  approvalGateExtension(fakePi);
  if (!handler) throw new Error('extension did not register a tool_call handler');
  return handler;
}

function bashEvent(command: string): ToolCallEvent {
  return {
    type: 'tool_call',
    toolCallId: 'tc-plan083',
    toolName: 'bash',
    input: { command },
  } as ToolCallEvent;
}

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-plan083-'));
  prevConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  prevTimeout = process.env.CLAWDAO_APPROVAL_TIMEOUT_MS;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
  // ⭐ 把审批超时压到 40ms（否则一次测试要等 60s ×3）。
  process.env.CLAWDAO_APPROVAL_TIMEOUT_MS = '40';
  _resetAuditPruneClockForTests();
  __resetApprovalState();
  resetApprovalTimeoutStreak(SESSION);
});

afterEach(() => {
  __resetApprovalState();
  resetApprovalTimeoutStreak(SESSION);
  if (prevConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = prevConfigHome;
  if (prevTimeout === undefined) delete process.env.CLAWDAO_APPROVAL_TIMEOUT_MS;
  else process.env.CLAWDAO_APPROVAL_TIMEOUT_MS = prevTimeout;
  try {
    rmSync(tmpHome, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe('plan 083 · E6 连续审批超时落盘（行为级）', () => {
  test('A4 连续 3 次超时 ⇒ 恰好 1 条 E6，且 streak === 3', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const unsub = busSubscribe(SESSION, () => {});
    try {
      const handler = captureHandler();
      // 前两次：只涨计数，**不落盘**
      await handler(bashEvent('npm test'));
      expect(getApprovalTimeoutStreak(SESSION)).toBe(1);
      expect(crashRecords()).toHaveLength(0);

      await handler(bashEvent('npm test'));
      expect(getApprovalTimeoutStreak(SESSION)).toBe(2);
      expect(crashRecords()).toHaveLength(0);

      // 第三次：熔断 ⇒ 落盘
      const result = (await handler(bashEvent('npm test'))) as
        | { block?: boolean; reason?: string }
        | undefined;
      expect(result?.block).toBe(true);
      expect(result?.reason).toContain('无人值守');

      const records = crashRecords();
      expect(records).toHaveLength(1);
      const rec = records[0]!;
      expect(rec.kind).toBe('server_error');
      expect(rec.target).toBe('E6');
      expect(rec.actor).toBe('sidecar');
      const payload = rec.payload as Record<string, unknown>;
      expect(payload.signal).toBe('E6');
      expect(payload.streak).toBe(3);
      expect(payload.tool_name).toBe('bash');
      expect(payload.timeout_ms).toBe(40);
    } finally {
      unsub();
    }
  });

  test('G-E6b 用户**明确拒绝** ⇒ 不落 E6（且计数清零）', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      const handler = captureHandler();
      const pending = handler(bashEvent('rm -rf node_modules'));
      await new Promise((r) => setTimeout(r, 20));
      expect(events.length).toBe(1);
      const { resolveApproval } = await import('../approval-state');
      expect(resolveApproval(events[0]!.approvalId, { approved: false, reason: '用户拒绝' })).toBe(true);
      await pending;
      expect(getApprovalTimeoutStreak(SESSION)).toBe(0);
      expect(crashRecords()).toHaveLength(0);
    } finally {
      unsub();
    }
  });
});

describe('plan 083 · E7 回合卡死落盘', () => {
  test('G-E7 E7 走同一个写入口，字段形状与 E6 一致', () => {
    const ok = appendCrashSignal({
      signal: 'E7',
      status: 'stalled',
      payload: { alert_count: 2, session_key: SESSION },
    });
    expect(ok).toBe(true);
    const records = crashRecords();
    expect(records).toHaveLength(1);
    expect(records[0]!.target).toBe('E7');
    const payload = records[0]!.payload as Record<string, unknown>;
    expect(payload.signal).toBe('E7');
    expect(payload.alert_count).toBe(2);
  });
});

describe('plan 083 · 静态守卫（剥注释）', () => {
  const SERVER_DIR = new URL('..', import.meta.url).pathname;

  test('G-S1 sidecar 侧崩溃信号只有**一个**写入口', () => {
    const callers = ['extensions/approval-gate.ts', 'pi-runtime.ts'];
    for (const rel of callers) {
      const src = stripComments(readFileSync(join(SERVER_DIR, rel), 'utf8'));
      expect(src).not.toContain('auditAppend');
      expect(src).toContain('appendCrashSignal');
    }
    // ⭐ 写入口本身**必须**用 audit-store 的唯一写入口（不许自己 appendFile）。
    const entry = stripComments(readFileSync(join(SERVER_DIR, 'crash-signals.ts'), 'utf8'));
    expect(entry).toContain("from './audit-store'");
  });

  test('G-S2 不新建存储（没有第二个写文件出口）', () => {
    const entry = stripComments(readFileSync(join(SERVER_DIR, 'crash-signals.ts'), 'utf8'));
    expect(entry).not.toContain('appendFile');
    expect(entry).not.toContain('writeFileSync');
    expect(entry).not.toContain('createWriteStream');
  });
});
