/**
 * services/session-engine/types.ts — v1.0.26
 *
 * SessionEngine 状态类型与事件定义。
 * 每个 SessionEngine 是一个独立状态机，不依赖 Redux。
 */

import type { UserInputEvent } from '../chat/processUserInput';

/** 引擎状态机状态 */
export type EngineStatus = 'idle' | 'sending' | 'streaming' | 'error';

/** 引擎事件 — UI 层通过 onEvent 回调订阅 */
export interface EngineEvent {
  type:
    | 'message:delta'        // 流式输出增量（转发自 UserInputEvent）
    | 'message:complete'     // 消息完整输出
    | 'message:error'        // 消息处理错误
    | 'engine:status-change' // 引擎状态变化
    | 'message:user-sent';   // 用户消息已提交
  sessionId: string;
  payload: unknown;
}

export interface EngineStatusChangePayload {
  previous: EngineStatus;
  current: EngineStatus;
}

export interface MessageCompletePayload {
  messageId: string;
  content: string;
}

export interface MessageErrorPayload {
  messageId: string;
  error: string;
}

/** 引擎配置 */
export interface SessionEngineConfig {
  sessionId: string;
  /** 该会话绑定的 Agent ID 列表（当前活跃 agent） */
  agentIds: string[];
  /** 事件回调 — UI 层使用。不依赖 Redux dispatch */
  onEvent: (event: EngineEvent) => void;
}

/** 引擎快照（用于查询/测试断言） */
export interface SessionEngineState {
  sessionId: string;
  status: EngineStatus;
  /** 当前处理中的消息 ID */
  currentMessageId: string | null;
  /** 自引擎启动以来的消息数量 */
  messageCount: number;
  /** 是否被用户暂停 */
  paused: boolean;
}
