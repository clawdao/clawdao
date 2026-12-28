/**
 * `src/shared/gateway-ports.ts` —— **gateway 端口的 TS 侧单一事实来源**。
 *
 * ## 为什么单独一个模块
 *
 * gateway 的端口在仓库里有**三个消费方**、分属三种运行时：
 *
 * | 消费方 | 运行时 | 用哪个端口 |
 * |---|---|---|
 * | 前端（`packages/web`） | 浏览器 / webview | dev ⇒ 开发端口，prod ⇒ 生产端口 |
 * | sidecar（`packages/clawdao/src/server`） | Bun | `PORT` env（Rust 注入），本模块是**兜底默认值** |
 * | CLI（`packages/clawdao/src/cli`） | Bun / Node | 生产端口（npm 包是**发布形态**） |
 *
 * ⇒ 三处各写一个数字 = 三处会漂移 ⇒ 收敛到这里。
 *
 * ## ⭐ 为什么 dev 与 prod 必须用**不同**端口
 *
 * 用户实测（2026-10-23）：本机装着**生产版**在跑（sidecar 监听 5291），
 * 然后在同一个仓库里 `yarn dev:desktop` ⇒ **生产版被杀了**。
 *
 * 根因不在「归属判定」，而在**端口共用**：两侧都指向 5291 ⇒
 * dev 启动时走「端口被占 ⇒ 清掉占用者」那条路 ⇒ 而生产实例的 sidecar
 * 也是「ClawDao 自家进程」⇒ 归属判定放行 ⇒ **被杀**。
 *
 * ⇒ 端口分离是唯一的根治办法（归属判定挡不住「同产品不同形态」）。
 *
 * ## 端口号从哪来
 *
 * | 端口 | 用途 | 出处 |
 * |---|---|---|
 * | **5291** | 生产（release 构建 / npm 包 / 浏览器形态） | `manifest.json` 的 `ports.default` |
 * | **5292** | 开发（`tauri dev` / `vite dev`） | `manifest.json` 的 `ports.dev` |
 *
 * ⭐ 5292 是**平台自己的 dev 端口** —— 原先被 toolbox 占用，plan 076 W2
 * 把 toolbox 整个删掉后空了出来（见 `docs/solutions/PORT-AUTO-ASSIGNMENT.md`
 * 的占用表：18790 归 openclaw server-runtime、5292 归平台、18793 归
 * video-factory）⇒ **不占用任何生态项目的端口**。
 *
 * ⚠️ **5291 不要动**：已发布的 `.app`、npm 包、Windows 安装器脚本、
 * Tauri ACL（`capabilities/default.json`）、文档全都指着它。
 *
 * ## ⚠️ 本文件与 `manifest.json` / Rust 常量**必须逐字一致**
 *
 * 三种语言各有一份载体（TS 常量 / manifest 的 `ports` 块 / Rust 的
 * `gateway_port.rs` 常量）⇒ 由
 * `apps/desktop/scripts/__tests__/dev-prod-port-separation.test.mjs` 守卫，
 * 任何一处漂移都会让 CI 变红。
 */

/** 生产端口（release 构建 / npm 包 / 浏览器形态）。 */
export const PROD_GATEWAY_PORT = 5291;

/** 开发端口（`tauri dev` / `vite dev`）。 */
export const DEV_GATEWAY_PORT = 5292;

/** 显式覆盖端口用的环境变量名（dev / prod 都生效）。 */
export const GATEWAY_PORT_ENV_VAR = 'CLAWDAO_GATEWAY_PORT';

/** **生产端口**的环境变量名（release 构建 / npm 包 / 浏览器形态）。 */
export const PROD_GATEWAY_PORT_ENV_VAR = 'CLAWDAO_GATEWAY_PROD_PORT';

/** **开发端口**的环境变量名（`tauri dev` / `vite dev`）。 */
export const DEV_GATEWAY_PORT_ENV_VAR = 'CLAWDAO_GATEWAY_DEV_PORT';

/** 端口号是否合法（1..65535）。 */
export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

/**
 * 从 env 里读端口覆盖值。
 *
 * ⚠️ **非法值一律当没设**（不猜、不 clamp）—— 猜出来的端口会让「我明明
 * 设了 1234 却连到别的端口」这种问题极难查。
 *
 * @param env  环境变量表（调用方传，浏览器里没有 `process.env`）
 * @param name 变量名（默认 = 强制覆盖那个）
 */
export function readPortOverride(
  env: Record<string, string | undefined> | undefined,
  name: string = GATEWAY_PORT_ENV_VAR,
): number | null {
  const raw = env?.[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return isValidPort(parsed) ? parsed : null;
}

/**
 * 按「当前是不是开发态」选端口。
 *
 * ⭐ 优先级（**与 Rust 侧 `resolve_gateway_port` 逐字一致**）：
 *   1. `CLAWDAO_GATEWAY_PORT` —— 强制覆盖（两个形态都生效）
 *   2. `CLAWDAO_GATEWAY_PROD_PORT` / `CLAWDAO_GATEWAY_DEV_PORT` —— 按形态
 *   3. 默认（dev ⇒ 5292 / prod ⇒ 5291）
 *
 * @param isDev    是不是开发态（dev 构建 / vite dev server）
 * @param env      环境变量表
 * @param override 显式覆盖（优先于一切；`null`/非法 ⇒ 忽略）
 */
export function resolveGatewayPort(
  isDev: boolean,
  env?: Record<string, string | undefined>,
  override?: number | null,
): number {
  if (typeof override === 'number' && isValidPort(override)) return override;
  // ① 强制覆盖
  const forced = readPortOverride(env, GATEWAY_PORT_ENV_VAR);
  if (forced !== null) return forced;
  // ② 形态专属
  const form = readPortOverride(
    env,
    isDev ? DEV_GATEWAY_PORT_ENV_VAR : PROD_GATEWAY_PORT_ENV_VAR,
  );
  if (form !== null) return form;
  // ③ 默认
  return isDev ? DEV_GATEWAY_PORT : PROD_GATEWAY_PORT;
}

/**
 * 从环境变量解析端口（CLI / sidecar 共用；**生产形态**）。
 *
 * 优先级：`CLAWDAO_GATEWAY_PORT` > `PORT`（兼容旧的 sidecar 端口变量）>
 * `CLAWDAO_GATEWAY_PROD_PORT` > 生产端口。
 *
 * ⚠️ CLI 是**发布形态**（npm 包）⇒ 默认是**生产端口**，不是开发端口。
 *   开发时想跑在别的端口：`CLAWDAO_GATEWAY_PORT=5292 clawdao gateway start`。
 */
export function resolvePortFromEnv(
  env: Record<string, string | undefined> | undefined,
): number {
  const forced = readPortOverride(env, GATEWAY_PORT_ENV_VAR);
  if (forced !== null) return forced;
  const legacy = readPortOverride(env, 'PORT');
  if (legacy !== null) return legacy;
  return resolveGatewayPort(false, env);
}
