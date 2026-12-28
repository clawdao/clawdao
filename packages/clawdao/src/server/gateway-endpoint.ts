/**
 * `src/gateway-endpoint.ts` —— **gateway 自己的端口/进程**（单一事实来源）。
 *
 * ## 为什么要单独一个模块
 *
 * `commands/registry.ts` 要 import `commands/endpoints.ts`（注册端点族），
 * 而 `commands/endpoints.ts` 又要知道 **gateway 是哪个端口**
 * ⇒ 两者直接互相 import 会形成**循环依赖**（ESM 下行为脆弱）。
 *
 * ⇒ 把「gateway 端点」抽到这里：两边都只依赖它 ⇒ **无环**。
 *
 * ⭐ 它与 `registry.ts` 里的 `setGatewayEndpoint` 是同一份状态
 *   （registry 启动时把真实端口写进来）。
 */

import { PROD_GATEWAY_PORT } from '../shared/gateway-ports';

/** gateway 端点信息。 */
export interface GatewayEndpoint {
  host: string;
  port: number;
  pid: number | null;
  startedAt: string | null;
}

let current: GatewayEndpoint = {
  host: '127.0.0.1',
  // ⭐ 兜底默认值 = 生产端口；launcher 启动时会用**真实**端口覆盖它
  //   （dev 形态 ⇒ 5292）。
  port: PROD_GATEWAY_PORT,
  pid: null,
  startedAt: null,
};

/** 写入 gateway 端点（launcher 启动时调用）。 */
export function setGatewayEndpointInfo(info: Partial<GatewayEndpoint>): void {
  current = { ...current, ...info };
}

/** 读出 gateway 端点。 */
export function getGatewayEndpoint(): GatewayEndpoint {
  return current;
}
