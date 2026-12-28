/**
 * dispatch-first-gate —— 「**先派工闸**」。
 *
 * ⭐ v1.0.32 / plan 071 —— A7（CEO 先自己干了 26 次）的机制级解法。
 *
 * ## 它做什么
 *
 * CEO 会话里，**本回合还没派过工**时，CEO 自己调「动手类」工具
 * （bash / write / edit）⇒ **拦下**，把「先派工」的指令与**候选名单**回给它。
 * 信息收集类（read / glob / grep / find / ls）**放行**——查记忆/查文件是
 * 派工决策的输入，拦掉只会让决策变瞎（2026-11-30 真机复盘）。
 *
 * ## 为什么必须是机制而不是提示词
 *
 * 真机实测（2026-10-25）：提示词强化试了三版（规则置顶 / 加⭐ / 「别自己扫」）
 * ⇒ CEO 依然先探索了 26 次 ⇒ **模型惯性压不住** ⇒ 只能拦。
 *
 * ## 为什么不会把 CEO 卡死
 *
 * - 同一回合**最多拦 2 次**（`MAX_BLOCKS_PER_TURN`）⇒ 之后放行；
 * - **尝试过**派工就放行（`attempted`，fix-42：不再等「派工成功」）
 *   ⇒ 一次被打断/失败的派工**不会**把 CEO 关在闸门里；
 * - 只对**CEO 会话**生效（`ownerId === 'ceo'`）⇒ 员工会话不受影响；
 * - 拦下时返回的是**一段说明**（不是错误）⇒ 模型会换动作，不会卡住回合。
 *
 * ⭐⭐⭐ fix-42（2026-10-29 真机取证）—— 上面第 2 条原来是
 * 「**派工成功后**闸门永久放行（本回合）」⇒ **这正是死循环的根因**：
 * 一次被打断的派工（用户插话）⇒ 标志永远 false ⇒ 下一回合又被拦
 * ⇒ CEO 被反复告知「请先用 dispatch_to_employee」⇒ **无限派工**（真机连派 3 次）。
 * ⇒ 现在改成「**尝试过**就放行」：**「先派工」是一个动作，不是「派工必须成功」**。
 *
 * ## 与「授权闸」的关系
 *
 * `approval-gate` 拦的是**用户授权**；本闸拦的是**职责边界**（CEO 该派不该自己干）
 * ⇒ 两者独立：本闸先跑（更靠前注册），不与授权闸冲突。
 *
 * @module server/extensions/dispatch-first-gate
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { getDispatchState, countDispatchBlock, countOutputBlock } from './dispatch-state';
// ⭐ A7 判据的度量。
import {
  recordCeoOutputAttempt,
  recordCeoOutputBlocked,
  recordEmployeeOutput,
} from './dispatch-metrics';

/** 本回合最多拦几次（不许把 CEO 卡死）。 */
export const MAX_BLOCKS_PER_TURN = 2;

/**
 * ⭐ 2026-11-30 真机复盘拆分「动手」与「查资料」：
 *
 * 旧集合把 read/glob/grep/find/ls 也拦了 ⇒ CEO 想先查一眼记忆/技能文件
 * 再决定派给谁，被连拦三次后只能盲派（派工决策缺信息）。
 * **查资料是决策输入，不是产出** ⇒ 信息类工具放行；真正要拦的是
 * 「自己动手产出」——执行类（bash）与写文件类（write/edit）。
 */
export const SELF_WORK_TOOLS: ReadonlySet<string> = new Set([
  'bash',
  'write',
  'edit',
]);

/** 信息收集类工具——**派工前也放行**（CEO 需要它们做完整的派工决策）。 */
export const INFO_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'glob',
  'grep',
  'find',
  'ls',
]);

/**
 * ⭐⭐ **要不要记一次「CEO 产出尝试」**（纯函数 ⇒ 可单测 ⇒ 可做 ABAB 变异）。
 *
 * ⚠️⚠️ 这里必须**与「是否被拦」无关**：CEO 调 write/edit 就该记一次尝试。
 * 旧实现只在「被拦分支」里记 ⇒ 超过拦截上限后放行的那几次**没记**
 * ⇒ CEO 实际产出了却判 PASS（**假 PASS**，2026-10-25 审计抓到）。
 */
