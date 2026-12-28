/**
 * services/gatewayError.ts —— 把「原始错误串」翻译成**人话**（用户批注 2026-11-13）
 *
 * ⭐⭐ 用户批注原文：
 *   「直接显示错误消息就行了，不要把 json 数据都输出来吧，以为是程序错误」
 *
 * ⇒ 触发场景（实测截图）：界面里出现
 *   `[tauri/web] Command "issue_agent_list" failed: HTTP 400 — {"error":"设备未配对：请先在「发现 → 反馈」里输入配对码"}`
 *   这种串 —— 用户读到的是**一坨 JSON + 命令名 + HTTP 状态码**，
 *   会以为**程序崩了**（其实只是一次服务端拒绝：贡献者等级不够 / 没配对 / 没登录）。
 *
 * ⭐ 本模块**只做一件事**：把这类串**剥成服务端给的那句人话**。
 *   - 剥得出来 ⇒ 只留 `设备未配对：请先在「发现 → 反馈」里输入配对码`；
 *   - 剥不出来 ⇒ **原样保留**（宁可多一句技术细节，也不要静默丢掉真因）。
 *
 * ⚠️ 为什么放在 services 而不是 feedback 模块：这条错误串**任何**调用
 *   `invoke()` 的界面都会遇到（不止反馈工作台）⇒ 归一放在这里，
 *   各界面只管 `toUserFacingError(err)`。
 *
 * @module services/gatewayError
 */

/** `[tauri/web] ` 前缀（`webInvoke` 抛错时的固定开头）。 */
const TAURI_PREFIX = /^\[tauri\/web\]\s*/;

/**
 * `Command "xxx" failed: HTTP 400 — <body>` 形态。
 *
 * ⚠️ 破折号有两个（`—` U+2014 / `-`），两个都认。
 */
const COMMAND_FAILED =
  /^Command\s+"([^"]*)"\s+failed:\s*HTTP\s+(\d{3})\s*(?:[—-]\s*)?([\s\S]*)$/;

/**
 * 内联 JSON：`{"error":"…"}` / `{"message":"…"}` / `{"msg":"…"}`。
 *
 * 用于两种场景：
 *   1. body **整个**就是这段 JSON（标准形态）；
 *   2. 人话消息里**嵌**着这段 JSON（`…（gateway 原始回执：{"error":"Invalid token"}）`）。
 */
const INLINE_JSON =
  /\{\s*"(error|message|msg)"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;

/** JSON 字符串字面量的反转义（`\"` `\n` `\uXXXX` …）。 */
function unescapeJsonString(value: string): string {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value;
  }
}

/**
 * 从 JSON 体里取**人话**字段。
 *
 * 顺序：`error` → `message` → `msg` → `detail`；值可以是字符串，
 * 也可以是 `{ error: "…" }` / `{ message: "…" }` 这种嵌套一层的形态。
 */
function humanFromJsonBody(body: string): string {
  const text = body.trim();
  if (!text.startsWith('{')) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return '';
  }
  if (!parsed || typeof parsed !== 'object') return '';
  const record = parsed as Record<string, unknown>;
  for (const key of ['error', 'message', 'msg', 'detail']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      const nested = value as Record<string, unknown>;
      for (const nestedKey of ['message', 'error']) {
        const inner = nested[nestedKey];
        if (typeof inner === 'string' && inner.trim()) return inner.trim();
      }
    }
  }
  return '';
}

/** 把消息里内联的 `{"error":"…"}` 还原成 `…`（逐个替换，不动其它文本）。 */
function inlineJsonToText(text: string): string {
  return text.replace(INLINE_JSON, (_match, _key: string, value: string) =>
    unescapeJsonString(value),
  );
}

/**
 * ⭐ **唯一出口**：把任意异常翻译成「可以直接显示给人」的短句。
 *
 * @param error 抛出的异常（`Error` / 字符串 / 任意值）
 * @returns 人话短句；**剥不出来时原样返回原消息**（不丢真因）
 */
export function toUserFacingError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '');
  const trimmed = raw.trim();
  if (!trimmed) return '未知错误';

  // ⭐ 先去 `[tauri/web] ` 前缀，再去认 command failed 形态
  //   （前缀在前面 ⇒ 不先剥掉，正则锚在 `^Command` 上就永远匹配不上）。
  const withoutPrefix = trimmed.replace(TAURI_PREFIX, '').trim();

  const match = withoutPrefix.match(COMMAND_FAILED);
  if (match) {
    const status = match[2];
    const body = match[3] ?? '';
    const human = humanFromJsonBody(body);
    if (human) return inlineJsonToText(human);
    // body 不是 JSON（例如纯文本错误）⇒ 去掉命令名与状态码，只留正文
    const rest = body.trim();
    if (rest) return inlineJsonToText(rest);
    return `请求失败（HTTP ${status}）`;
  }

  // 其它形态（已经是人话的、或别的层抛的）⇒ 只还原内联 JSON
  return inlineJsonToText(withoutPrefix) || trimmed;
}

/**
 * 给 toast / 提示条用的组合：`<前缀>：<人话>`。
 *
 * 例：`toUserFacingError(err)` → `抢单失败：池子里没有可领的条目`
 */
export function toUserFacingMessage(prefix: string, error: unknown): string {
  return `${prefix}：${toUserFacingError(error)}`;
}
