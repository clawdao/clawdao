/**
 * computerUseBridge.ts —— 桌面端对 computer-use 请求的应答（plan 197 §19 B 线）
 *
 * ## 为什么需要它
 *
 * sidecar **不能**直接调 Rust（5292 是 toolbox，Rust 侧没有 `/tauri/` 路由 ——
 * `extensions/desktop-command.ts` 文件头记着这条教训）。所以：
 *
 *   1. sidecar `requestDesktopCommand(sessionKey, 'computer-use-request', { op, … })`
 *   2. 本桥接收到 → `invoke('computer_use_*')`（Rust 原生层）
 *   3. `POST /api/desktop-command/result` 把结果回填给 sidecar
 *
 * 与 `createEmployeeBridge` / `memoryAddBridge` 完全同构。
 *
 * ## 幂等
 *
 * bus 的每一帧都可能是 SSE `?since=` 重放的 ⇒ 按 `callId` 去重，
 * 重复投递直接忽略（**注入输入绝不能因为重放而执行两次**）。
 */

import { invoke } from '../tauri';
// ⭐ 回填走**独立连接池**（原生 IPC）—— 渲染进程的 fetch 池会被 SSE 长连接占满，
//   见 createEmployeeBridge.tsx 文件头的真机事故。
import { postSidecarJson } from '../http/sidecarPost';
import { COMPUTER_USE_REQUEST_KIND } from '@clawdao/clawdao/shared/desktop-command-kinds';

export interface ComputerUseEvent {
  callId: string;
  sessionKey: string;
  /** `capabilities` / `screen_capture` / `ui_tree` / `pointer` / `keyboard` / `sample_region` */
  op: string;
  maxEdge?: number;
  maxNodes?: number;
  action?: string;
  x?: number;
  y?: number;
  dy?: number;
  text?: string;
  combo?: string;
}

type Handler = (evt: ComputerUseEvent) => Promise<unknown>;

/**
 * op → Tauri 命令（**唯一**映射表）。
 *
 * ⚠️ 桌面端 Rust 命令的入参统一包在 `req` 里（见 `src/computer_use/mod.rs`）。
 */
const OP_HANDLERS: Record<string, Handler> = {
  capabilities: async () => invoke('computer_use_capabilities'),
  screen_capture: async (evt) =>
    invoke('computer_use_screen_capture', { req: { maxEdge: evt.maxEdge ?? null } }),
  ui_tree: async (evt) => invoke('computer_use_ui_tree', { req: { maxNodes: evt.maxNodes ?? null } }),
  pointer: async (evt) =>
    invoke('computer_use_pointer', {
      req: { action: evt.action ?? '', x: evt.x ?? -1, y: evt.y ?? -1, dy: evt.dy ?? null },
    }),
  keyboard: async (evt) =>
    invoke('computer_use_keyboard', {
      req: { action: evt.action ?? '', text: evt.text ?? null, combo: evt.combo ?? null },
    }),
  sample_region: async (evt) =>
    invoke('computer_use_sample_region', { req: { x: evt.x ?? -1, y: evt.y ?? -1 } }),
};

/** 幂等表（有界，避免长会话无限增长）。 */
const handledCallIds = new Set<string>();
const MAX_HANDLED = 500;

/** 测试用：当前记住的 callId 数量。 */
export function handledComputerUseCount(): number {
  return handledCallIds.size;
}

/** 测试用：清空幂等表。 */
export function __resetComputerUseBridge(): void {
  handledCallIds.clear();
}

async function submitResult(
  callId: string,
  result: { ok: boolean; data?: string; error?: string },
): Promise<void> {
  try {
    const res = await postSidecarJson('/api/desktop-command/result', { callId, result });
    if (!res.ok) {
      console.warn(`[computerUseBridge] 回填失败 HTTP ${res.status}（callId=${callId}）`);
    }
  } catch (err) {
    console.warn('[computerUseBridge] 回填请求异常:', err);
  }
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * 处理一次 computer-use 请求。
 *
 * ⚠️ 载荷不合法 ⇒ **如实回填失败**（而不是静默丢弃）：sidecar 在等这条回执，
 * 静默丢弃会让它一直等到超时。
 */
export async function handleComputerUseEvent(payload: unknown): Promise<void> {
  const raw = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const callId = typeof raw.callId === 'string' ? raw.callId : '';
  if (!callId) {
    console.warn('[computerUseBridge] 事件缺 callId，丢弃');
    return;
  }
  if (handledCallIds.has(callId)) return;
  handledCallIds.add(callId);
  while (handledCallIds.size > MAX_HANDLED) {
    const oldest = handledCallIds.values().next().value;
    if (oldest === undefined) break;
    handledCallIds.delete(oldest);
  }

  const evt: ComputerUseEvent = {
    callId,
    sessionKey: typeof raw.sessionKey === 'string' ? raw.sessionKey : '',
    op: typeof raw.op === 'string' ? raw.op : '',
    maxEdge: asNumber(raw.maxEdge),
    maxNodes: asNumber(raw.maxNodes),
    action: typeof raw.action === 'string' ? raw.action : undefined,
    x: asNumber(raw.x),
    y: asNumber(raw.y),
    dy: asNumber(raw.dy),
    text: typeof raw.text === 'string' ? raw.text : undefined,
    combo: typeof raw.combo === 'string' ? raw.combo : undefined,
  };

  const handler = OP_HANDLERS[evt.op];
  if (!handler) {
    await submitResult(callId, { ok: false, error: `未知的 computer-use 操作：${evt.op || '(空)'}` });
    return;
  }

  try {
    const data = await handler(evt);
    await submitResult(callId, { ok: true, data: JSON.stringify(data ?? null) });
  } catch (err) {
    await submitResult(callId, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** 总线事件名（供 `agent-server-bus-events.ts` 分发）。 */
export const COMPUTER_USE_KIND = COMPUTER_USE_REQUEST_KIND;
