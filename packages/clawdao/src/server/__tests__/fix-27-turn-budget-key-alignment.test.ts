/**
 * src/server/__tests__/fix-27-turn-budget-key-alignment.test.ts
 *
 * v1.0.33 / fix-27 —— **回合治理的 key 对不上 ⇒ 侧写的重置对扩展完全无效**。
 *
 * ## 现象（2026-10-24 用户实测）
 *
 * 用户报：某个会话「本轮完全无法推进 —— 工具步数配额在会话开始前就已耗尽
 * （压缩前的历史已用满 200 步）」⇒ 本轮 4 次工具调用（git status + tsc 合并、
 * 单独 tsc、update_plan）**全部被同一个闸门拦截**，没有任何命令真正执行。
 *
 * ## 根因（2026-10-24 取证）
 *
 * `extensions/turn-budget.ts` 的状态按 **key** 存在模块级 Map 里，
 * 而**两侧用的 key 不是同一个字符串**：
 *
 * | 侧 | key | 取值来源 |
 * |---|---|---|
 * | 扩展（读写状态） | `ctx.sessionManager.getSessionId()` | SDK 的 sessionId |
 * | 侧写（`resetTurnBudget(entry.key)`） | `entry.key` = sessionKey | ClawDao 自己的 key |
 *
 * 真机取证（`~/ClawDao/sessions/ceo/ceo-1792840261794-1.jsonl` 第一行）：
 * `{"type":"session","id":"01a16d9c-2fc1-735d-b676-1bdb943ebf82", …}`
 * ⇒ 扩展看到的 key = **UUID**；侧写重置的 key = **`clawdao:ceo:ceo-1792840261794-1`**。
 *
 * ## ⭐ fix-27 W7 之后：怎么观察「key 对齐」
 *
 * 步数/时长已**完全移除**（终止判据只剩空转）⇒ 预算「耗尽」这个观测点也没了。
 * ⇒ 新的等价观测点 = **回合重置是否真的清掉了扩展的「无进展步数」**：
 * · 侧写用**对**的 key 重置 ⇒ 扩展状态归零 ⇒ 下一步**不再**判空转；
 * · 侧写用**错**的 key 重置 ⇒ 扩展状态原封不动 ⇒ 下一步**仍然**判空转（并升级到 level 2 ⇒ 拦）。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G14 | 侧写交出 session 身份 ⇒ 扩展状态被重置；用错 key ⇒ 状态没重置（仍在空转阶梯上升级） |
 * | G15 | 侧写按同一身份能取到**空转收尾**的原因（人话提示不是哑的） |
 * | G16 | 侧写不许自己挑 key；`entry.sessionId` 取自 `manager.getSessionId()`；真 SDK 结构性验证 |
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolResultEvent,
  TurnEndEvent,
  TurnStartEvent,
} from '@earendil-works/pi-coding-agent';

// ── 侧写与扩展各自用的 key ──────────────────────────────────────────
// 侧写（pi-runtime.ts）：`beginUserTurnBudget(entry)` —— 扩展侧选 key。
// 扩展（turn-budget.ts）：`ctx.sessionManager.getSessionId()` —— SDK 的 UUID。
// ⭐ 曾经被误用的 key（ClawDao 的 sessionKey）—— 现在只作为「反例」出现。
const LEGACY_SESSION_KEY = 'clawdao:ceo:ceo-1792840261794-1';

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

/**
 * ⭐ 每个用例用**唯一** sessionId —— 否则会踩「模块级状态 Map 跨测试污染」：
 *   别的测试文件先创建过同名 state ⇒ 计数是旧的 ⇒ 判定失真。
 */
let _seq = 0;
const uniqueSessionId = (): string => `fix27-session-${++_seq}`;

function fakeCtx(sessionId: string): ExtensionContext {
  return {
    sessionManager: { getSessionId: () => sessionId },
  } as unknown as ExtensionContext;
}