export function shouldCountCeoOutput(toolName: string, isCeo: boolean): boolean {
  return isCeo && (toolName === 'write' || toolName === 'edit');
}

/**
 * ⭐ 派工**之后**不许 CEO 再自己产出的工具（只拦「产出类」，放行「查看类」）。
 *
 * ⚠️ 为什么只拦 write/edit，不拦 read/bash：
 * - CEO 派完工**还要验收**（读产出、跑个检查）⇒ 拦掉 read/bash 会让它没法验收；
 * - 而「派了工又自己写一份交付物」= **重复劳动**（既浪费 token 又让交付物有两个来源）
 *   ⇒ 这才是要治的。
 */
export const OUTPUT_TOOLS: ReadonlySet<string> = new Set(['write', 'edit']);

/**
 * ⭐ 纯函数：这一跳要不要拦。
 *
 * 抽出成纯函数 ⇒ 可单测、可做 ABAB 变异（plan 071 §6 的量具自证要求）。
 *
 * ⭐⭐⭐ fix-42 —— 放行判据从「**派工成功**」改成「**尝试过派工**」
 * （`attempted`，而不是 `dispatched`）。
 *
 * ⚠️⚠️⚠️ **为什么必须改**（真机死循环，2026-10-29 10:00~10:22）：
 *
 * 旧判据 `dispatched` **只在派工成功返回时**才置位。
 * ⇒ 一次被打断的派工（用户插话 / 目标忙 / 中止）⇒ 标志永远 false
 * ⇒ **下一回合 CEO 的任何 read/bash 又被拦** ⇒ 闸门回给它的措辞是
 * 「请先用 dispatch_to_employee 把任务派给合适的员工」
 * ⇒ CEO 遵命再派 ⇒ 再被打断 ⇒ **无限派工**（真机连派 3 次，用户截图反馈）。
 *
 * ⇒ 现在判据是 `attempted`（**工具被调用过就算**）：
 * **「先派工」是一个动作，不是「派工必须成功」** ——
 * CEO 试过了就尽到义务，闸门不许再把它逼进死循环。
 *
 * ⚠️ 「产出收权」闸（派工后不许 CEO 自己 write/edit）**仍然用 `dispatched`**
 * （必须真的派成功才收权）—— 两个标志的分工见 `dispatch-state.ts` 的表。
 */
export function shouldBlockSelfWork(opts: {
  isCeoSession: boolean;
  toolName: string;
  /** ⭐ fix-42：**尝试过**派工（不是「派工成功」）。 */
  attempted: boolean;
  blocks: number;
}): { block: boolean; reason?: string } {
  if (!opts.isCeoSession) return { block: false };
  if (opts.attempted) return { block: false };
  if (opts.blocks >= MAX_BLOCKS_PER_TURN) return { block: false };
  if (!SELF_WORK_TOOLS.has(opts.toolName)) return { block: false };
  return {
    block: true,
    reason:
      '先派工再动手：组织里有员工可以接这个活（名单见你提示词里的「组织结构」）。\n' +
      '查资料类操作（read/grep/查记忆/搜索）你可以自己做——那是派工决策的输入；\n' +
      '但执行与产出（跑命令、写文件）请先用 dispatch_to_employee 派给合适的员工' +
      '（把用户原话原样转过去即可，员工会在自己的工作目录里自己看）；\n' +
      '确实没有任何员工能接，就直接说明原因，不要自己先干一遍。',
  };
}

/**
 * ⭐ 派工**之后**的「产出收权」：CEO 不许再自己写交付物。
 *
 * ⚠️ 只拦 `write` / `edit`（**产出类**），**放行** `read` / `bash`（**查看/验收类**）
 * ⇒ CEO 仍能验收员工的结果，但**不会产出第二份交付物**。
 *
 * ⚠️ 逃生舱：CEO 若确实要自己动手（比如用户明确说「你自己做」），
 *   它可以**再派一次工给自己之外的员工**、或在本轮用 `ask_user_question`
 *   问用户 ⇒ 判据层面我们**不拦**（避免把 CEO 卡死）。
 */
