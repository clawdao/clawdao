/**
 * airi-outbound-bridge.ts — 把 agent-server 的**出站 IM 事件**桥到 AIRI 18790。
 *
 * ## 为什么需要它（plan 098 §1 R1-a）
 *
 * plan 076 把 `send_module_event` 迁到 sidecar 之后，Tauri 形态下
 * `invoke('send_module_event')` 会走 HTTP 到 agent-server，落到
 * `ws-bus.ts` 的**进程内** BroadcastChannel；而 IM gateway sidecar
 * 连的是 `ws://127.0.0.1:18790/ws`（`@proj-airi/server-runtime`）。
 * 两边不是同一个总线 ⇒ IM 回信永远到不了 sidecar（「能收不能回」）。
 *
 * 本模块只做一件事：把**真正需要跨进程**的两类出站 IM 事件转发到 18790。
 *
 * ## 设计约束
 *
 * - **白名单**：只转发 `output:gen-ai:chat:message` / `output:gen-ai:chat:stream`。
 *   其它事件留在本地总线，避免把进程内事件广播给所有外部模块。
 * - **尽力而为**：18790 没起来 / 断线 / 没有 WebSocket 实现 ⇒ 只记日志，
 *   **不抛**、不影响 `busPublish`（本地消费者照常工作）。
 * - **懒连接**：`enableAiriOutboundBridge()` 只置开关；第一次真的有 IM 出站
 *   才建立连接。不用 IM 的用户不会多一条常驻 WebSocket。
 * - **可测**：socket 构造器可注入，`__resetAiriBridgeForTests()` 清理。
 */

import { logger } from './logger';

/** 需要桥到 AIRI 的出站事件类型（唯一白名单）。 */
export const AIRI_BRIDGED_EVENT_TYPES = [
  'output:gen-ai:chat:message',
  'output:gen-ai:chat:stream',
] as const;

export type AiriBridgedEventType = (typeof AIRI_BRIDGED_EVENT_TYPES)[number];

export function isAiriBridgedEventType(type: string): type is AiriBridgedEventType {
  return (AIRI_BRIDGED_EVENT_TYPES as readonly string[]).includes(type);
}

/** 最小 socket 契约 —— 同时兼容 Bun / Node 的全局 WebSocket。 */
export interface AiriSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (ev: unknown) => void): void;
}

export type AiriSocketCtor = new (url: string) => AiriSocketLike;

const SOCKET_OPEN = 1;
const MAX_QUEUE = 200;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

function defaultAiriUrl(): string {
  return process.env.CLAWDAO_AIRI_URL ?? 'ws://127.0.0.1:18790/ws';
}

let enabled = false;
let socket: AiriSocketLike | null = null;
let socketOpen = false;
let connecting = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let warnedNoSocket = false;
let socketCtorOverride: AiriSocketCtor | null = null;
let moduleName = 'clawdao-agent-server';

const queue: string[] = [];

/** 打开桥开关（由 launcher 调用）。只置位，不建连接。 */
export function enableAiriOutboundBridge(): void {
  enabled = true;
}

/** 测试用：换一个假的 socket 构造器。 */
export function __setAiriSocketCtorForTests(ctor: AiriSocketCtor | null): void {
  socketCtorOverride = ctor;
}

/** 测试用：改 announce 的模块名。 */
export function __setAiriModuleNameForTests(name: string): void {
  moduleName = name;
}

/** 测试用：完整复位（关 socket / 清队列 / 关开关）。 */
export function __resetAiriBridgeForTests(): void {
  enabled = false;
  socketOpen = false;
  connecting = false;
  warnedNoSocket = false;
  reconnectDelay = RECONNECT_MIN_MS;
  socketCtorOverride = null;
  moduleName = 'clawdao-agent-server';
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {
      // ignore
    }
    socket = null;
  }
  queue.length = 0;
}

function getSocketCtor(): AiriSocketCtor | null {
  if (socketCtorOverride) return socketCtorOverride;
  const ctor = (globalThis as { WebSocket?: AiriSocketCtor }).WebSocket;
  return typeof ctor === 'function' ? ctor : null;
}

function enqueue(payload: string): void {
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push(payload);
}

function flush(): void {
  if (!socket || !socketOpen || socket.readyState !== SOCKET_OPEN) return;
  while (queue.length > 0) {
    const payload = queue[0];
    try {
      socket.send(payload);
      queue.shift();
    } catch (err) {
      logger.warn({ err }, '[airi-bridge] send failed; will reconnect');
      closeAndReconnect();
      return;
    }
  }
}

function announce(ws: AiriSocketLike): void {
  const event = {
    type: 'module:announce',
    data: {
      name: moduleName,
      description: 'ClawDao agent-server (outbound IM bridge)',
      identity: {
        id: moduleName,
        kind: 'plugin',
        plugin: { id: moduleName, version: '1.0.0' },
      },
      events: [...AIRI_BRIDGED_EVENT_TYPES],
    },
  };
  try {
    ws.send(JSON.stringify(event));
  } catch (err) {
    logger.warn({ err }, '[airi-bridge] announce failed');
  }
}

function scheduleReconnect(): void {
  if (!enabled || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureSocket();
  }, delay);
}

function closeAndReconnect(): void {
  const ws = socket;
  socket = null;
  socketOpen = false;
  connecting = false;
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  scheduleReconnect();
}

function ensureSocket(): void {
  if (!enabled || socket || connecting) return;
  const Ctor = getSocketCtor();
  if (!Ctor) {
    if (!warnedNoSocket) {
      warnedNoSocket = true;
      logger.warn('[airi-bridge] no WebSocket implementation; IM outbound bridge disabled');
    }
    return;
  }

  connecting = true;
  let ws: AiriSocketLike;
  try {
    ws = new Ctor(defaultAiriUrl());
  } catch (err) {
    connecting = false;
    logger.warn({ err }, '[airi-bridge] connect failed');
    scheduleReconnect();
    return;
  }

  socket = ws;

  ws.addEventListener('open', () => {
    if (socket !== ws) return;
    socketOpen = true;
    connecting = false;
    reconnectDelay = RECONNECT_MIN_MS;
    logger.info('[airi-bridge] connected to AIRI module bus');
    announce(ws);
    flush();
  });

  ws.addEventListener('close', () => {
    if (socket !== ws) return;
    socket = null;
    socketOpen = false;
    connecting = false;
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    if (socket !== ws) return;
    logger.warn('[airi-bridge] socket error; scheduling reconnect');
    closeAndReconnect();
  });
}

/**
 * 把一条 IM 出站事件推到 AIRI 总线。
 *
 * @returns `true` 表示事件属于白名单并已入队（不保证已送达）；
 *          `false` 表示桥未启用或事件类型不在白名单。
 */
export function publishOutboundToAiri(type: string, data: unknown): boolean {
  if (!enabled || !isAiriBridgedEventType(type)) return false;
  enqueue(JSON.stringify({ type, data }));
  ensureSocket();
  flush();
  return true;
}
