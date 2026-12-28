/**
 * services/chat/liveEventProjection.ts —— v1.0.33 / fix-44
 *
 * 「实时事件」⇒「消息状态变化」的**唯一翻译层**。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────
 *   fix-44 的诉求是「**实时视图 = 重载视图**」。要做到这件事，光在 hook 里
 *   写几行 dispatch 是不够的 —— 那样：
 *     ① hook 与守卫会**各写一份**规则 ⇒ 规则一漂移，守卫就抓不到；
 *     ② 「同构」这件事**没法断言**（断言要能同时跑两条路径）。
 *   ⇒ 这里把规则做成**纯函数**：
 *       原始帧 → 契约事件（`mapRawEventToCeoSessionEvent`，在 stage 层）
 *                → 效果（`projectLiveEvent`，本文件）
 *                → 消息状态（`applyLiveEffect`，本文件）
 *   ⇒ hook 与守卫**跑的是同一份代码** ⇒ 「同构」可断言。
 *
 * ── 三条规则（与重载路径逐字对齐）+ 一条噪声防线 ────────────────────────
 *   ① `thinking_delta` ⇒ 追加到当前**未收尾**的思考块；
 *   ② `message_end`   ⇒ **收尾**当前思考块（下一段思考另起一块）
 *                        —— 对齐重载路径「一条助手消息 = 一个思考块」；
 *   ③ `message_start` ⇒ **正文重开一段**
 *                        —— 对齐重载路径「一条助手消息 = 一个气泡」。
 *   ④ **空增量 ⇒ 不产生新状态**（v1.0.34 / plan 080）
 *                        —— 侧写在源头已丢掉「空正文 text 事件」，这里再挡一层；
 *                        且必须返回**同一引用**，否则「空帧洪水」依旧会变成
 *                        每帧一次 store 更新 ⇒ React 渲染嵌套超限（#185）。
 *
 * @module services/chat/liveEventProjection
 */
import type { CeoSessionEvent } from '../im/ceoSessionEvents';
import type { ThinkingBlock } from './types';
import {
  appendAssistantText,
  appendThinkingDelta,
  closeThinkingBlock,
} from './liveThinking';

/**
 * 一条实时事件对消息状态的**影响**。
 *
 * ⚠️ 用「效果」而不是「动作」：效果是**数据**（可被守卫直接断言），
 * 动作是**副作用**（要落到 store 上）。两者分开 ⇒ 守卫能纯函数地断言。
 */
export type LiveEventEffect =
  | { kind: 'thinking_delta'; delta: string }
  | { kind: 'thinking_finish' }
  | { kind: 'text_delta'; delta: string }
  | { kind: 'text_reset' }
  | { kind: 'none' };

/**
 * 契约事件 ⇒ 效果。
 *
 * ⚠️ 只认得的事件才产出效果；其余一律 `none`（**不猜**）。
 */
export function projectLiveEvent(evt: CeoSessionEvent): LiveEventEffect {
  switch (evt.type) {
    case 'thinking_delta':
      // ⭐ v1.0.34 / plan 080 —— **空增量 ⇒ 无效果**。
      //   侧写现在会在源头丢掉「空正文 text 事件」（见 `event-noise.ts`），
      //   但这一层仍然要挡住：① 侧写升级前的老进程、② 空 thinking 帧。
      //   「无效果」比「效果是空串」更诚实 —— 下游完全不需要知道它发生过。
      return evt.text.length === 0 ? { kind: 'none' } : { kind: 'thinking_delta', delta: evt.text };
    case 'text_delta':
      return evt.text.length === 0 ? { kind: 'none' } : { kind: 'text_delta', delta: evt.text };
    case 'lifecycle':
      // ⭐⭐ 只有**助手**消息才驱动边界。
      //
      // ⚠️ 为什么必须看角色：Pi SDK 对**工具结果消息**也发
      //   `message_start` / `message_end`（`pi-agent-core` 的
      //   `emitToolResultMessage`）⇒ 不区分的话，**每次工具调用**
      //   都会重开正文 / 收尾思考块 ⇒
      //   ① 工具调用后正文被抹掉；② 思考块数与重载对不上。
      //
      // ⚠️ 角色缺失时**保守不动**（不重开、不收尾）：
      //   抹掉正文的代价（用户的话不见了）远大于串段（回合结束的
      //   `result.reply` 覆盖会兜住）。
      if (evt.phase === 'message_start') {
        return evt.role === 'assistant' ? { kind: 'text_reset' } : { kind: 'none' };
      }
      if (evt.phase === 'message_end') {
        return evt.role === 'assistant' ? { kind: 'thinking_finish' } : { kind: 'none' };
      }
      return { kind: 'none' };
    default:
      return { kind: 'none' };
  }
}

/** 一条消息在「实时」这条路径上的可见状态。 */
export interface LiveMessageState {
  /** 气泡正文。 */
  content: string;
  /** 思考块（与重载路径同一个字段名）。 */
  thinkingBlocks: ThinkingBlock[];
}

/** 空状态（新建消息的起点）。 */
export const EMPTY_LIVE_STATE: LiveMessageState = { content: '', thinkingBlocks: [] };

/**
 * 效果 ⇒ 新状态（纯函数，不改入参）。
 */
export function applyLiveEffect(
  state: LiveMessageState,
  effect: LiveEventEffect,
): LiveMessageState {
  switch (effect.kind) {
    case 'thinking_delta':
      // ⭐ v1.0.34 / plan 080 —— 空增量 **原样返回 `state`**（同一个引用）。
      //
      //   为什么必须是同一引用而不是 `{ ...state }`：调用方（`useCeoChat` 的
      //   `onEvent`）与守卫都用「引用是否变化」判断「要不要 dispatch」⇒
      //   返回新对象等于**制造一次假更新** ⇒ 空帧洪水时依旧是每帧一次
      //   store 更新 ⇒ React 渲染嵌套超限（#185）。这正是 2026-11-01
      //   卡死的放大环节，这里必须把它掐掉。
      if (effect.delta.length === 0) return state;
      return {
        content: state.content,
        thinkingBlocks: appendThinkingDelta(state.thinkingBlocks, effect.delta),
      };
    case 'thinking_finish':
      return {
        content: state.content,
        thinkingBlocks: closeThinkingBlock(state.thinkingBlocks),
      };
    case 'text_delta':
      // ⭐ v1.0.34 / plan 080 —— 同上：空正文增量不产生新状态。
      if (effect.delta.length === 0) return state;
      return {
        content: appendAssistantText(state.content, effect.delta),
        thinkingBlocks: state.thinkingBlocks,
      };
    case 'text_reset':
      // ⭐ 正文重开一段（对齐「一条助手消息 = 一个气泡」）。
      //   ⚠️ 思考块**不清** —— 思考是跨助手消息累积的（重载路径也是）。
      return { content: '', thinkingBlocks: state.thinkingBlocks };
    default:
      return state;
  }
}

/**
 * 把一串契约事件**折叠**成一个消息状态（守卫与测试用）。
 *
 * ⭐ 这就是「实时路径」的完整语义 —— 守卫拿它和重载路径的产物对拍。
 */
export function foldLiveEvents(
  events: readonly CeoSessionEvent[],
  initial: LiveMessageState = EMPTY_LIVE_STATE,
): LiveMessageState {
  let state = initial;
  for (const evt of events) {
    state = applyLiveEffect(state, projectLiveEvent(evt));
  }
  return state;
}