export function shouldBlockOutputAfterDispatch(opts: {
  isCeoSession: boolean;
  toolName: string;
  dispatched: boolean;
  outputBlocks: number;
}): { block: boolean; reason?: string } {
  if (!opts.isCeoSession) return { block: false };
  if (!opts.dispatched) return { block: false };
  if (!OUTPUT_TOOLS.has(opts.toolName)) return { block: false };
  if (opts.outputBlocks >= MAX_OUTPUT_BLOCKS_AFTER_DISPATCH) return { block: false };
  return {
    block: true,
    reason:
      '这个任务已经派给员工了，**产出由员工负责**（避免同一件事做两遍、也避免交付物有两个来源）。\n' +
      '你现在该做的是：看员工的回话 → 验收 → 向用户汇报。\n' +
      '若确实需要你自己动手（例如用户明确要求），请先向用户说明原因再继续。',
  };
}

/** 派工后最多拦几次「产出类」工具（不许把 CEO 卡死）。 */
export const MAX_OUTPUT_BLOCKS_AFTER_DISPATCH = 3;

/**
 * per-session 工厂（与 `approval-gate` 同理：`ToolCallEvent` 不带 session 标识
 * ⇒ 扩展必须自己知道属于哪个 session）。
 */
export function createDispatchFirstGateExtension(
  sessionKey: string,
  isCeoSession: () => boolean,
): (pi: ExtensionAPI) => void {
  return function dispatchFirstGateExtension(pi: ExtensionAPI) {
    pi.on('tool_call', async (event) => {
      const toolName = String(event?.toolName ?? '');
      const state = getDispatchState(sessionKey);
      const isCeo = isCeoSession();
      const isOutputTool = toolName === 'write' || toolName === 'edit';
      // ⭐⭐ A7 度量（2026-10-25 修「假 PASS」漏洞）：
      //   CEO 调 write/edit ⇒ **无论是否被拦**都要记 attempt。
      //   旧写法只在「被拦分支」里记 ⇒ 超过 MAX_OUTPUT_BLOCKS_AFTER_DISPATCH
      //   放行的那几次**没记** ⇒ CEO 实际产出了却判 PASS（假 PASS）。
      if (shouldCountCeoOutput(toolName, isCeo)) {
        recordCeoOutputAttempt(sessionKey);
      }
      // ⭐ A7 度量：员工侧的产出（write/edit）= 「交付物来自员工」的证据。
      if (!isCeo && isOutputTool) {
        recordEmployeeOutput(sessionKey);
      }
      // ① 派工**后**：不许 CEO 再自己产出（只拦 write/edit，放行 read/bash 验收）
      const outputDecision = shouldBlockOutputAfterDispatch({
        isCeoSession: isCeo,
        toolName,
        dispatched: state.dispatched,
        outputBlocks: state.outputBlocks,
      });
      if (outputDecision.block) {
        countOutputBlock(sessionKey);
        recordCeoOutputBlocked(sessionKey);
        console.log(
          `[dispatch-first-gate] ${sessionKey}: blocked output "${toolName}" ` +
            `（已派工，产出归员工）`,
        );
        return { block: true, reason: outputDecision.reason };
      }
      // ② 派工**前**：不许 CEO 先自己干一遍
      //   ⭐ fix-42：判据是「**尝试过**派工」（`attempted`）而不是「派工成功」
      //   ⇒ 一次被打断/失败的派工**不会**把 CEO 永久关在闸门里（真机死循环根因）。
      const decision = shouldBlockSelfWork({
        isCeoSession: isCeo,
        toolName,
        attempted: state.attempted,
        blocks: state.blocks,
      });
      if (!decision.block) return;
      countDispatchBlock(sessionKey);
      // ⭐ A7 度量修正（2026-10-26 审计）：**派工前**被闸门拦下的 write/edit
      //   也要记 blocked ⇒ 否则 attempts > blocked ⇒ CEO 明明没产出却被判 FAIL
      //   （假阴性方向，虽保守但会误报）。
      if (shouldCountCeoOutput(toolName, isCeo)) {
        recordCeoOutputBlocked(sessionKey);
      }
      console.log(
        `[dispatch-first-gate] ${sessionKey}: blocked "${toolName}" ` +
          `（本回合第 ${state.blocks + 1} 次，CEO 尚未尝试派工）`,
      );
      return { block: true, reason: decision.reason };
    });
  };
}

export default createDispatchFirstGateExtension;
