/**
 * pi-gateway-employee-credential — 员工路用官方网关时的**每轮凭证下发**（plan 065 Δ282）。
 *
 * ── ⭐⭐ 为什么这一刀是「复用」而不是「实现」 ────────────────────────────
 *   本文件**第一版**是自己包一层 `CredentialStore` 实现内存 overlay。
 *   写完去读 SDK 才发现 `pi-coding-agent` 早就有了同一个东西，而且**注释原话**就是：
 *     `/** Async credential store overlay for non-persistent runtime API keys. *\/`
 *     export declare class RuntimeCredentials implements CredentialStore
 *   并且 `ModelRuntime` 公开了两个方法：
 *     setRuntimeApiKey(providerId, apiKey): Promise<void>   // overrides.set()
 *     removeRuntimeApiKey(providerId): Promise<void>        // overrides.delete()
 *   `read()` 优先返回 override，`modify()` 只委托底层 store
 *   ⇒ 令牌**永不落盘**，而这正是 ADR-045 要的性质。
 *
 *   ⇒ 自己写的那份被删掉了（`mavis-trash`）。**重复机制不是「多一层保险」，
 *   是第二个入口**：下一个人会去改我那份，而它已经不在树里了。
 *   ⇒ 本文件现在只留 SDK **不管**的三件事：① 哪个 provider id、
 *     ② 什么条件下才下发、③ 令牌为空时怎么办。
 *
 * ── 为什么必须是「每轮下发」而不是「启动时读一次」 ──────────────────────
 *   `_modelRuntime` 与员工 session 都是**长期缓存**。令牌随登录变化，
 *   启动时读一次 ⇒ 用户重新登录后员工一直拿**旧令牌**发请求 ⇒ 401，
 *   表现为「员工突然不干活」而不是「请重新登录」。
 *   （真因在服务端令牌轮换，界面却指向别处 —— 正是本 plan 反复治的病。）
 *
 * ── 默认关 ─────────────────────────────────────────────────────────────
 *   `CLAWDAO_GATEWAY_EMPLOYEE_CREDENTIAL` 不设（或非 `1`/`true`）时
 *   本模块是**死代码**，行为与本刀之前逐字节相同。
 *   开着 = 所有用户的员工都改走官方网关，那必须由人显式决定。
 */
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';

/**
 * 网关 provider 的 wire id。
 *
 * ⚠️ 与渲染侧 `services/llm/officialGateway.ts` 的 `OFFICIAL_GATEWAY_PROVIDER_ID`
 *   是**同一个字符串**，但**刻意各写一份**：那边跑在 Tauri WebView，
 *   这边跑在 Bun 进程，跨进程共享一个常量要新加一层 IPC，比重复一个字符串贵。
 *   ⇒ 漂移风险由 `gatewayProviderIdParity.test.ts` 跨仓比对钉住。
 */
export const OFFICIAL_GATEWAY_PROVIDER_ID = 'ddn-official';

/** 闸门 env 名（导出以便守卫引用，不靠手抄字符串）。 */
export const GATEWAY_EMPLOYEE_CREDENTIAL_ENV = 'CLAWDAO_GATEWAY_EMPLOYEE_CREDENTIAL';

/**
 * **默认开**；只有显式 `0` / `false` / `off` 才关（紧急止血用）。
 *
 * ⚠️⚠️ 2026-10-11：语义从「默认关」翻转，理由是这个闸门已经**挡住了产品功能**。
 *
 * ── 翻转前的现状（真实故障）──────────────────────────────────────────
 *   用户在 ClawDao 里打开「使用 DDN 官方算力」⇒ 前端按设计把本轮 ddn-hub 会话
 *   令牌放进 prompt 请求体的 `apiKey` 字段 ⇒ 侧车应当把它下发到 runtime。
 *   但闸门默认关 ⇒ `applyGatewayCredential` 第一行就 return `'disabled'`
 *   ⇒ 令牌永远到不了 runtime ⇒ Pi 的 `getAuth()` 只看 auth.json
 *   ⇒ 抛 `No API key found for ddn-official`，并附带**误导性的** `/login` 指引
 *   （让用户去配置一个根本不需要配置的 provider）。
 *   plan 065 自己在验收清单里写过这个前置（`CLAWDAO_GATEWAY_EMPLOYEE_CREDENTIAL=1`），
 *   但它**不是产品说明**，也没有任何界面告诉用户 ⇒ 一个用户可见的开关，
 *   依赖一个打包后无法设置的部署期 env ⇒ **打包版用户永远开不了官方算力**。
 *
 * ── 为什么现在可以安全默认开 ───────────────────────────────────────────
 *   闸门当初存在，是因为 Δ282 落码时「还没决定要不要让员工走官方网关」。
 *   现在产品形态已经变了：**开关是用户可见的 per-user 开关**，而令牌
 *   **只在本轮真的走网关时才会随请求下发**（渲染侧 `agent-server.ts` 的
 *   `...(gatewayApiKey ? { apiKey } : {})`，而 `gatewayApiKey` 只在
 *   `modelProvider === 'ddn-official'` 时才取）。
 *   ⇒ 「收到非空令牌」⇔「本轮走网关」⇒ 默认开**不会**让任何用户
 *     在没开开关的情况下走到网关。
 *   ⇒ env 保留为**紧急止血**：线上出问题可以不改代码、不发版，直接置 0。
 */
