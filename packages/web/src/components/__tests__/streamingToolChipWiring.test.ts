/**
 * plan 065 Δ255 —— **销号**「流式 tool chip 未实现」，并补上那一跳此前**零覆盖**的守卫。
 *
 * ── 为什么要销号：Δ141 的登记是一个**类别错误** ─────────────────────────
 *   Δ141 查到的现象是真的 —— `pi-runtime.ts` 的 `message_update` 分支里，
 *   `toolcall_delta` / `toolcall_start` / `toolcall_end` 确实落到兜底
 *   `{ type: 'text', text: '' }`（`pi-runtime.ts:556`）。
 *   ⭐⭐ **但那是模型侧的生命周期标记，不携带内容**（该处注释写明
 *   「都是生命周期标记，不携带内容 ⇒ 空 text 是正确的保守表示」），
 *   用户**看到的那个工具 chip** 来自完全不同的通道：
 *
 *     sidecar `tool_execution_start/update/end` → `mapEvent` →
 *     `{type:'tool_event', payload:{kind:'tool_call'|'tool_progress'|…, data:{toolName,args,toolCallId,turnId}}}`
 *       → `SessionPanel` 实时 start/update/end → `pushExecStep` / `updateExecStepOutput` / `completeExecStep`
 *       → `ChatBubble` 的 `ExecBlock` 渲染
 *
 *   那条链**每一跳都存在**（sidecar 侧有 `mapEvent.test.ts` 的 G1/G2/G3 钉着）。
 *   ⇒ 「流式 tool chip 未实现」不成立；「需要先定 Pi toolcall 载荷形状」这个前置
 *     也**早已被 plan 039 满足**（`toolCallId` 就是那时候加的）。
 *
 * ── 那真正缺的是什么 ───────────────────────────────────────────────────
 *   ⭐ **sidecar 那一跳有测试、reducer 那一跳有测试，中间 `SessionPanel` 的接线没有。**
 *   这正是本登记能**陈旧半年而无人察觉**的原因 ——
 *   中间那一跳断了，不会有任何一条用例变红。
 *   ⇒ 本文件钉的就是那一跳。
 *
 * ── 为什么用「读源码」而不是渲染测试 ────────────────────────────────────
 *   `SessionPanel/index.tsx` 是 3900+ 行的组件，把 tool 事件灌进去需要整套
 *   agentRouter / Rust 桥 / store 夹具。本仓已有同形态先例
 *   （`thinkingNoConsumer.test.ts` 读源码断言「零调用点」），
 *   而 §11 禁止在无测试保护下做结构性重构 ⇒ 这里选读源码。
 *   ⚠️ 因此**边界必须自证**：切出来的窗口若切错了，下面会恒红或恒绿。
 *   「防空抽」与「窗口自证」两条就是为此存在的。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments as stripComments } from '../../test-utils/stripSourceComments';

// ⚠️ `__dirname` = `src/components/__tests__` ⇒ `../..` = **`src/`**
//   （不是 `packages/web/`）。所以下面两个相对路径**不带** `src/` 前缀。
// ⭐ plan 076 S1.1：核心主程序搬到了 `packages/clawdao/src/server/`
//   （原 `apps/desktop/src-tauri/resources/embedded/agent-server/src/`），
//   它与 `packages/web/src/` 是**叔侄**关系 ⇒ 相对路径要上溯两级。
const SRC_ROOT = path.resolve(__dirname, '../..');
const PANEL_REL = 'components/SessionPanel/index.tsx';
const SLICE_REL = 'store/slices/chatSession.slice.ts';
const RUNTIME_REL = '../../clawdao/src/server/pi-runtime.ts';

function read(rel: string): string {
  return readFileSync(path.join(SRC_ROOT, rel), 'utf8');
}

/**
 * 切出 `SessionPanel` 里那**一段** `tool_event` 分支的源码。
 *
 * ⚠️ 必须切段而不是全文件计数 —— **实测基线**（2026-10-02，非推断）：
 *   全文件 `pushExecStep` 共 **6 处**：`:43`(import) / `:888` / `:1507` /
 *   `:1560` / `:1654` / `:1931`。其中 `:888` 在窗口**之前**，
 *   `:1654` / `:1931` 在窗口**之后**（窗口 = `:1463`~`:1599`）。
 *   ⇒ 「切太宽」的风险是**真实存在**的（切过 `:1654` 就仍含三个 dispatch，
 *     窗口自证查不出来）⇒ 必须另有一条「切得够窄」的断言，见「窄窗自证」。
 */
