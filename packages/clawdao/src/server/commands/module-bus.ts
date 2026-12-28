/**
 * `dao_bus` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 6 条命令：
 * `get_module_bus_status` · `module_bus_reconnect` · `get_bus_health` ·
 * `send_module_event` · `register_module_consumer` · `get_registered_modules`
 *
 * ## 契约逐字对齐 Rust `commands/bus.rs` + `dao_bus.rs`
 *
 * ⭐ `BusState` / `BusHealth` / `ModuleInfo` 都带
 *   `#[serde(rename_all = "camelCase")]` ⇒ 字段是 **camelCase**
 *   （`moduleName` / `reconnectAttempts` / `lastHeartbeatAt` /
 *   `possibleEvents` / `announcedAt`）。
 *   ⭐ 这条是**守卫抓出来的**：第一版我按「struct 没带 rename_all」写成了
 *   snake_case ⇒ `command-arg-contract.test.ts` 的「响应形状」守卫报红
 *   ⇒ 核对 Rust 源码才发现 derive 上方那行属性。
 * ⭐ 命令参数是 **camelCase**（Tauri v2 的规则）：
 *   `send_module_event` 的 `event_type` ⇒ **`eventType`**；
 *   `register_module_consumer` 的 `event` / `mode` / `group` 同名。
 *
 * ## ⭐ 与 Rust 版的差异（**已登记 plan 076 §3.6**）
 *
 * Rust 的 `DaoModuleBus` 是**外部总线客户端**：连 `ws://127.0.0.1:18790/ws`
 * （总线 server-runtime），以 `clawdao-desktop` 身份 announce，
 * 并维护「其它模块 announce 过来」的模块表。
 *
 * sidecar 这一侧是**本地模块总线**：
 * - 连接状态是进程内状态（本地总线始终在）；
 * - 「模块」= **数字员工**（与 `airi_bus_*` 同一份来源，不另造注册表）；
 * - 事件经 sidecar 自己的 `ws-bus` 派发（进程内 pub/sub + 跨标签页广播）。
 *
 * ⭐ 外部总线 server-runtime 是**另一个服务**，浏览器形态下不一定在跑
 *   ⇒ 不把它作为硬依赖。
 */

import { listAllEmployees } from './employee';
import { busPublish } from '../ws-bus';
import { publishOutboundToAiri } from '../airi-outbound-bridge';
import { getGatewayEndpoint } from '../gateway-endpoint';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** Rust `BusState`（snake_case）。 */
export interface BusState {
  connected: boolean;
  announced: boolean;
  url: string;
  moduleName: string;
  error: string | null;
  reconnecting: boolean;
  reconnectAttempts: number;
  lastHeartbeatAt: string | null;
}

/** Rust `BusHealth`（snake_case）。 */
export interface BusHealth {
  connected: boolean;
  announced: boolean;
  reconnecting: boolean;
  reconnectAttempts: number;
  lastHeartbeatAt: string | null;
  moduleName: string;
  error: string | null;
}

/** Rust `ModuleInfo`（snake_case）。 */
export interface ModuleInfo {
  name: string;
  identity: unknown;
  possibleEvents: string[];
  announcedAt: string;
}

/** Rust `DaoEvent`（camelCase，但 `event_type` 显式 rename 成 `type`）。 */
export interface DaoEvent {
  type: string;
  data: unknown;
  metadata?: unknown;
  route?: unknown;
}

/** sidecar 自己在总线上的身份。 */
const MODULE_NAME = 'clawdao-gateway';

/** Rust `PUBLISHED_EVENT_TYPES`。 */
const PUBLISHED_EVENT_TYPES: readonly string[] = ['output:gen-ai:chat:message'];

/** 一条消费者注册（照搬 Rust `ConsumerReg`）。 */
interface ConsumerReg {
  event: string;
  mode: string;
  group: string | null;
}

/* ------------------------------------------------------------- 内部状态 */

/** 本地总线状态。 */
const state: BusState = {
  connected: true,
  announced: true,
  url: 'local://in-process',
  moduleName: MODULE_NAME,
  error: null,
  reconnecting: false,
  reconnectAttempts: 0,
  lastHeartbeatAt: nowRfc3339(),
};

/** 已注册的消费者（照搬 Rust 的 `consumer_cache`）。 */
const consumers: ConsumerReg[] = [];

/* ------------------------------------------------------------ 命令实现 */

/** `get_module_bus_status` —— 总线状态。 */
export function getModuleBusStatus(): BusState {
  return { ...state };
}