export function gatewayEmployeeCredentialEnabled(): boolean {
  const raw = process.env[GATEWAY_EMPLOYEE_CREDENTIAL_ENV];
  if (raw === undefined) return true;
  const v = raw.trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off');
}

/** `setRuntimeApiKey` / `removeRuntimeApiKey` 的最小形状（便于测）。 */
export interface RuntimeCredentialSink {
  setRuntimeApiKey(providerId: string, apiKey: string): Promise<void>;
  removeRuntimeApiKey(providerId: string): Promise<void>;
}

export type ApplyOutcome =
  /** 已按本轮令牌下发。 */
  | 'applied'
  /** 本轮没有令牌 ⇒ 已把上一轮的清掉（否则会用过期令牌发请求）。 */
  | 'cleared'
  /** 闸门关着（紧急止血）⇒ 什么都没做。 */
  | 'disabled'
  /**
   * 本轮**不走网关** ⇒ 什么都不做。
   *
   * ⚠️ 刻意**不清**上一轮的令牌：provider 不是网关时根本不会发起网关请求，
   *   留着它没有「用过期令牌」的风险；而清它会让每一轮非网关对话都多一次
   *   无谓的内存写。真正需要清的是「provider 是网关但令牌为空」——那是 `cleared`。
   */
  | 'skipped';

/**
 * 把本轮的令牌下发到 runtime。
 *
 * ⚠️ 令牌为空时**必须 `removeRuntimeApiKey`，而不是什么都不做**：
 *   「什么都不做」会把**上一轮的令牌**留下来继续用 ——
 *   而令牌失效的表现是 401，用户看到的是「员工坏了」。
 *   主动清掉之后，员工会退回复用自己配的 Key（那是可解释的行为），
 *   或者报「没有凭证」，两者都比「静默用旧令牌」好。
 *
 * ⚠️ 空白串按「没有令牌」处理，而不是「设成一个空 key」——
 *   空 key 会让 `getAuth` 认为「配了但 key 是空的」，
 *   于是请求带着空 `Authorization` 头出去，得到一个更难查的 401。
 */
export async function applyGatewayCredential(
  runtime: RuntimeCredentialSink,
  apiKey: string | null | undefined,
  /** 本轮请求钉的 provider wire id —— 判据的第一顺位。 */
  providerId?: string | null,
): Promise<ApplyOutcome> {
  if (!gatewayEmployeeCredentialEnabled()) return 'disabled';
  // ⭐ 2026-10-11：真正的真相源是**本轮请求走不走网关**，而不是部署期 env。
  //   渲染侧已经保证「只有走网关才带 apiKey」，这里是同一纪律的独立复核 ——
  //   万一将来有人又加了一条不带 provider 的下发路径，这里拦得住。
  if (providerId !== OFFICIAL_GATEWAY_PROVIDER_ID) return 'skipped';
  const token = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!token) {
    await runtime.removeRuntimeApiKey(OFFICIAL_GATEWAY_PROVIDER_ID);
    return 'cleared';
  }
  await runtime.setRuntimeApiKey(OFFICIAL_GATEWAY_PROVIDER_ID, token);
  return 'applied';
}

/** 类型断言辅助：真实 `ModelRuntime` 满足 `RuntimeCredentialSink`。 */
export function asCredentialSink(runtime: ModelRuntime): RuntimeCredentialSink {
  return runtime;
}