async function mountExtension(): Promise<Record<string, Handler>> {
  const { default: turnBudgetExtension } = await import('../extensions/turn-budget');
  const handlers = new Map<string, Handler>();
  const fakePi = {
    on: (name: string, h: Handler) => {
      handlers.set(name, h);
    },
  } as unknown as ExtensionAPI;

  turnBudgetExtension(fakePi, {
    limits: {
      planNudgeInterval: 1_000_000,
      // ⭐ fix-27 W7：步数/时长已**完全移除** ⇒ 唯一能 block 的是**空转**。
      //   把空转阈值调小，才能在几条调用内制造出「会拦」的场景。
      spinThreshold: 2,
      repeatWindow: 4,
      repeatThreshold: 2,
      spinStreakLimit: 3,
    },
  });
  const pick = (name: string): Handler => {
    const h = handlers.get(name);
    if (!h) throw new Error(`扩展没有注册 ${name} 处理器`);
    return h;
  };
  return {
    turn_start: pick('turn_start'),
    tool_call: pick('tool_call'),
    tool_result: pick('tool_result'),
    turn_end: pick('turn_end'),
  };
}

const bashCall = (): ToolCallEvent =>
  ({ toolName: 'bash', input: { command: 'ls' } }) as unknown as ToolCallEvent;

/**
 * 制造一个「空转」回合：反复执行**同一条命令**、且**没有任何进展信号**
 * （bash 不是 write/edit/update_plan ⇒ 不算进展；也没有自然语言输出）。
 */
async function makeSpinTurn(
  handlers: Record<string, Handler>,
  ctx: ExtensionContext,
  steps = 4,
): Promise<void> {
  for (let i = 0; i < steps; i += 1) {
    await handlers.turn_start({} as TurnStartEvent, ctx);
    await handlers.tool_call(bashCall(), ctx);
    await handlers.tool_result(
      {
        toolName: 'bash',
        isError: false,
        content: [{ type: 'text', text: 'ok' }],
      } as unknown as ToolResultEvent,
      ctx,
    );
  }
}

/* ── G14：key 对齐的可观察语义（回合重置必须清掉扩展的状态） ────────── */

