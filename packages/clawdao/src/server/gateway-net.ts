/**
 * gateway 的**网络参数**与「等订阅者就位」的小工具。
 *
 * ⭐⭐ 为什么单独一个模块（plan 076 R10 / W1 的 `routes/` 拆分）：
 *   `HOST` / `PORT` / `waitForSubscriber` 原本都在 `launcher.ts` 里 ⇒
 *   路由模块要用它们 ⇒ 就得**从 launcher import** ⇒
 *   而 launcher 又要 import 路由模块 ⇒ **循环依赖**。
 *   ⇒ 把它们抽到这里 ⇒ 两侧都只依赖这个**叶子模块** ⇒ 无环。
 *
 * ⭐⭐ **别和 `gateway-endpoint.ts` 搞混**（后者是「gateway 端点信息」的单一事实来源：
 *   host/port/pid/startedAt，供 `commands/registry.ts` 等消费）。
 *   本模块只管**监听参数**与**等待订阅者**。
 *
 * ⭐ `waitForSubscriber` 的意义（Stage 5b SSE race fix）：
 *   发起 prompt 之前先等一下「这个 topic 已经有订阅者」⇒
 *   否则 agent 可能在客户端订阅之前就开始流式输出 ⇒ **前几百个 token 会丢**。
 */

import { busGetSubscriberCount } from './ws-bus';
import { PROD_GATEWAY_PORT } from '../shared/gateway-ports';

/**
 * 监听端口（`PORT` env 覆盖）。
 *
 * ⭐ **默认值 = 生产端口**（5291）—— sidecar 自己不知道自己是 dev 还是 prod
 *   （Rust 侧会注入 `PORT`；`tauri dev` 注入的是**开发端口** 5292）。
 *   ⇒ 这里的常量只是「没人注入 PORT」时的兜底。
 */
export const PORT = parseInt(process.env.PORT ?? String(PROD_GATEWAY_PORT), 10);

/**
 * 监听地址（`HOST` env 覆盖）。
 *
 * ⚠️ 默认 **127.0.0.1**（只监听回环）⇒
 *   改成 `0.0.0.0` 等于把整个 agent 面暴露给同网段 ⇒ 必须同时有鉴权。
 */
export const HOST = process.env.HOST ?? '127.0.0.1';

/**
 * 等到 `topic` 至少有**一个**订阅者，或 `timeoutMs` 超时。
 *
 * @param topic     事件 topic
 * @param timeoutMs 上限（毫秒）
 */
export async function waitForSubscriber(topic: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (busGetSubscriberCount(topic) > 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}
