/**
 * plan 076 W3 —— **attempt 状态机族**（5 条）+ **应用重置/服务启动**（2 条）的守卫。
 *
 * ⭐ 重点断言那些「两套命名规则并存」最容易写错的地方：
 *   ① 命令参数 camelCase（`promotionId` / `reviewerId` / `attemptId`）
 *   ② **输入 struct 内部是 snake_case**（`session_id` / `employee_id` /
 *      `promotion_tier`）—— 与①**相反**
 *   ③ 响应字段全是 snake_case（`promotion_tier` / `payload_json` / `created_at`）
 *   ④ tier → approval_mode 是固定 1:1（micro→auto / minor→user_confirm /
 *      major→admin_only）
 *   ⑤ `micro` ⇒ `auto_approved=true` 且 promotion 直接是 `approved`
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  attemptStateCreate,
  attemptStateReview,
  attemptStateApply,
  attemptStateListPending,
  attemptStateListHistory,
  tierToApprovalMode,
} from '../commands/attempt-state';
import { resetAppState, startService } from '../commands/app-reset';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
const savedHome = process.env.CLAWDAO_HOME;
const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-att-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(tmpRoot, 'appdata');
  process.env.CLAWDAO_HOME = join(tmpRoot, 'home');
  process.env.CLAWDAO_CONFIG_HOME = join(tmpRoot, 'config');
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  if (savedHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedHome;
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

/* -------------------------------------------------------- attempt_state */

describe('attempt_state 族', () => {
  const input = {
    session_id: 's1',
    employee_id: 'e1',
    kind: 'prompt_update' as const,
    payload: { prompt: 'new' },
    promotion_tier: 'minor' as const,
  };

  test('⭐ tier → approval_mode 固定 1:1（照搬 Rust）', () => {
    expect(tierToApprovalMode('micro')).toBe('auto');
    expect(tierToApprovalMode('minor')).toBe('user_confirm');
    expect(tierToApprovalMode('major')).toBe('admin_only');
    // 未知 tier ⇒ 安全默认 user_confirm
    expect(tierToApprovalMode('nope' as never)).toBe('user_confirm');
  });

  test('⭐ create：micro ⇒ 自动批准（auto_approved=true）', () => {
    const r = attemptStateCreate({ input: { ...input, promotion_tier: 'micro' } });
    expect(r.auto_approved).toBe(true);
    expect(r.promotion.promotion_state).toBe('approved');
    expect(r.promotion.reviewer_id).toBe('system:auto');
    expect(r.promotion.review_note).toBe('auto-approved (micro tier)');
    expect(r.attempt.required_approval_mode).toBe('auto');
    expect(r.attempt.status).toBe('pending');
    expect(r.attempt.promotion_tier).toBe('micro');
  });

  test('⭐ create：minor ⇒ 待审（pending / user_confirm）', () => {
    const r = attemptStateCreate({ input });
    expect(r.auto_approved).toBe(false);
    expect(r.promotion.promotion_state).toBe('pending');
    expect(r.promotion.reviewer_id).toBeNull();
    expect(r.promotion.reviewed_at).toBeNull();
    expect(r.promotion.review_note).toBe('');
    expect(r.attempt.required_approval_mode).toBe('user_confirm');
  });

  test('create：major ⇒ admin_only', () => {
    const r = attemptStateCreate({ input: { ...input, promotion_tier: 'major' } });
    expect(r.attempt.required_approval_mode).toBe('admin_only');
    expect(r.promotion.promotion_state).toBe('pending');
  });

  test('⭐ create：响应字段是 snake_case；payload 被序列化成字符串', () => {
    const r = attemptStateCreate({ input });
    expect(typeof r.attempt.session_id).toBe('string');
    expect(typeof r.attempt.employee_id).toBe('string');
    expect(typeof r.attempt.payload_json).toBe('string');
    expect(JSON.parse(r.attempt.payload_json)).toEqual({ prompt: 'new' });
    expect(typeof r.attempt.created_at).toBe('number');
    expect(r.attempt.finished_at).toBeNull();
    expect(r.attempt.rolled_back_at).toBeNull();
  });

  test('create：缺 session_id / employee_id ⇒ 报错', () => {
    expect(() => attemptStateCreate({ input: { ...input, session_id: '' } })).toThrow(/session_id/);
    expect(() => attemptStateCreate({ input: { ...input, employee_id: '' } })).toThrow(/employee_id/);
  });

  test('⭐ create：写了两条事件（created seq=1 / checkpoint seq=2）', () => {
    const r = attemptStateCreate({ input });
    const rows = getMainDb()
      .prepare('SELECT seq, event_type FROM attempt_events WHERE attempt_id = ? ORDER BY seq')
      .all(r.attempt.id) as unknown as Array<{ seq: number; event_type: string }>;
    expect(rows).toHaveLength(2);
    expect(rows[0].event_type).toBe('created');
    expect(rows[1].event_type).toBe('checkpoint');
    expect(rows[1].seq).toBe(2);
  });

  test('⭐ review：参数是 camelCase（promotionId / reviewerId）', () => {
    const r = attemptStateCreate({ input });
    const p = attemptStateReview({
      promotionId: r.promotion.id,
      reviewerId: 'boss',
      decision: 'approve',
      note: '同意',
    });
    expect(p.promotion_state).toBe('approved');
    expect(p.reviewer_id).toBe('boss');
    expect(p.review_note).toBe('同意');
    expect(typeof p.reviewed_at).toBe('number');
  });

  test('⭐ review：已终态再审 ⇒ 报错', () => {
    const r = attemptStateCreate({ input });
    attemptStateReview({ promotionId: r.promotion.id, reviewerId: 'b', decision: 'approve' });
    expect(() =>
      attemptStateReview({ promotionId: r.promotion.id, reviewerId: 'b', decision: 'reject' }),
    ).toThrow(/terminal state/);
  });

  test('review：不存在的 promotion ⇒ 报错', () => {
    expect(() =>
      attemptStateReview({ promotionId: 'nope', reviewerId: 'b', decision: 'approve' }),
    ).toThrow(/不存在/);
  });

  test('review：非法 decision ⇒ 报错', () => {
    const r = attemptStateCreate({ input });
    expect(() =>
      attemptStateReview({ promotionId: r.promotion.id, reviewerId: 'b', decision: 'wat' }),
    ).toThrow(/审批决定/);
  });

  test('⭐ apply：只对**已批准**的 attempt 生效', () => {
    const r = attemptStateCreate({ input });
    // 未批准 ⇒ 报错
    expect(() => attemptStateApply({ attemptId: r.attempt.id })).toThrow(/cannot be applied/);
    // 批准后 ⇒ succeeded
    attemptStateReview({ promotionId: r.promotion.id, reviewerId: 'b', decision: 'approve' });
    const a = attemptStateApply({ attemptId: r.attempt.id });
    expect(a.status).toBe('succeeded');
    expect(typeof a.finished_at).toBe('number');
  });

  test('apply：micro（自动批准）可直接生效', () => {
    const r = attemptStateCreate({ input: { ...input, promotion_tier: 'micro' } });
    const a = attemptStateApply({ attemptId: r.attempt.id });
    expect(a.status).toBe('succeeded');
  });

  test('apply：记一条 applied 事件', () => {
    const r = attemptStateCreate({ input: { ...input, promotion_tier: 'micro' } });
    attemptStateApply({ attemptId: r.attempt.id });
    const rows = getMainDb()
      .prepare("SELECT event_type FROM attempt_events WHERE attempt_id = ? AND event_type = 'applied'")
      .all(r.attempt.id);
    expect(rows).toHaveLength(1);
  });

  test('⭐ list_pending：只列 pending；list_history：全部', () => {
    const a = attemptStateCreate({ input });
    attemptStateCreate({ input: { ...input, promotion_tier: 'micro' } });
    const pending = attemptStateListPending({ limit: 20 });
    expect(pending).toHaveLength(1);
    expect(pending[0].promotion_id).toBe(a.promotion.id);
    expect(pending[0].kind).toBe('prompt_update');
    expect(typeof pending[0].created_at).toBe('number');

    const history = attemptStateListHistory({ limit: 20 });
    expect(history).toHaveLength(2);
  });

  test('list：limit 缺省 ⇒ 20（照搬 Rust 的 limit.unwrap_or(20)）', () => {
    expect(attemptStateListPending({})).toEqual([]);
    expect(attemptStateListHistory({})).toEqual([]);
  });
});