/**
 * `module_bus_reconnect` —— 重连总线。
 *
 * ⭐ 本地总线**没有外部连接** ⇒ 「重连」= 重新 announce 自己 + 清错误。
 *   （照搬 Rust 的语义：重连后消费者注册会被**恢复**。）
 */
export function moduleBusReconnect(): BusState {
  state.reconnecting = true;
  state.connected = true;
  state.announced = true;
  state.reconnecting = false;
  state.reconnectAttempts = 0;
  state.error = null;
  state.lastHeartbeatAt = nowRfc3339();
  // ⭐ 重连后**恢复消费者注册**（Rust `dao_bus.rs:555-563` 的既有语义）
  for (const reg of consumers) {
    busPublish('bus:consumer:register', {
      type: 'module:consumer:register',
      timestamp: nowRfc3339(),
      payload: { event: reg.event, mode: reg.mode, group: reg.group },
    });
  }
  return { ...state };
}

/** `get_bus_health` —— 总线健康。 */
export function getBusHealth(): BusHealth {
  return {
    connected: state.connected,
    announced: state.announced,
    reconnecting: state.reconnecting,
    reconnectAttempts: state.reconnectAttempts,
    lastHeartbeatAt: state.lastHeartbeatAt,
    moduleName: state.moduleName,
    error: state.error,
  };
}

/**
 * `send_module_event` —— 往总线上发一个事件。
 *
 * ⭐ 事件类型为空 ⇒ 报错（Rust 的 `DaoEvent.event_type` 是必填 String）。
 */
export function sendModuleEvent(args: Record<string, unknown>): void {
  const eventType = String(args.eventType ?? '').trim();
  if (eventType.length === 0) {
    throw new Error('eventType 不能为空');
  }
  const event: DaoEvent = {
    type: eventType,
    data: args.data ?? {},
  };
  busPublish('bus:module:event', {
    type: eventType,
    timestamp: nowRfc3339(),
    payload: event,
  });
  // ⭐ plan 098 W1 —— 出站 IM 事件还要跨进程到 18790 总线（IM gateway
  //   sidecar 监听那里）。本地 `busPublish` 只覆盖 agent-server 进程内
  //   消费者 ⇒ 不桥的话飞书/钉钉永远收不到回复。
  //   白名单在空气桥模块里，这里无条件调用（非 IM 事件会被直接忽略）。
  publishOutboundToAiri(eventType, event.data);
}

/**
 * `register_module_consumer` —— 注册一个事件消费者。
 *
 * ⭐ 语义照搬 Rust `dao_bus.rs::register_consumer`：
 *   先写进 `consumer_cache`（**重连后要能恢复**），再广播注册事件。
 */
export function registerModuleConsumer(args: Record<string, unknown>): void {
  const event = String(args.event ?? '').trim();
  if (event.length === 0) {
    throw new Error('event 不能为空');
  }
  const mode = String(args.mode ?? '').trim();
  if (mode.length === 0) {
    throw new Error('mode 不能为空');
  }
  const group = args.group === undefined || args.group === null ? null : String(args.group);
  consumers.push({ event, mode, group });
  busPublish('bus:consumer:register', {
    type: 'module:consumer:register',
    timestamp: nowRfc3339(),
    payload: { event, mode, group },
  });
}

/**
 * `get_registered_modules` —— 列出总线上的模块。
 *
 * ⭐ 模块 = **数字员工** + sidecar 自己（与 `airi_bus_*` 同一份来源）。
 */
export function getRegisteredModules(): ModuleInfo[] {
  const gw = getGatewayEndpoint();
  const out: ModuleInfo[] = [
    {
      name: MODULE_NAME,
      identity: { id: MODULE_NAME, kind: 'plugin' },
      possibleEvents: [...PUBLISHED_EVENT_TYPES],
      announcedAt: state.lastHeartbeatAt ?? nowRfc3339(),
    },
  ];
  for (const e of listAllEmployees()) {
    out.push({
      name: e.name,
      identity: { id: e.id, kind: 'employee', orgId: e.orgId },
      possibleEvents: [...PUBLISHED_EVENT_TYPES],
      announcedAt: e.createdAt,
    });
  }
  return out;
}

/** 测试用：重置总线状态。 */
export function __resetModuleBusForTests(): void {
  consumers.length = 0;
  state.connected = true;
  state.announced = true;
  state.error = null;
  state.reconnecting = false;
  state.reconnectAttempts = 0;
  state.lastHeartbeatAt = nowRfc3339();
}