describe('G14 — 回合治理：侧写重置后扩展必须放行（fix-27）', () => {
  test('⭐ 端到端：侧写交出 session 身份 ⇒ 扩展的「无进展计数」被清零（不再判空转）', async () => {
    const { beginUserTurnBudget } = await import('../extensions/turn-budget');
    const handlers = await mountExtension();
    const sid = uniqueSessionId();
    const ctx = fakeCtx(sid);

    // 回合 1：制造空转（连打同一条命令、无任何进展）⇒ turn_end ⇒ 连续空转回合数 = 1。
    await makeSpinTurn(handlers, ctx);
    await handlers.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);

    // 回合 2：侧写用**对**的 key 重置 ⇒ 扩展状态归零 ⇒ 下一步不该被拦。
    beginUserTurnBudget({ key: LEGACY_SESSION_KEY, sessionId: sid });
    await handlers.turn_start({} as TurnStartEvent, ctx);
    const first = (await handlers.tool_call(bashCall(), ctx)) as { block?: boolean };
    expect(
      first?.block,
      '侧写已重置（状态归零）却仍被拦 ⇒ 两侧用的不是同一个 key',
    ).toBeUndefined();
  });

  test('⭐ 反例：用错 key（ClawDao 的 sessionKey）重置 ⇒ 扩展状态原封不动', async () => {
    const { resetTurnBudget } = await import('../extensions/turn-budget');
    const handlers = await mountExtension();
    const sid = uniqueSessionId();
    const ctx = fakeCtx(sid);

    // 回合 1：制造空转 ⇒ turn_end ⇒ 连续空转回合数 = 1。
    await makeSpinTurn(handlers, ctx);
    await handlers.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);

    // ⭐ 用**错**的 key 重置（fix-27 之前侧写的写法）⇒ 扩展的 state 没被碰到。
    resetTurnBudget(LEGACY_SESSION_KEY);

    // 回合 2：状态仍在（无进展计数没清 + 指纹重复）⇒ 判空转且 level 升到 2 ⇒ 拦。
    await handlers.turn_start({} as TurnStartEvent, ctx);
    const blocked = (await handlers.tool_call(bashCall(), ctx)) as { block?: boolean };
    expect(
      blocked?.block,
      '用 sessionKey 重置竟然对扩展生效了 ⇒ 说明这两个 key 恰好相等，判据失去意义',
    ).toBe(true);
  });

  test('⭐ 缺 sessionId 时必须回退并**吵**（静默回退 = 下一次 fix-27）', async () => {
    const { beginUserTurnBudget, resolveSessionBudgetKey } = await import(
      '../extensions/turn-budget'
    );
    const handlers = await mountExtension();
    const sid = uniqueSessionId();
    const ctx = fakeCtx(sid);

    await makeSpinTurn(handlers, ctx);
    await handlers.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);

    // 侧写只交了 sessionKey（没有 sessionId）⇒ 回退到 sessionKey
    // ⇒ 与扩展的 key 不同 ⇒ 重置**无效**（这正是 fix-27 的失效模式）。
    beginUserTurnBudget({ key: LEGACY_SESSION_KEY });
    await handlers.turn_start({} as TurnStartEvent, ctx);
    const blocked = (await handlers.tool_call(bashCall(), ctx)) as { block?: boolean };
    expect(
      blocked?.block,
      '缺 sessionId 时重置竟然生效了 ⇒ 回退路径选中了同一个 key，判据失效',
    ).toBe(true);

    // key 的选择必须优先 sessionId。
    expect(resolveSessionBudgetKey({ key: LEGACY_SESSION_KEY, sessionId: sid })).toBe(sid);
  });

  test('⭐ 会话被销毁 ⇒ 状态必须清空（不许「继承上一世的计数」）', async () => {
    const { beginUserTurnBudget, clearTurnBudgetState } = await import('../extensions/turn-budget');
    const handlers = await mountExtension();
    const sid = uniqueSessionId();
    const ctx = fakeCtx(sid);

    await makeSpinTurn(handlers, ctx);
    await handlers.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);

    // 会话销毁（空闲回收 / LRU 驱逐 / 指纹变化重建）⇒ 状态必须没。
    clearTurnBudgetState(sid);
    await handlers.turn_start({} as TurnStartEvent, ctx);
    const first = (await handlers.tool_call(bashCall(), ctx)) as { block?: boolean };
    expect(first?.block, '重开的会话一开局就被拦 ⇒ 上一世的计数被继承了').toBeUndefined();

    // 顺带确认 beginUserTurnBudget 仍能正常用（防止上面那条是「因为 Map 空了才绿」）。
    beginUserTurnBudget({ key: LEGACY_SESSION_KEY, sessionId: sid });
    await makeSpinTurn(handlers, ctx);
    await handlers.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);
    const blocked = (await handlers.tool_call(bashCall(), ctx)) as { block?: boolean };
    expect(blocked?.block, '重新空转后仍应被拦 ⇒ 证明闸门还活着').toBe(true);
  });
});

/* ── G15：空转收尾的原因必须能被侧写取到 ─────────────────────────── */