/* ------------------------------------------------------- reset / start */

describe('reset_app_state', () => {
  test('⭐ level 必须是 1/2/3', () => {
    expect(() => resetAppState({ level: 0 })).toThrow(/Unsupported reset level/);
    expect(() => resetAppState({ level: 4 })).toThrow(/Unsupported reset level/);
  });

  test('⭐ L1：返回 cleared_keys + 清空 DB 表', () => {
    const r = resetAppState({ level: 1 });
    expect(r.level).toBe(1);
    expect(r.cleared_keys).toContain('workspaceRoot');
    expect(r.cleared_db_tables).toContain('memories_v2');
    expect(typeof r.reset_at).toBe('string');
  });

  test('⭐ L2：删 `clawdao_home()` 下的 L2 子目录', () => {
    const home = process.env.CLAWDAO_HOME!;
    mkdirSync(join(home, 'sessions'), { recursive: true });
    writeFileSync(join(home, 'sessions', 'a.jsonl'), '{}');
    const r = resetAppState({ level: 2 });
    expect(existsSync(join(home, 'sessions'))).toBe(false);
    expect(r.cleared_paths.length).toBeGreaterThan(0);
  });

  test('⭐ L1 **不删** L2 子目录', () => {
    const home = process.env.CLAWDAO_HOME!;
    mkdirSync(join(home, 'sessions'), { recursive: true });
    resetAppState({ level: 1 });
    expect(existsSync(join(home, 'sessions'))).toBe(true);
  });
});

describe('start_service', () => {
  test('⭐ 清单不存在 ⇒ 报错', () => {
    expect(() => startService({ name: 'nope' })).toThrow(/manifest not found/);
  });

  test('⭐ remote 类型 ⇒ 不 spawn，直接报 running', () => {
    const dir = join(process.env.CLAWDAO_CONFIG_HOME!, 'services');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'remote1.json'),
      JSON.stringify({ name: '远端', version: '1.0.0', runtime: 'remote', port: 8080 }),
    );
    const r = startService({ name: 'remote1' });
    expect(r.success).toBe(true);
    expect(r.info).not.toBeNull();
    expect((r.info as unknown as Record<string, unknown>).status).toBe('running');
  });

  test('本地类型 ⇒ 如实报失败（sidecar 自己就是 agent-server）', () => {
    const dir = join(process.env.CLAWDAO_CONFIG_HOME!, 'services');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'local1.json'),
      JSON.stringify({ name: '本地', version: '1.0.0', runtime: 'bun' }),
    );
    const r = startService({ name: 'local1' });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});
