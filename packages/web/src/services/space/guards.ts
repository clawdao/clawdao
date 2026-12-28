/**
 * services/space/guards —— 空间命令返回值的**形状校验**（唯一一份实现）。
 *
 * ## 为什么要有它（React #31 的教训）
 *
 * sidecar 返回 `undefined` / 形状不对时，如果直接塞进 state，React 会抛
 * 「Objects are not valid as a React child」—— 用户看到的是白屏，而不是「读取失败」。
 * 所以**每个**空间命令的返回值都要过这三关，形状不对就抛错，让调用方显示错误。
 *
 * ## 为什么不「更聪明」（不回落默认值）
 *
 * 缺字段就抛错，不猜。猜错会把「契约漂移」变成「看起来正常的错数据」，
 * 而错数据在知识库里比报错难查得多。
 *
 * @module services/space/guards
 */

/** 必须是对象（`null` / 数组 / 原始值都算形状不对）。 */
export function asRecord(raw: unknown, what: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${what} returned a non-object value (${typeof raw})`);
  }
  return raw as Record<string, unknown>;
}

/** 必须是数组。 */
export function asArray<T>(raw: unknown, field: string, what: string): T[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${what} returned an invalid ${field} field`);
  }
  return raw as T[];
}

/** 必须是字符串。 */
export function asString(raw: unknown, field: string, what: string): string {
  if (typeof raw !== 'string') {
    throw new Error(`${what} returned an invalid ${field} field`);
  }
  return raw;
}