describe('G15 — 「空转」的人话提示必须能被侧写取到（fix-27）', () => {
  test('⭐ 连续空转 3 个回合 ⇒ 侧写按同一身份能取到原因', async () => {
    const {
      default: turnBudgetExtension,
      readLastTurnSpinStop,
      clearTurnSpinStop,
    } = await import('../extensions/turn-budget');

    const handlers = new Map<string, Handler>();
    const fakePi = {
      on: (name: string, h: Handler) => {
        handlers.set(name, h);
      },
    } as unknown as ExtensionAPI;
    turnBudgetExtension(fakePi, {
      limits: {
        planNudgeInterval: 1_000_000,
        spinThreshold: 2,
        repeatWindow: 4,
        repeatThreshold: 2,
        spinStreakLimit: 3,
      },
    });

    const sid = uniqueSessionId();
    const ctx = fakeCtx(sid);
    // 把 Map 转成对象形态（makeSpinTurn 用对象访问）。
    const obj = {
      turn_start: handlers.get('turn_start')!,
      tool_call: handlers.get('tool_call')!,
      tool_result: handlers.get('tool_result')!,
      turn_end: handlers.get('turn_end')!,
    };

    // 连续 3 个空转回合 ⇒ 第 3 回合起 level≥2 ⇒ 拦 ⇒ turn_end 收尾 ⇒ 记录原因。
    for (let round = 0; round < 3; round += 1) {
      await makeSpinTurn(obj, ctx);
      await obj.turn_end({ toolResults: [{}] } as unknown as TurnEndEvent, ctx);
    }

    // 侧写视角（pi-runtime.ts）：`readLastTurnSpinStop(entry)`。
    const stop = readLastTurnSpinStop({ key: LEGACY_SESSION_KEY, sessionId: sid });
    expect(stop, '侧写取不到空转收尾的原因 ⇒ 用户只看到 `The operation was aborted.`').not.toBeNull();
    expect(stop?.reason ?? '').toContain('空转');
    expect(stop?.streak).toBeGreaterThanOrEqual(3);

    clearTurnSpinStop(sid);
  });
});

/* ── G16：接线级 —— 侧写不许自己挑 key ────────────────────────────── */

describe('G16 — 侧写与扩展必须共用同一个 key 来源（fix-27）', () => {
  test('⭐ 侧写必须把 session 身份**整个**交给扩展侧选 key，不许自己挑', async () => {
    const runtime = readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf8');
    // ⭐ plan 189 —— 断言从字面量改为正则：侧写现在还传 `Date.now()` 与
    //   `unattended` 选项（派工/issue 紧空转阈值），守卫量的是**行为**
    //   （第一个参数仍是整个 entry，由扩展侧选 key），不是调用形状。
    expect(
      runtime,
      '侧写必须调用 beginUserTurnBudget(entry, …)（整个 entry 交过去，由扩展侧选 key）',
    ).toMatch(/beginUserTurnBudget\(\s*entry\s*[,)]/);
    expect(
      runtime,
      '侧写取收尾原因时也必须走扩展侧入口',
    ).toContain('readLastTurnSpinStop(entry)');
    // ⚠️ 任何「侧写自己挑 key」的写法都不许存在。
    expect(runtime, '侧写又自己挑 key 了 ⇒ 状态会分裂').not.toMatch(
      /resetTurnBudget\(\s*entry\.(key|sdkSessionId)\s*\)/,
    );
  });

  test('⭐ entry 必须带 sessionId（否则扩展侧只能回退到 sessionKey）', async () => {
    const runtime = readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf8');
    expect(
      runtime,
      'entry.sessionId 没有取自 manager.getSessionId() ⇒ 与扩展的 key 不同源',
    ).toContain('sessionId: manager.getSessionId()');
  });

  test('⭐⭐ 结构性验证：同一个 SessionManager ⇒ 侧写与扩展必然拿到同一个 key', async () => {
    const { SessionManager } = await import('@earendil-works/pi-coding-agent');
    const { resolveTurnBudgetKey } = await import('../extensions/turn-budget');

    const dir = mkdtempSync(join(tmpdir(), 'clawdao-fix27-'));
    const file = join(dir, 'session.jsonl');
    const manager = SessionManager.open(file);

    // 侧写的取法
    const sidecarKey = manager.getSessionId();
    // 扩展的取法（ctx.sessionManager 就是侧写传进 SDK 的那个 manager）
    const extensionKey = resolveTurnBudgetKey({
      sessionManager: manager,
    } as unknown as ExtensionContext);

    expect(extensionKey, '扩展拿到的 key 与侧写不一致 ⇒ 状态会分裂').toBe(sidecarKey);
    expect(sidecarKey, 'SDK sessionId 不该等于 ClawDao 的 sessionKey').not.toBe(
      LEGACY_SESSION_KEY,
    );
    (manager as unknown as { dispose?: () => void }).dispose?.();
  });
});
