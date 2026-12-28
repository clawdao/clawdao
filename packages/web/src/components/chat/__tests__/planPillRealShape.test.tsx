/**
 * components/chat/__tests__/planPillRealShape.test.tsx — v1.0.34 / plan 110
 *
 * 守卫「员工会话里**看得到计划胶囊**」在**真机形状**下成立。
 *
 * ── 背景（用户 2026-11-12 截图）────────────────────────────────────────
 * 「如图，是员工会话窗口，计划是有的，但是输入框处的 计划胶囊 居然显示没有计划？」
 *
 * 取证结论（详见 `docs/plans/v1/v1.0.34/110-employee-plan-pill-real-shape.md`）：
 *
 * | 断点 | 现象 |
 * |---|---|
 * | RC-A | 实时路径把 `result` **对象** `String()` 成了 `"[object Object]"` ⇒ 回执解析必失败 |
 * | RC-B | plan 107 的「兜底」是**死代码**（args 只在 `tool_call` 帧、result 只在 `tool_result` 帧） |
 * | RC-C | 重载路径扫「会话消息」，而真机磁盘上**没有**那种消息 ⇒ 重建永远扫不到 |
 *
 * ⭐ 本守卫的夹具**逐字取自真机**（`~/.clawdao/agent-server.db` 的 `bus_events`
 * + `~/ClawDao/sessions/employee:<id>:<sid>.jsonl`）——
 * **不是**「想当然的形状」⇒ 避免再次「守卫全绿但真机仍坏」。
 *
 * 守卫：
 *   G9  行为级：`tool_result` 帧的**对象** result ⇒ 能解析出 11 项计划
 *   G10 行为级：`tool_call` 帧的**对象** args（**没有** result）⇒ 也能解析
 *   G11 静态：`SessionPanel` **不得**再对工具载荷调 `String(...)`
 *   G12 行为级：从**真机形状**的执行步骤重建计划
 *   G13 静态：`emitPlanUpdated` **不得**再追加工具消息（否则同一份事实画两遍）
 *   G14 行为级：重建**只在空槽位写**（实时快照永不被老历史倒退）
 *   G15 ⭐ 端到端：真实 store + `PlanStrip` ⇒ 胶囊真的显示「计划 4/11」
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

import { store } from '../../../store';
import { selectCurrentPlan } from '../../../store/slices/planSlice';
import { consumeUpdatePlanToolResult, mirrorUpdatePlanFromToolEvent } from '../../../services/plan/planBridge';
import { extractPlanSnapshot, stringifyToolPayload } from '../../../services/plan/planEcho';
import { latestPlanFromExecSteps, refreshPlanFromSession } from '../../../services/plan/planRefresh';
import { PlanStrip } from '../PlanStrip';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

const ROOT = path.resolve(__dirname, '../../../..'); // packages/web
const readSrc = (rel: string) => stripSourceComments(readFileSync(path.join(ROOT, rel), 'utf-8'));

/**
 * ⭐ 恒假字面量（`false && f()` 里的 `false` 那种）。
 */
function isFalsyLiteral(node: ts.Expression): boolean {
  if (node.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isNumericLiteral(node)) return Number(node.text) === 0;
  if (ts.isStringLiteral(node)) return node.text === '';
  if (node.kind === ts.SyntaxKind.Identifier && node.text === 'undefined') return true;
  return false;
}

/**
 * ⭐⭐ **AST 判定**（不是文本匹配）。
 *
 * ## 为什么不用正则
 *
 * 本仓在 fix-39 踩过两次同一个坑（Δ155 / Δ164）：
 * 「守卫的判据写在**源码注释的示例**里 ⇒ 自己判自己 ⇒ 恒绿 ⇒ 变异直接漏过」。
 * ⇒ 凡是「源码里有没有调用某个函数」的判据，**必须**按**代码形状**判。
 *
 * ⭐ 附带好处：`false && mirrorUpdatePlanFromToolEvent(...)` 这种「调用还在、
 *   但永远不执行」的变异也能抓住（判据 = 调用**不在**恒假短路里）。
 */
