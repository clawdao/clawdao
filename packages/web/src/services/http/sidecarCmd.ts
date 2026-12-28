/**
 * sidecarCmd.ts —— v1.0.36 / plan 135：**桌面形态走原生 IPC 执行一条 sidecar 命令**。
 *
 * ## 为什么需要这个模块（真机 2026-11-20 的根因）
 *
 *   桌面端（右栏「空间」）的目录树靠 `invoke('list_directory')` 取目录 ⇒
 *   该命令**在 sidecar 注册表里** ⇒ 桌面端走**渲染进程的 `fetch`**
 *   ⇒ 与 SSE 长连接**共用 WKWebView 每主机 6 条连接池**
 *   ⇒ 6 个 session topic 的 SSE 常驻流把池占满
 *   ⇒ 之后的 `fetch` **排队等一个永不到来的 socket**
 *   ⇒ Promise 永不 settle ⇒ 目录树**永远转圈、零报错**。
 *
 *   ⇒ 本模块改走 **Rust 原生 IPC**（`gateway_cmd`）⇒ Rust 用**自己独立的
 *     连接池** ⇒ 渲染进程的池被占满也照样通。
 *
 * ## 为什么这里**不 import** `services/tauri.ts`
 *
 *   `tauri.ts` 要 import 本模块（路由改道）⇒ 本模块再 import `tauri.ts`
 *   ⇒ **循环依赖**。
 *   ⇒ 原生出口与回落通道由调用方**注入**（`NativeIpcBridge`）⇒ 本模块零依赖。
 *
 * ## ⭐ 失败**绝不重复执行**
 *
 *   sidecar 已经执行过、只是回了个错误状态 ⇒ 若再回落 fetch 跑一遍
 *   ⇒ 写文件 / 落盘 / 删目录**会执行两次**。
 *   ⇒ 只有「**IPC 命令本身不存在**」（老桌面端 / dev 形态）才回落 ——
 *     那种情况下请求**从未到达 sidecar** ⇒ 回落是安全的。
 *
 * ## 与 `sidecarPost.ts` 的分工
 *
 * | 模块 | 落点 | 用途 |
 * |---|---|---|
 * | `sidecarPost.ts` | `/api/<rest>` | plan 082 的 4 条**阻塞型决策路径**（审批 / 取消 / 回填 / 回答） |
 * | **本模块** | `/api/tauri/<cmd>` | plan 135 的 **fs 命令族 + 宿主信息族**（列目录 / 读写文件 / 搜文件 / 取根目录 …） |
 */

import { withTimeout } from './sidecarTimeout';

/** IPC 通道的命令上限（与 `sidecarPost.ts` 同量级：都是短请求）。 */
export const NATIVE_IPC_COMMAND_TIMEOUT_MS = 20_000;

/** Rust 侧 `gateway_cmd` 的返回信封（与 `gateway_post` **同形**）。 */
export interface NativeIpcEnvelope {
  status?: number;
  body?: string;
}

/** 一次原生 IPC 调用的结果（**不抛业务错误**，由调用方归一）。 */
export type NativeIpcOutcome =
  /** sidecar 正常返回。 */
  | { kind: 'ok'; value: unknown }
  /** sidecar 说「这条命令需要 Tauri 原生运行时」⇒ 前端据此条件隐藏 UI。 */
  | { kind: 'native-unavailable'; message: string }
  /** 真错误（HTTP 非 2xx / IPC 失败 / 回执不合法）。 */
  | { kind: 'error'; message: string; status: number };

