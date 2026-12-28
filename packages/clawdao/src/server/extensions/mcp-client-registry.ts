/**
 * extensions/mcp-client-registry.ts
 *
 * **MCP 常驻子进程的注册表与生命周期**（v1.0.37 · plan fix-08）。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────────
 * ① `clawdao-mcp-bridge.ts` 已经是 800 行的硬阈值（coding-standards §1）
 *    —— 「再加一个 kill 函数」就会把它顶过线 ⇒ 硬阈值不是装饰，它会真的红。
 * ② 「谁活着 / 怎么杀」是**独立于「MCP 协议怎么用」**的一层职责：
 *    bridge 负责「把工具注册给 pi 会话」，registry 负责「子进程这一摊」。
 *    两者混在一起 ⇒ 每次动进程生命周期都要在协议层文件里动刀。
 *
 * ── 为什么用**结构化类型**而不是 import StdioMcpClient ────────────────────
 * `StdioMcpClient` 定义在 bridge 里 ⇒ registry 若 import 它就是循环依赖
 * （bridge → registry → bridge）。⇒ 这里只声明「能杀、能报存活」这两个
 * 真正用到的能力（**结构化类型**）⇒ 无循环依赖，且测试能塞进假 client。
 */

/** registry 只关心这两个能力（结构化类型 ⇒ 假 client 也能进） */
export interface KillableMcpClient {
  kill(): void;
  isAlive(): boolean;
}

/**
 * 常驻子进程表。
 *
 * ⚠️ 全仓**唯一**一份 —— 之前 bridge 里有两份（模块级 Map + 扩展里 alias 出来的
 *   `clients`），v1.0.27-pi 才把 alias 指回模块级那张。
 *   现在这张表由本模块独占 ⇒ 「谁在跑」只有一个真值。
 */
const clients = new Map<string, KillableMcpClient>();

/** 取一个活着的 client（没有 ⇒ undefined） */
export function getMcpClient<T extends KillableMcpClient = KillableMcpClient>(
  serverId: string,
): T | undefined {
  return clients.get(serverId) as T | undefined;
}

/** 登记一个 client（spawn 成功后调用） */
export function setMcpClient(serverId: string, client: KillableMcpClient): void {
  clients.set(serverId, client);
}

/** 从表里移除（不杀进程） */
export function deleteMcpClient(serverId: string): void {
  clients.delete(serverId);
}

/**
 * 整张表（供扩展侧遍历 / 测试注入）。
 *
 * ⚠️ 泛型参数只用于**收窄**视图类型（生产里存的就是 StdioMcpClient），
 *   转换收在**这一处** —— 免得每个调用点各写一次断言。
 */
export function mcpClients<T extends KillableMcpClient = KillableMcpClient>(): Map<string, T> {
  return clients as Map<string, T>;
}

/**
 * 🔧 v1.0.37（plan fix-08）：**杀掉**某个 MCP server 的常驻子进程。
 *
 * ── 为什么需要 ────────────────────────────────────────────────────────────
 * MCP server 是**常驻子进程**，env 在 spawn 那一刻就固定了。
 * 亿检链的组织上下文（`DDN_HUB_DAO_ID`）就装在这个 env 里 ⇒
 * **用户在客户端切了组织，老进程还拿着旧组织** ⇒ 智能体把内容发到旧组织
 * （2026-11-27 事故形态）。
 *
 * `reloadMcpServers()` 只会「补起没活着的」，活着的直接跳过（alreadyAlive）
 * ⇒ 想让新 env 生效必须先把它杀掉。
 *
 * @returns 是否真的杀掉了（没这个 server / 本来就没活着 ⇒ false）
 */
export function killMcpServer(serverId: string): boolean {
  const client = clients.get(serverId);
  if (!client) return false;
  try {
    client.kill();
  } catch {
    /* ignore */
  }
  clients.delete(serverId);
  console.log(`[clawdao-mcp-bridge] kill ${serverId}（env 变更 ⇒ 需要重新 spawn）`);
  return true;
}
