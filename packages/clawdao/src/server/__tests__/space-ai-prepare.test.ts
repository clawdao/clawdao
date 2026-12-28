/**
 * v1.0.38 —— **手动整理改成「先给说明、用户自己发」**的守卫（`space_ai_prepare` /
 * `space_ai_run_cancel` / 整理轮只读工具面）。
 *
 * ## 它守的是五件事
 *
 * 1. **prepare 不派工**：只建运行 + 组装说明 + 返回会话 key（没有任何 promptEmployee 调用）；
 * 2. **说明是唯一实现**：与派工路径共用 `buildTidyPrompt`（两段式、深读预算、规则层已覆盖）；
 * 3. ⭐ **浅处理不灌摘要**：`shallow: true` ⇒ 输入里 `summary` 恒为空、覆盖面更大；
 * 4. ⭐ **只读整理轮**：`prepare` 打会话标记 ⇒ `isTidySessionPrepared` 为真；
 *    `tidyMode` 在 `computeActiveToolNames` 里把工具面收成 4 个（写/删/bash 全不在）；
 * 5. ⭐ **收口**：回合结束没提交 ⇒ 运行如实记 failed；用户主动取消 ⇒ 幂等收口。
 *
 * ⚠️ 本文件自带 DB 隔离（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { spaceAiPrepare } from '../commands/space-ai-prepare';
import {
  clearAllTidySessionsPrepared,
  isTidySessionPrepared,
  settleTidyRunsOnTurnEnd,
  spaceAiRunCancel,
  TIDY_EMPLOYEE_NAME,
} from '../commands/space-tidy-session';
import { SPACE_AI_PROMPT_MAX_CHARS } from '../commands/space-ai-candidates';
import { registerActivePrompt } from '../pi-runtime';
import { computeActiveToolNames, TIDY_TOOLS } from '../tool-gating';
import type { RosterEmployee } from '../extensions/employee-roster';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function runStatus(runId: string): string | undefined {
  const row = getMainDb()
    .prepare('SELECT status FROM kb_ai_runs WHERE id = ?')
    .get(runId) as { status: string } | undefined;
  return row?.status;
}

function fakeEmployee(partial: Partial<RosterEmployee> & { id: string; name: string }): RosterEmployee {
  return {
    title: '',
    role: 'member',
    status: 'created',
    orgId: 'org-test',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: '',
    personality: '',
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: '',
    modelName: '',
    canDelegate: false,
    canEscalate: true,
    isFallback: false,
    toolAccess: 'readwrite',
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...partial,
  } as RosterEmployee;
}

function tidierDeps() {
  let roster: RosterEmployee[] = [fakeEmployee({ id: 't-1', name: TIDY_EMPLOYEE_NAME })];
  return {
    tidierDeps: {
      readRoster: () => roster,
      createEmployee: (() => ({ ok: true })) as never,
    },
    roster: () => roster,
  };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-prepare-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
  clearAllTidySessionsPrepared();
});

afterEach(() => {
  clearAllTidySessionsPrepared();
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* ───────────────────────────── prepare ───────────────────────────── */