function toolEventStart(src: string): number {
  // 起点标记实测全文件**恰好 1 处**（`:1463`）⇒ 不会切错分支。
  return src.indexOf("if (eType !== 'tool_event') return;");
}

function toolEventBranch(src: string): string {
  const start = toolEventStart(src);
  if (start < 0) return '';
  // 段的结尾 = 第一个「6 空格缩进的 `});`」，那是 `.on(...)` 处理器的收尾。
  // ⚠️ 段内其余闭合是 **8 空格** 的 `}`（实测；**没有** 10 空格的 `}));`），
  //   所以 6 空格这一行只可能是处理器本身 —— 这一点由下面「窗口自证」实测背书。
  const end = src.slice(start).search(/^ {6}\}\);$/m);
  return end < 0 ? '' : src.slice(start, start + end);
}

/** 字符下标 → 1 起算行号。 */
function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

/** 返回某字面量在 `src` 里的**全部** 1 起算行号。 */
function linesOf(src: string, needle: string): number[] {
  const out: number[] = [];
  let i = -1;
  while ((i = src.indexOf(needle, i + 1)) >= 0) out.push(lineOf(src, i));
  return out;
}

/**
 * 「真的在 dispatch 这个 action」的判据。
 *
 * ⭐⭐ **不要用 `includes(name)`** —— 变异实测：那会让
 *   `dispatch(updateExecStepOutputLegacy(...))` 喂饱 `includes('updateExecStepOutput')`，
 *   改名后判据**全绿**。子串匹配区分不了「用了它」和「有个词长得像它」。
 */
function dispatchCall(action: string): RegExp {
  return new RegExp(`dispatch\\(\\s*${action}\\s*\\(`);
}

/** 「真的在跟这个事件字面量比」——带引号，避免 `..._DISABLED` 这类后缀蒙混。 */
function quotedLiteral(token: string): RegExp {
  return new RegExp(`'${token}'`);
}

