/**
 * `airi_bus_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 4 条命令：
 * `airi_bus_connect` · `airi_bus_disconnect` ·
 * `airi_bus_list_agents` · `airi_bus_send_message`
 *
 * ## ⭐ 这条族此前**从未工作过**（两种形态都坏）
 *
 * Rust 侧**没有** `airi_bus_*` 命令（Rust 只有另一套 `dao_bus`
 * —— 模块/消费者注册表，语义不同）⇒ 桌面端同样找不到实现。
 *
 * ## 契约（前端 `store/slices/unified/daoBusSlice.ts`）
 *
 * ```ts
 * interface BusAgent   { id: string; name: string; status: 'online'|'offline'|'busy'; capabilities?: string[] }
 * interface BusMessage { id: string; from: string; to: string; content: string; timestamp: string }
 * ```
 *
 * ## ⭐ 「总线上的 agent」= **数字员工**
 *
 * 前端这套 bus 的消费者是 `RuntimeMonitor`（运行时监控面板），
 * 它要看的是「有哪些 agent 在线、能派什么活」。
 * ⭐ 而 ClawDao 的 agent 就是 **数字员工**（`employees` 表）⇒
 *   总线上的 agent 列表**直接来自员工表**，而不是另造一份注册表
 *   （否则就会出现「员工改了、总线还显示旧名字」的双源问题）。
 *
 * ## 与 Rust `dao_bus` 的关系
 *
 * Rust 的 `dao_bus` 是**外部总线客户端**（连 `ws://127.0.0.1:18790/ws`，
 * 以 `clawdao-desktop` 身份 announce）。sidecar 这一侧是**本地总线**：
 * 连/断是进程内状态，消息经 sidecar 自己的 `ws-bus` 派发
 * （同一进程内的 pub/sub + 跨标签页 BroadcastChannel）。
 */

import { randomUUID } from 'crypto';

import { listAllEmployees } from './employee';
import { busPublish } from '../ws-bus';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** 前端 `BusAgent`。 */
export interface BusAgent {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'busy';
  capabilities?: string[];
}

/** 前端 `BusMessage`。 */
export interface BusMessage {
  id: string;
  from: string;
  to: string;
  content: string;
  timestamp: string;
}

/** 前端 `airi_bus_send_message` 的 `input`。 */
export interface SendBusMessageInput {
  to: string;
  content: string;
}

/** 总线上消息的 topic（前端可订阅）。 */
export const BUS_MESSAGE_TOPIC = 'bus:message';

/** sidecar 自己在总线上的身份。 */
export const BUS_SELF_ID = 'clawdao-gateway';

/* ------------------------------------------------------------- 连接状态 */

interface BusConnection {
  connected: boolean;
  connectedAt: string | null;
}

const connection: BusConnection = { connected: false, connectedAt: null };

/* ------------------------------------------------------------ 命令实现 */

/**
 * `airi_bus_connect` —— 连上总线。
 *
 * ⭐ 这里连的是 **sidecar 自己托管的本地总线**（进程内状态）——
 *   外部总线 server-runtime（`ws://127.0.0.1:18790/ws`）是**另一个服务**，
 *   浏览器形态下不一定在跑 ⇒ 不把它作为硬依赖。
 */
export function airiBusConnect(): void {
  if (connection.connected) return; // 幂等
  connection.connected = true;
  connection.connectedAt = nowRfc3339();
}

/** `airi_bus_disconnect` —— 断开总线（幂等）。 */
export function airiBusDisconnect(): void {
  connection.connected = false;
  connection.connectedAt = null;
}

/** 总线当前是否已连接（内部用）。 */
export function isBusConnected(): boolean {
  return connection.connected;
}

/** 员工状态 → 总线状态。 */
function toBusStatus(status: string): BusAgent['status'] {
  switch (status) {
    case 'ready':
    case 'idle':
    case 'created':
      return 'online';
    case 'working':
    case 'busy':
    case 'waiting':
      return 'busy';
    default:
      // error / offline / frozen / 未知
      return 'offline';
  }
}

/**
 * `airi_bus_list_agents` —— 列出总线上的 agent（= 数字员工）。
 *
 * ⭐ 总线**没连**时返回**空数组**（语义：没有连接就没有对端）。
 */
export function airiBusListAgents(): BusAgent[] {
  if (!connection.connected) return [];
  return listAllEmployees().map((e) => {
    const caps = Array.isArray(e.capabilities)
      ? (e.capabilities as unknown[]).filter((c): c is string => typeof c === 'string')
      : undefined;
    const agent: BusAgent = {
      id: e.id,
      name: e.name,
      status: toBusStatus(e.status),
    };
    if (caps && caps.length > 0) agent.capabilities = caps;
    return agent;
  });
}

/**
 * `airi_bus_send_message` —— 给某个 agent 发一条消息。
 *
 * ⭐ 消息会**同时**：
 *   ① 派发到 sidecar 的 `ws-bus`（前端/agent 可订阅 `bus:message`）；
 *   ② 作为返回值交给调用方（前端 `sendBusMessage` 直接把它塞进 store）。
 */
export function airiBusSendMessage(args: Record<string, unknown>): BusMessage {
  if (!connection.connected) {
    throw new Error('总线未连接，请先调用 airi_bus_connect');
  }
  const input = (args.input ?? {}) as SendBusMessageInput;
  const to = String(input.to ?? '').trim();
  const content = String(input.content ?? '');
  if (to.length === 0) {
    throw new Error('收件人不能为空');
  }
  if (content.length === 0) {
    throw new Error('消息内容不能为空');
  }
  const message: BusMessage = {
    id: randomUUID(),
    from: BUS_SELF_ID,
    to,
    content,
    timestamp: nowRfc3339(),
  };
  busPublish(BUS_MESSAGE_TOPIC, {
    type: 'bus:message',
    timestamp: message.timestamp,
    payload: message,
  });
  return message;
}

/** 测试用：重置连接状态。 */
export function __resetAgentBusForTests(): void {
  connection.connected = false;
  connection.connectedAt = null;
}