describe('spaceAiPrepare', () => {
  test('① 参数闸门：只接 manual / deep（定时走 dispatch）', () => {
    const { tidierDeps: deps, roster } = tidierDeps();
    expect(spaceAiPrepare({ trigger: 'weekly' }, { tidierDeps: deps, roster }).ok).toBe(false);
    expect(spaceAiPrepare({}, { tidierDeps: deps, roster }).ok).toBe(false);
  });

  test('② 空空间 ⇒ skipped，不产出说明', () => {
    const { tidierDeps: deps, roster } = tidierDeps();
    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.prompt).toBeUndefined();
    expect(runStatus(r.runId!)).toBe('skipped');
  });

  test('③ ⭐ 有候选：返回说明 + 会话 key + runId；运行是 running（等用户发）', () => {
    write('notes/a.md', '# 会议记录\n\n关于发布排期的记录。');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();

    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(r.ok).toBe(true);
    expect(r.runId).toBeTruthy();
    expect(r.employeeSessionKey).toBe('clawdao:employee:t-1');
    expect(runStatus(r.runId!)).toBe('running');
    // 说明里必须有：runId、两段式、深读预算、提交方式
    expect(r.prompt).toContain(`runId=${r.runId}`);
    expect(r.prompt).toContain('第一段 · 浅处理');
    expect(r.prompt).toContain('第二段 · 深处理');
    expect(r.prompt).toContain('space_read');
    expect(r.prompt).toContain('maxBytes');
    expect(r.prompt).toContain('space_tidy_submit');
    // ⭐ 整理轮只读标记打上了
    expect(isTidySessionPrepared(r.employeeSessionKey)).toBe(true);
  });

  test('④ ⭐ 浅处理不灌摘要：说明里没有文件内容，只有元数据', () => {
    write('notes/a.md', '# 会议记录\n\n这段正文很长很长很长，不该出现在任务说明里。');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();

    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(r.prompt).toContain('notes/a.md');
    expect(r.prompt).not.toContain('这段正文很长很长很长');
    // 元数据在（刚写的文件是「今天改过」，老文件是「N 天未改」）
    expect(r.prompt).toContain('入链');
    expect(r.prompt).toMatch(/今天改过|天未改/);
  });

  test('⑤ ⭐ 规则层已覆盖的路径写进说明（避免模型重复提案）', () => {
    write('raw/a.md', '中间产物');
    write('notes/b.md', '正常笔记');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();

    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(r.prompt).toContain('规则层已覆盖');
    expect(r.prompt).toContain('raw/a.md');
  });

  /* ── 真机 2026-12-08 回归：提示词体积 / 重复点击 ── */

  test('⑫ ⭐⭐ 提示词体积预算：候选再多也不会挤爆本地模型上下文', () => {
    // 真机：649 个候选 ⇒ 说明 ≈ 18.3 万 token ⇒ 本地 6.5 万窗口直接报溢出。
    for (let i = 0; i < 400; i += 1) {
      write(`notes/一个名字很长的笔记目录/笔记-${i}-关于发布排期与回归测试的记录.md`, '# 标题\n\n正文');
    }
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();

    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(r.ok).toBe(true);
    // 说明总长必须留在预算里（+ 少量固定结构余量）
    expect(r.prompt!.length).toBeLessThanOrEqual(SPACE_AI_PROMPT_MAX_CHARS + 4000);
    // 被体积闸门挡掉的候选**如实**计入排队，不许悄悄丢
    expect(r.fileCount!).toBeLessThan(400);
    expect(r.skippedCount!).toBe(400 - r.fileCount!);
  });

  test('⑬ ⭐⭐ 上一轮「没发」⇒ 再点一次直接顶掉（按钮不能变成一次性的）', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const idle = { tidierDeps: deps, roster, isTurnInFlight: () => false };

    const first = spaceAiPrepare({ trigger: 'manual' }, idle);
    expect(first.ok).toBe(true);
    expect(runStatus(first.runId!)).toBe('running');

    // 用户没点发送就又点了一次 ⇒ 上一轮被顶掉（记 failed），新一轮正常建起来
    const second = spaceAiPrepare({ trigger: 'manual' }, idle);
    expect(second.ok).toBe(true);
    expect(second.supersededRunId).toBe(first.runId);
    expect(runStatus(first.runId!)).toBe('failed');
    expect(runStatus(second.runId!)).toBe('running');
    expect(second.runId).not.toBe(first.runId);
  });

  test('⑭ ⭐⭐ 上一轮「真的在跑」⇒ 不顶掉，给一句人话', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const idle = { tidierDeps: deps, roster, isTurnInFlight: () => false };

    const first = spaceAiPrepare({ trigger: 'manual' }, idle);
    // 整理员会话上此刻有回合在飞（用户已经点了发送）
    const busy = { tidierDeps: deps, roster, isTurnInFlight: () => true };
    const second = spaceAiPrepare({ trigger: 'manual' }, busy);

    expect(second.ok).toBe(false);
    // ⭐ 不许把内部命令名 + runId 甩给用户
    expect(second.error).toContain('上一轮整理还在跑');
    expect(second.error).not.toContain('space_ai_run_begin');
    expect(second.error).not.toContain(first.runId!);
    expect(second.blockedRunId).toBe(first.runId);
    expect(runStatus(first.runId!)).toBe('running'); // 正在跑的那轮一个字节都没动
  });

  test('⑮ ⭐⭐⭐ 真机 09:22→09:23：应用重启后内存标记全丢，DB 里的孤儿 running 照样顶掉', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const idle = { tidierDeps: deps, roster, isTurnInFlight: () => false };

    const first = spaceAiPrepare({ trigger: 'manual' }, idle);
    expect(runStatus(first.runId!)).toBe('running');

    // 模拟 sidecar 重启：进程内标记全空，但 DB 里那条 running 还在（真机 fcb5d30f…）
    clearAllTidySessionsPrepared();
    expect(isTidySessionPrepared(first.employeeSessionKey!)).toBe(false);

    const second = spaceAiPrepare({ trigger: 'manual' }, idle);
    expect(second.ok).toBe(true); // ⭐ 旧实现这里会被 run_begin 挡住（按钮变一次性）
    expect(second.supersededRunId).toBe(first.runId);
    expect(runStatus(first.runId!)).toBe('failed');
    expect(runStatus(second.runId!)).toBe('running');
  });

  test('⑯ ⭐⭐ 重启后仍然真在跑 ⇒ 不顶（不许悄悄并行两轮）', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();

    const first = spaceAiPrepare(
      { trigger: 'manual' },
      { tidierDeps: deps, roster, isTurnInFlight: () => false },
    );
    clearAllTidySessionsPrepared(); // 重启：内存标记没了，但回合其实还在飞

    const second = spaceAiPrepare(
      { trigger: 'manual' },
      { tidierDeps: deps, roster, isTurnInFlight: () => true },
    );
    expect(second.ok).toBe(false);
    expect(second.error).toContain('上一轮整理还在跑');
    expect(runStatus(first.runId!)).toBe('running');
  });

  test('⑰ ⭐⭐⭐ 默认判据走**真的**在飞回合登记表（不注入）：登记在飞 ⇒ 挡住；注销 ⇒ 顶掉', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const plain = { tidierDeps: deps, roster }; // 不注入 ⇒ 走 pi-runtime.hasActivePrompt

    const first = spaceAiPrepare({ trigger: 'manual' }, plain);
    expect(first.ok).toBe(true);

    // 整理员会话上真的登记了一个在飞回合（= 用户已经点了发送）
    registerActivePrompt(first.employeeSessionKey!, async () => {});
    const blocked = spaceAiPrepare({ trigger: 'manual' }, plain);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('上一轮整理还在跑');
    expect(runStatus(first.runId!)).toBe('running');

    // 回合结束（登记表清掉）⇒ 下一轮可以直接顶掉它
    registerActivePrompt(first.employeeSessionKey!, null);
    const third = spaceAiPrepare({ trigger: 'manual' }, plain);
    expect(third.ok).toBe(true);
    expect(third.supersededRunId).toBe(first.runId);
    expect(runStatus(first.runId!)).toBe('failed');
  });
});