/** 注入的通道（原生态 + 回落态）。 */
export interface NativeIpcBridge {
  /** 原生 IPC 出口（绕开前端路由表）。 */
  nativeInvoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  /** IPC **不可用**时的回落通道（老桌面端 / dev 形态）。 */
  fallback: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/**
 * ⭐ Tauri 对**未注册命令**的报错文案
 * （tauri 2.x `src/webview/mod.rs`：`format!("Command {command} not found")`）
 * ⇒ **只有它**才允许回落（那种情况下请求从未到达 sidecar）。
 *
 * ⚠️ 注意中间隔着命令名（"Command gateway_cmd not found"）⇒ 不能写成
 *   `/command not found/`（那匹配不上）⇒ 用「command … not found」的宽松形态。
 *
 * ⚠️ ACL 拒绝的文案是 "not allowed on origin" ⇒ **不匹配** ⇒ 不会回落
 *   （那条命令其实存在，只是这个 origin 没权限 ⇒ 回落也白回落）。
 */
const IPC_COMMAND_MISSING = /\bcommand\b.*\bnot found\b/i;

/** 这个 IPC 错误是不是「这条原生命令不存在」。 */
export function isIpcCommandMissing(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return IPC_COMMAND_MISSING.test(text);
}

/** 从 sidecar 的错误回执里抠出 `error` 字段（抠不出就返回原文）。 */
function extractErrorMessage(body: string): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed?.error === 'string' && parsed.error) return parsed.error;
  } catch {
    /* 回执不是 JSON ⇒ 用原文 */
  }
  return body;
}

/**
 * ⭐ 走原生 IPC 执行一条 sidecar 命令。
 *
 * @param cmd    sidecar 命令名（Rust 侧会校验形状）
 * @param args   命令参数（会被 JSON 序列化后原样透传给 sidecar）
 * @param bridge 注入的两条通道（原生态 + 回落态）
 */
export async function invokeViaNativeIpc(
  cmd: string,
  args: Record<string, unknown> | undefined,
  bridge: NativeIpcBridge,
): Promise<NativeIpcOutcome> {
  let envelopeRaw: unknown;
  try {
    envelopeRaw = await withTimeout(
      bridge.nativeInvoke('gateway_cmd', { cmd, args: JSON.stringify(args ?? {}) }),
      NATIVE_IPC_COMMAND_TIMEOUT_MS,
      `gateway_cmd ${cmd}`,
    );
  } catch (err) {
    if (isIpcCommandMissing(err)) {
      // ⭐ 老桌面端 / dev 形态 ⇒ `gateway_cmd` 这条命令**不存在**
      //   ⇒ 请求**从未到达 sidecar** ⇒ 回落 fetch **安全**（不会重复执行）。
      try {
        return { kind: 'ok', value: await bridge.fallback(cmd, args) };
      } catch (fallbackErr) {
        return {
          kind: 'error',
          status: 0,
          message:
            `[sidecarCmd] ${cmd} 的原生 IPC 与回落通道都失败：` +
            `${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`,
        };
      }
    }
    // ⭐ 其余失败（sidecar 没起来 / 超时 / 网络）⇒ **不回落**
    //   （命令可能已经执行过 ⇒ 回落会重复执行）。
    return {
      kind: 'error',
      status: 0,
      message:
        `[sidecarCmd] ${cmd} 走原生 IPC 失败：` +
        `${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // ── 回执解析 ────────────────────────────────────────────────────────
  let envelope: NativeIpcEnvelope;
  try {
    envelope = JSON.parse(
      typeof envelopeRaw === 'string' ? envelopeRaw : String(envelopeRaw),
    ) as NativeIpcEnvelope;
  } catch {
    return {
      kind: 'error',
      status: 0,
      message: `[sidecarCmd] ${cmd} 的 IPC 回执不是合法信封：${String(envelopeRaw).slice(0, 200)}`,
    };
  }

  const status = typeof envelope.status === 'number' ? envelope.status : 0;
  const body = typeof envelope.body === 'string' ? envelope.body : '';

  if (status >= 200 && status < 300) {
    try {
      return { kind: 'ok', value: body ? JSON.parse(body) : null };
    } catch {
      return {
        kind: 'error',
        status,
        message: `[sidecarCmd] ${cmd} 的响应体不是合法 JSON：${body.slice(0, 200)}`,
      };
    }
  }

  if (status === 503) {
    return {
      kind: 'native-unavailable',
      message:
        extractErrorMessage(body) ?? `命令 "${cmd}" 需要 Tauri 原生运行时（web 形态不可用）`,
    };
  }

  return {
    kind: 'error',
    status,
    message: `[sidecarCmd] ${cmd} 失败：HTTP ${status}${body ? ` — ${body}` : ''}`,
  };
}