describe('Δ255 SessionPanel 的 tool_event → execStep 接线（流式 tool chip 的那一跳）', () => {
  it('⚠️ 防空抽：三个被观察的文件都真的存在', () => {
    for (const rel of [ PANEL_REL, SLICE_REL, RUNTIME_REL ]) {
      expect(statSync(path.join(SRC_ROOT, rel), { throwIfNoEntry: false }),
        `${rel} 不见了 ⇒ 先确认再改这条测试`).toBeTruthy();
    }
  });

  it('⚠️ 窗口自证：切出来的段**同时**含有三个 dispatch（切实了会漏）', () => {
    // 这条是本文件的地基：下面所有断言都建立在这个窗口切对了的前提上。
    // ⚠️ 它只能证伪「切**窄**」；「切**宽**」是另一种失效形态，由下一条「窄窗自证」管。
    const src = read(PANEL_REL);
    const branch = toolEventBranch(src);
    expect(branch.length, '没切到 tool_event 分支 ⇒ 起点标记变了，先确认再改').toBeGreaterThan(500);
    for (const action of [ 'pushExecStep', 'updateExecStepOutput', 'completeExecStep' ]) {
      // ⭐ 必须是 `dispatch(<action>(` 而不是 `includes('<action>')`：
      //   子串匹配下 `updateExecStepOutputLegacy` 会喂饱 `includes('updateExecStepOutput')`
      //   —— 变异 M0 实测：只把 dispatch 目标改名，下面两条**全绿**（判据无牙齿）。
      expect(branch, `窗口里没有 dispatch ${action} —— 窗口切窄了。`
        + `窗口长度 ${branch.length}；三个 dispatch 必须在**同一段**里，`
        + '否则「这一跳还在不在」就测不出来')
        .toMatch(dispatchCall(action));
    }
  });

  it('⚠️ 窄窗自证：窗口**夹在**另外两处 dispatch 之间（切宽了会被 `:1654` 那条路喂饱）', () => {
    // 「切宽」这一面：实测 `:1654` / `:1931` 两处 `pushExecStep` 在窗口之后。
    // 若终点正则失效、窗口一路吃到它们，「三个 dispatch 都在」**依然成立** ——
    // 也就是上一条会绿、而结论已经不成立 ⇒ 必须在**这里**单独钉住窄度。
    // ⭐ 写成「夹在中间」而不是写死行号：源码正常增删不会误报，真切宽了必红。
    const src = read(PANEL_REL);
    const start = toolEventStart(src);
    expect(start, 'tool_event 起点标记不见了').toBeGreaterThanOrEqual(0);
    const startLine = lineOf(src, start);
    const endLine = lineOf(src, start + toolEventBranch(src).length);

    const all = linesOf(src, 'pushExecStep');
    const before = all.filter(l => l < startLine);
    const after = all.filter(l => l > endLine);
    expect(before.length, `窗口之前还应有至少一处 pushExecStep（实测 ${before.length} 处）——`
      + '若为 0，说明这处代码被大改过，本文件的三处 dispatch 位置判据要重新量').toBeGreaterThan(0);
    expect(after.length, `窗口之后还应至少有一处 pushExecStep（实测 ${after.length} 处）——`
      + '**这一条是「切宽了」的护栏**：若窗口吃到了这些点，'
      + '「三个 dispatch 都在」将恒真而失去判别力').toBeGreaterThan(0);
  });

  it('⚠️ 破坏点：start / update / end 三级都要 dispatch（缺一级就不叫「流式」）', () => {
    const branch = toolEventBranch(read(PANEL_REL));
    expect(branch.length, '分支没切到').toBeGreaterThan(500);
    // 三级事件各自的**引号字面量**必须在（缺任意一级 ⇒ 流式退化成一次性）
    // ⭐ 必须连引号一起匹配：`includes('tool_execution_update')` 会被
    //   `'tool_execution_update_DISABLED'` 喂饱 —— 变异 M2 实测全绿（判据无牙齿）。
    for (const ev of [ 'tool_execution_start', 'tool_execution_update', 'tool_execution_end' ]) {
      expect(branch,
        `分支里没有 '${ev}' ⇒ 这一级事件不再被处理，`
        + '「流式」就退化成「收完才显示」—— 那才是本刀要销掉的那个缺口')
        .toMatch(quotedLiteral(ev));
    }
    expect(branch, '没有 dispatch updateExecStepOutput ⇒ 工具的中间进度不再增量上屏')
      .toMatch(dispatchCall('updateExecStepOutput'));
    expect(branch, '没有 dispatch completeExecStep ⇒ 工具结束后 step 永远停在 running')
      .toMatch(dispatchCall('completeExecStep'));
  });

  it('⚠️ callId 必须由 toolExecutionId **派生**（只查字面量会被声明行喂饱）', () => {
    const branch = toolEventBranch(read(PANEL_REL));
    expect(branch.length, '分支没切到').toBeGreaterThan(500);
    // ⭐ 第一版判据写的是 `branch.includes('toolExecutionId')` —— **太弱**：
    //   `:1496` 那行声明 `const toolExecutionId = updatePayload?.toolExecutionId;`
    //   自己就含这个词，所以把下一行改成 `const toolExecutionId = undefined;`
    //   （= 派生被切断、callId 退回 `Date.now()`）判据**仍然绿**。
    // ⇒ 必须钉「**用它的那个三元表达式**」，而不是「提到过它」。
    expect(branch, 'callId 不再由 toolExecutionId 派生 ⇒ 同一工具的 start/update/end 拿到不同 id，'
      + '界面会显示成三个独立的步骤（plan 039 `toolCallId` 正是为解决这个；'
      + '`:1498` 注释原话「without this, Date.now() fallback produces a different callId per event」）'
    ).toMatch(/const callId\s*=\s*toolExecutionId\s*\?/);
    // 反向：兜底必须**存在**（无 toolExecutionId 时仍要有一个稳定 callId）
    expect(branch, '兜底 callId 消失 ⇒ 工具事件缺 toolExecutionId 时会被静默丢弃')
      .toMatch(/const callId\s*=\s*toolExecutionId\s*\?[\s\S]*?:[\s\S]*?_toolCallIds\.get/);
  });

  it('⚠️ 反向对照：那三个 action 在 slice 里**真的存在**（否则 dispatch 指向虚构）', () => {
    const slice = stripComments(read(SLICE_REL));
    for (const action of [ 'pushExecStep', 'updateExecStepOutput', 'completeExecStep' ]) {
      expect(slice.includes(`${action}:`),
        `chatSession.slice 里没有 reducer \`${action}\` ⇒ SessionPanel 的 dispatch 指向虚构，`
        + '本文件的「接线还在」就成了一句空话').toBe(true);
    }
    // 反向对照：侧车那一跳也还在（它有 mapEvent.test.ts，但那条测试不在客户端 CI 里）
    const runtime = stripComments(read(RUNTIME_REL));
    expect(runtime.includes('tool_execution_start'),
      'pi-runtime 里不再处理 tool_execution_start ⇒ 整条链的第一跳断了').toBe(true);
  });
});