/* ───────────────────────────── 收口 ───────────────────────────── */

describe('收口（回合结束 / 用户取消）', () => {
  test('⑥ ⭐ 回合结束但没提交 ⇒ 运行如实记 failed，标记清掉', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });
    expect(runStatus(r.runId!)).toBe('running');

    settleTidyRunsOnTurnEnd(r.employeeSessionKey!);
    expect(runStatus(r.runId!)).toBe('failed');
    expect(isTidySessionPrepared(r.employeeSessionKey!)).toBe(false);
  });

  test('⑦ 没被 prepare 标记的会话 ⇒ 收口钩子什么都不做（不误伤别的员工回合）', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });

    settleTidyRunsOnTurnEnd('clawdao:employee:someone-else');
    expect(runStatus(r.runId!)).toBe('running');
  });

  test('⑧ ⭐ 用户取消 ⇒ 幂等收口（第二次取消不动）', () => {
    write('notes/a.md', '# 会议记录');
    spaceIndexScan({});
    const { tidierDeps: deps, roster } = tidierDeps();
    const r = spaceAiPrepare({ trigger: 'manual' }, { tidierDeps: deps, roster });

    const c1 = spaceAiRunCancel({ runId: r.runId });
    expect(c1.ok).toBe(true);
    expect(c1.status).toBe('failed');
    expect(runStatus(r.runId!)).toBe('failed');
    expect(isTidySessionPrepared(r.employeeSessionKey!)).toBe(false);

    const c2 = spaceAiRunCancel({ runId: r.runId });
    expect(c2.ok).toBe(true);
    expect(c2.status).toBe('failed'); // 幂等：如实回报当前状态
    expect(spaceAiRunCancel({ runId: 'nope' }).ok).toBe(false);
  });
});

/* ───────────────────────────── 只读工具面 ───────────────────────────── */

describe('⭐ 整理轮只读工具面', () => {
  const ALL = [
    'read',
    'write',
    'edit',
    'bash',
    'powershell',
    'space_list',
    'space_read',
    'space_search',
    'space_write',
    'space_trash',
    'space_tidy_submit',
    'web_search',
    'mcp__playwright__navigate',
  ];

  test('⑨ tidyMode ⇒ 只剩列 / 读 / 搜 / 提交（写、删、bash、edit 全不在）', () => {
    const active = computeActiveToolNames({ allToolNames: ALL, tidyMode: true });
    expect(active.sort()).toEqual([...TIDY_TOOLS].sort());
    for (const forbidden of ['write', 'edit', 'bash', 'powershell', 'space_write', 'space_trash']) {
      expect(active).not.toContain(forbidden);
    }
  });

  test('⑩ ⭐ tidyMode 优先于能力选择 / issueMode / allowBrowser', () => {
    const active = computeActiveToolNames({
      allToolNames: ALL,
      tidyMode: true,
      capabilityIds: ['web-search'],
      issueMode: true,
      allowBrowser: true,
    });
    expect(active.sort()).toEqual([...TIDY_TOOLS].sort());
  });

  test('⑪ 不传 tidyMode ⇒ 行为一字不变（全工具面）', () => {
    const active = computeActiveToolNames({ allToolNames: ALL });
    expect(active).toEqual(ALL);
  });
});