function findCallSites(
  source: string,
  fileName: string,
  callee: string,
): Array<{ arg2IsData: boolean; shortCircuited: boolean }> {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: Array<{ arg2IsData: boolean; shortCircuited: boolean }> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === callee
    ) {
      const second = node.arguments[1];
      // 往上穿过一元前缀（`!call()` / `!!call()`）看它被什么短路了
      const prefixChain: ts.Node[] = [];
      let parent: ts.Node | undefined = node.parent;
      while (parent && ts.isPrefixUnaryExpression(parent)) {
        prefixChain.push(parent);
        parent = parent.parent;
      }
      const top = prefixChain.length ? prefixChain[prefixChain.length - 1] : node;
      const shortCircuited =
        !!parent &&
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.right === top &&
        isFalsyLiteral(parent.left);
      hits.push({
        arg2IsData: !!second && ts.isIdentifier(second) && second.text === 'data',
        shortCircuited,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** 有没有 `String(x.result)` / `String(x.output)` 这种「把载荷拍平」的调用。 */
function hasStringifiedPayload(source: string, fileName: string): boolean {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'String' &&
      node.arguments.length === 1
    ) {
      const arg = node.arguments[0];
      if (
        ts.isPropertyAccessExpression(arg) &&
        ts.isIdentifier(arg.expression) &&
        arg.expression.text === 'data' &&
        (arg.name.text === 'result' || arg.name.text === 'output')
      ) {
        found = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

// ── 真机夹具（2026-11-12，employee:fae65bed-…:bf7f8b82-…）─────────────────
//
// ⭐ 11 项 / 已完成 4 / 进行中「人脸轨迹探测与动态美颜遮罩」—— 与用户截图逐字一致。
const REAL_PLAN = [
  { step: '读取模板规范与脚本，确认接口', status: 'completed' },
  { step: '探测源片与环境（ffmpeg/ASR）', status: 'completed' },
  { step: 'ASR 词级标注与口水词统计', status: 'completed' },
  { step: '生成 EDL 剪切表并人工复核', status: 'completed' },
  { step: '人脸轨迹探测与动态美颜遮罩', status: 'in_progress' },
  { step: '重写 content/speech 配置为新片子', status: 'pending' },
  { step: '改造 build.py 支持 EDL 多区间剪切+母带', status: 'pending' },
  { step: '渲染卡片/字幕/成片', status: 'pending' },
  { step: '生成大字报封面与主讲人头像', status: 'pending' },
  { step: 'ffprobe+响度+抽帧目视验收', status: 'pending' },
  { step: '交付成片与源文件', status: 'pending' },
];

const REAL_TOOL_CALL_ID = 'call_01a1cdd544bf7161b749f2a3|0744678a537d401bc32f4080a05b928e_fc_0';

/** 总线 `tool_call` 帧的 `data`：**只有** `args`（args 是**对象**）。 */
const REAL_TOOL_CALL_DATA = {
  toolName: 'update_plan',
  args: { plan: REAL_PLAN },
  toolCallId: REAL_TOOL_CALL_ID,
};

/** 总线 `tool_result` 帧的 `data`：**只有** `result`（**对象** + content 块）。 */
const REAL_TOOL_RESULT_DATA = {
  toolName: 'update_plan',
  result: {
    content: [
      { type: 'text', text: JSON.stringify({ ok: true, args: { plan: REAL_PLAN } }) },
    ],
    details: { ok: true },
  },
  isError: false,
  toolCallId: REAL_TOOL_CALL_ID,
};

describe('plan 110 — 员工会话的计划胶囊（真机形状守卫）', () => {
  // ── G9 ───────────────────────────────────────────────────────────────
  it('⭐⭐ G9 · `tool_result` 帧的**对象** result ⇒ 能解析出 11 项计划', () => {
    // 旧实现会先 `String(result)` ⇒ `"[object Object]"` ⇒ 解析必失败。
    expect(String(REAL_TOOL_RESULT_DATA.result)).toBe('[object Object]');

    const ok = mirrorUpdatePlanFromToolEvent('s-g9', REAL_TOOL_RESULT_DATA);
    expect(ok, '对象形态的 update_plan 回执解析不出来 ⇒ 胶囊永远是「计划 -」').toBe(true);

    const plan = selectCurrentPlan(store.getState(), 's-g9');
    expect(plan?.plan).toHaveLength(11);
    expect(plan?.plan.filter((p) => p.status === 'completed')).toHaveLength(4);
    expect(plan?.plan.find((p) => p.status === 'in_progress')?.step)
      .toBe('人脸轨迹探测与动态美颜遮罩');
  });

  // ── G10 ──────────────────────────────────────────────────────────────
  it('⭐⭐ G10 · `tool_call` 帧的**对象** args（**没有** result）⇒ 也能解析', () => {
    // 真机：`tool_call` 帧**没有** `result` ⇒ plan 107 的「兜底」整段被
    // `if (result !== undefined)` 跳过 ⇒ 这条路径当年**从来没跑过**。
    expect((REAL_TOOL_CALL_DATA as { result?: unknown }).result).toBeUndefined();

    const ok = mirrorUpdatePlanFromToolEvent('s-g10', REAL_TOOL_CALL_DATA);
    expect(ok, 'tool_call 帧的 args 解析不出来 ⇒ 回执还没回来时胶囊是空的').toBe(true);
    expect(selectCurrentPlan(store.getState(), 's-g10')?.plan).toHaveLength(11);
  });

  it('G10b · 非 update_plan 的工具事件**不得**写计划', () => {
    const before = selectCurrentPlan(store.getState(), 's-g10b');
    expect(mirrorUpdatePlanFromToolEvent('s-g10b', { toolName: 'bash', args: { plan: [{ step: 'x', status: 'pending' }] } }))
      .toBe(false);
    expect(selectCurrentPlan(store.getState(), 's-g10b')).toEqual(before);
  });

  it('G10c · 载荷**不能**被 `String()` 拍平（纯函数层）', () => {
    expect(stringifyToolPayload(REAL_TOOL_RESULT_DATA.result))
      .toContain('"ok":true');
    expect(extractPlanSnapshot(stringifyToolPayload(REAL_TOOL_RESULT_DATA.result))?.plan)
      .toHaveLength(11);
    // 拍平之后就认不出来了（这就是旧实现的 bug）
    expect(extractPlanSnapshot(String(REAL_TOOL_RESULT_DATA.result))).toBeNull();
  });

  // ── G11 ──────────────────────────────────────────────────────────────
  it('⭐ G11 · 静态（AST）：两个实时消费点**不得**拍平载荷，且必须把事件载荷交给唯一入口', () => {
    for (const [name, rel] of [
      ['SessionPanel', 'src/components/SessionPanel/index.tsx'],
      ['employeeAdapter', 'src/services/adapters/employeeAdapter.ts'],
    ] as const) {
      const src = readSrc(rel);
      expect(
        !hasStringifiedPayload(src, rel),
        `${name} 又把 result 对象拍成了字符串 ⇒ 计划回执解析不出来`,
      ).toBe(true);
      // ⭐ 按**代码形状**判（不是文本匹配）：必须有**真正会执行**的调用，
      //   且第二个实参必须是事件载荷 `data`（不是常量、不是被裁剪过的对象）。
      const sites = findCallSites(src, rel, 'mirrorUpdatePlanFromToolEvent');
      const effective = sites.filter((s) => !s.shortCircuited && s.arg2IsData);
      expect(
        effective.length,
        `${name} 没有把事件载荷原样交给 mirrorUpdatePlanFromToolEvent ⇒ 实时路径的规则有两份副本（迟早漂移）`,
      ).toBeGreaterThan(0);
    }
  });

  // ── G12 ──────────────────────────────────────────────────────────────
  it('⭐⭐ G12 · 行为级：从**真机形状**的执行步骤重建计划', () => {
    // `bucketEntries` 为 assistant 消息里的 toolCall block 建的 ExecStep：
    //   command='update_plan' + argsPreview=JSON.stringify(arguments)
    const execSteps = [
      { id: 's1', callId: REAL_TOOL_CALL_ID, kind: 'plan', command: 'bash', argsPreview: '{"command":"ls"}', status: 'completed' },
      {
        id: 's2',
        callId: REAL_TOOL_CALL_ID,
        kind: 'plan',
        command: 'update_plan',
        argsPreview: JSON.stringify({ plan: REAL_PLAN }),
        status: 'completed',
      },
    ];
    expect(latestPlanFromExecSteps(execSteps)?.plan).toHaveLength(11);

    // 只有回执（argsPreview 缺失）时也要能从 output 里挖出来
    const outputOnly = [
      {
        id: 's3',
        callId: REAL_TOOL_CALL_ID,
        kind: 'plan',
        command: 'update_plan',
        output: JSON.stringify({ ok: true, args: { plan: REAL_PLAN } }),
        status: 'completed',
      },
    ];
    expect(latestPlanFromExecSteps(outputOnly)?.plan).toHaveLength(11);

    // 不是 update_plan 的步骤 ⇒ 不认
    expect(latestPlanFromExecSteps([{ command: 'bash', argsPreview: '{"plan":[]}' }])).toBeNull();
    expect(latestPlanFromExecSteps([])).toBeNull();
    expect(latestPlanFromExecSteps(null)).toBeNull();
  });

  // ── G13 ──────────────────────────────────────────────────────────────
  it('⭐ G13 · 静态：`emitPlanUpdated` **不得**再追加工具消息（否则画两遍）', () => {
    const bridge = readSrc('src/services/plan/planBridge.ts');
    expect(
      !/addToolCall/.test(bridge),
      'emitPlanUpdated 又往消息流塞了一条合成消息 ⇒ 同一份计划画两张卡（且实时/重载不一致）',
    ).toBe(true);
    // 渲染器族也必须一起消失（否则还是两个渲染器读两份数据）
    const panel = readSrc('src/components/SessionPanel/index.tsx');
    expect(panel).not.toContain('PlanToolMessage');
    const block = readSrc('src/components/chat/PlanBlock.tsx');
    expect(block).not.toContain('PlanToolMessage');
  });

  // ── G14 ──────────────────────────────────────────────────────────────
  it('⭐ G14 · 行为级：重建**只在空槽位写**（实时快照永不被老历史倒退）', () => {
    const execSteps = [
      {
        id: 's1',
        callId: REAL_TOOL_CALL_ID,
        kind: 'plan',
        command: 'update_plan',
        argsPreview: JSON.stringify({ plan: REAL_PLAN }),
        status: 'completed',
      },
    ];
    // 先写一份「实时」快照（2 项，在进行中）
    consumeUpdatePlanToolResult('s-g14', {
      plan: [
        { step: '实时-1/2', status: 'completed' },
        { step: '实时-2/2', status: 'in_progress' },
      ],
    });
    const rebuilt = refreshPlanFromSession(store as never, 's-g14', { execSteps });
    expect(rebuilt, '实时快照必须优先（重建不能倒退进度）').toBe(false);
    expect(selectCurrentPlan(store.getState(), 's-g14')?.plan).toHaveLength(2);
  });

  // ── G15 ──────────────────────────────────────────────────────────────
  it('⭐⭐⭐ G15 · 端到端：真实 store + PlanStrip ⇒ 胶囊真的显示「计划 4/11」', () => {
    // 模拟实时路径：总线两帧依次到达（**只有** 真实帧形状）
    mirrorUpdatePlanFromToolEvent('s-g15', REAL_TOOL_CALL_DATA);
    mirrorUpdatePlanFromToolEvent('s-g15', REAL_TOOL_RESULT_DATA);

    render(
      <Provider store={store}>
        <PlanStrip sessionId="s-g15" />
      </Provider>,
    );
    expect(screen.getByText('计划 4/11')).toBeTruthy();
    expect(screen.getByText(/人脸轨迹探测与动态美颜遮罩/)).toBeTruthy();
    expect(document.querySelector('[data-plan-strip="empty"]')).toBeNull();
  });
});
