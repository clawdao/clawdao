/**
 * src/launcher.ts — agent-server Bun sidecar entry point.
 *
 * Replaces the former `src/pi-gateway.ts` (Sub-Plan F-3 U1). Renamed as
 * part of the v2.16 embedded-services-architecture refactor (plan 006)
 * so the file name describes its role ("the thing that launches the
 * service") rather than its historical origin (Pi Gateway). The runtime
 * is unchanged: it is still a Hono HTTP server that wraps the Pi
 * runtime in-process.
 *
 * Default port: 5291 (kept the historical pi-gateway port; the module-bus
 * server-runtime holds 18790, so agent-server stays on 5291 to avoid the
 * collision — see also apps/desktop/src-tauri/resources/embedded/agent-server/manifest.json
 * `ports.default`). Override via PORT env var.
 * the canonical "agent-server" port to make room for future embedded
 * services to occupy 5291+). Override via PORT env var.
 *
 * Routes:
 *   GET  /api/health              — health check (no auth)
 *   POST /api/employee/:id/prompt — prompt an employee session (CEO uses employeeId='ceo')
 *   GET  /api/mcp/tools           — list all MCP tools
 *   GET  /api/sessions            — list active sessions
 *
 * Auth: Bearer token required. Token is read from env PI_GATEWAY_TOKEN.
 * v1.0.25-pi Stage 2 — if `PI_GATEWAY_TOKEN` is unset, the launcher
 * generates a random token at startup (persisted to
 * `~/.clawdao/agent-server.token`, mode 0600) so write endpoints are
 * never open by accident. Devs that want the old open-mode behavior
 * can set `CLAWDAO_AGENT_SERVER_OPEN=1`.
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger as honoLogger } from 'hono/logger';
import type { Context, Next } from 'hono';
import {
  init,
  promptEmployee,
  cancelActivePrompt,
  listAllSessionsFromDisk,
  renameSession,
  setSessionProject,
  getSessionEntries,
  appendSessionMessage,
  deleteSessionFile,
  forkSession,
  cloneSession,
  compactSession,
  recordModelChange,
  getSessionTree,
  getSessionBranch,
  exportSession,
  getOrCreateEmployeeSession,
  getEmployeeEntry,
  // v1.0.33 / plan 075 W2 —— compact-now 在没传窗口时自己查会话模型窗口
  getSessionModelContextWindow,
  type EmployeePromptRequest,
} from './pi-runtime';

import {
  startCronService,
  stopCronService,
  registerCronJob,
  unregisterCronJob,
  updateCronJob,
  listCronJobs,
  getCronJob,
  consumePending,
} from './cron-service';
import { busBufferOldestSeq, busDrainSince, busGetSubscriberCount, busPublish } from './ws-bus';
import { readBusEventsSince } from './bus-event-log';
// ⭐ plan 076 W6：包根必须用 `resolvePackageRoot()`（按 manifest.json 向上找），
//   详见 `PKG_ROOT` 那段注释（bundle 形态下 `../..` 会找错目录）。
import { resolvePackageRoot } from './schema';
import { getMainDb } from './db';
import { readTokenCount, readSessionTokenStats, resolveSessionFile } from './token-count';
import { employeeIdToSessionKey, getSessionDir } from './pi-runtime';
// plan 065 W3.5：判据是可测的纯函数（见 llm-sse.ts 的说明）。
import { isStreamRequest } from './llm-sse';
import { resolveApproval } from './approval-state';
import { logger, getLogFilePath, getLogDir } from './logger';
// ⭐ v1.0.34 / fix-56 —— 图形界面启动的 .app 继承的是最小 PATH（没有
//   ~/.bun/bin、/opt/homebrew/bin、nvm 的 node）⇒ 员工 bash 工具报
//   `bun/node/timeout: command not found`。启动时补一次（只追加、不覆盖）。
import { ensureShellPath } from './shell-path';
// ⭐⭐ P0-4 —— 从 **0600 的 service-scoped env 文件**把 LLM 密钥读进内存。
//   Rust 侧不再把密钥放进 spawn 的 env（那样会进 `/proc/<pid>/environ`，
//   而且会被 Pi 的 shell 工具整个复制给 bash 子进程）。
//   ⇒ 唯一入口在这里：**早于** `init()` / 任何 provider 解析。
import { loadServiceScopedEnv } from './service-env';
// ⭐ plan 098 W1 —— IM 出站事件要桥到 18790 总线（IM gateway sidecar 在那里）。
//   只置开关；第一条 IM 出站到达时才真正建连。
import { enableAiriOutboundBridge } from './airi-outbound-bridge';
import { listNetworkUrls } from './network';
import { extractExecStepsFromMessages } from './exec-steps';
/** ⭐ re-export：对外的导出面不变，但**实现只有一份**（原先 launcher 里内联了一份 ⇒ 双实现 ⇒ 会漂移）。 */
export { extractExecStepsFromMessages };
import { registerMediaRoutes } from './routes/media';
import { registerSandboxRoutes } from './routes/sandbox';
import {
  commandResultToResponse,
  commandRoutingTable,
  runCommand,
  setGatewayEndpoint,
} from './commands/registry';
// ⭐ plan 076 W4：`/api/mcp/tools` 从占位改成真实实现 ⇒ 用 sidecar 已有的 MCP 客户端。
import { mcpListServers, mcpListTools } from './commands/mcp';
// ⭐ plan 076 W1：鉴权与会话抽到独立模块（launcher.ts 已经 2000 行，不能再胖）。
import {
  authMiddleware,
  getAuthToken,
  originGuard,
  readSessionCookie,
  setSessionCookie,
  writeGuard,
} from './auth';
import { PORT, HOST, waitForSubscriber } from './gateway-net';
import { buildAllowedOrigins } from './trusted-origins';
import { registerStaticRoutes } from './static';
import { registerEmployeeRoutes } from './routes/employee';
import { registerSessionsRoutes } from './routes/sessions';
import { registerSessionManagerRoutes } from './routes/session-manager';
import { registerSessionShareRoutes } from './routes/session-share';
import { registerApprovalRoutes } from './routes/approval';
import { registerMcpRoutes } from './routes/mcp';
import { registerScriptsRoutes } from './routes/scripts';
import { registerMemoryCronRoutes } from './routes/memory-cron';
import { registerLlmRoutes } from './routes/llm';
import { registerAuthCrudRoutes } from './routes/auth-crud';
import { registerSseRoutes, SSE_IDLE_TIMEOUT_SEC, SSE_HEARTBEAT_MS } from './routes/sse';
/** ⭐ re-export：SSE 常量随 SSE 路由搬到了 `routes/sse.ts` ⇒ 对外的导出面不变。 */
export { SSE_IDLE_TIMEOUT_SEC, SSE_HEARTBEAT_MS };
import { registerTauriProxyRoutes } from './routes/tauri-proxy';
import { registerPreviewRoutes } from './routes/preview';
// ⭐ v1.0.34 / plan 105 W6 —— 附件落盘的**专用**端点（走桌面端 IPC 通道）。
import { registerUploadRoutes } from './routes/uploads';
import { registerCronRoutes } from './routes/cron';
import { registerLogsRoutes } from './routes/logs';
import { registerRuntimeRoutes } from './routes/runtime';

// ── app setup ─────────────────────────────────────────────────────────

/**
 * Wait until at least one subscriber is attached to `topic`, or
 * `timeoutMs` elapses — whichever comes first. Stage 5b SSE race fix:
 * client opens EventSource then POSTs; we want the SSE bus subscribed
 * before `busPublish` fires the first delta. Returns immediately if a
 * subscriber is already attached.
 */
/**
 * ⭐ 导出以便测试直接打路由（`app.request('/api/mcp/tools')`）。
 *
 * ⚠️ 导入本模块**不会**起服务 —— 自动启动只在「本模块是入口」时发生
 *   （见文件末尾的 `isLauncherEntry()`）。
 */
export const app = new Hono();

// Catch-all Hono error handler — logs even json parse errors
app.onError((err, c) => {
  const msg = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  console.error('[gateway] UNHANDLED Hono error:', msg);
  logger.error({ err: msg, stack }, '[gateway] UNHANDLED Hono error');
  return c.json({ error: 'Internal server error' }, 500);
});

// Middleware
// ponytail: Hono's logger prints two lines per request (incoming + outgoing).
// Mute high-frequency short polls that drown out the actual log signal —
// 2026-09-07 user: stdout 循环刷屏影响观察.
//   - 2s cron/memory-cron polls (OPTIONS preflight + GET)
//   - 5s token-count poll (TokenUsageStrip: OPTIONS + GET every 5s)
// SSE kept (one connection per employee, useful). `honoLogger` takes a
// custom `fn` that receives the assembled line; drop before stdout.
app.use('*', honoLogger((line: string) => {
  if (
    line.includes('/api/cron/pending') ||
    line.includes('/api/memory/cron/pending') ||
    line.includes('/token-count')
  ) return;
  process.stdout.write(line + '\n');
}));
// ⭐ plan 076 W1：**CORS 通配已删除**（验收 A5 要求：那个字面量零命中）。
//
// 为什么不是「整个删掉」，而是换成**严格白名单**：
//   - **浏览器形态**（本 plan 的目标形态）：gateway 自己托管前端 ⇒ **完全同源**
//     ⇒ 这条中间件对它**根本不起作用**（同源请求不走 CORS）。
//   - **dev 形态**：Vite 在 6001、gateway 在 5291 ⇒ 前端加了 `/api` 反向代理
//     ⇒ 同样**同源**。
//   - **Tauri 生产形态**（**在 W6 之前**）：webview 还加载 `tauri://localhost`
//     ⇒ 与 gateway **跨源** ⇒ 需要 CORS。
//     ⇒ W6 会把 webview 改成加载 `http://127.0.0.1:5291`（同源），
//       那时**这条中间件就可以整个删掉**。
//
// ⭐ 白名单是**枚举**出来的，不是通配 —— 任何不在表里的 origin 一律拒绝。
//   （通配意味着「本机任何网页都能调本机 API」，那是真实攻击面。）
//
// ⭐⭐ 2026-10-23：gateway 自己那两条 origin **必须用运行时端口** ——
//   dev 形态下 gateway 监听的是**开发端口 5292**（生产才是 5291），
//   写死 5291 会让「gateway 托管前端」在 dev 下被自己的 CORS 拦掉。
//   ⇒ 用 `PORT`（Rust 注入 / `PORT` env）动态拼。
//
// ⭐⭐⭐ 2026-11-05：名单**搬到 `trusted-origins.ts`** —— 它必须与
//   `auth.ts` 的 `checkOrigin`（来源围栏）**完全同一份**。
//   当天实测的真 bug：dev 桌面端页面在 `:6001`、gateway 在 `:5292`
//   ⇒ 围栏判 `origin/host mismatch` 403，而这张 CORS 表**本来就允许 6001**
//   ⇒ 「能读响应、却被当成陌生人」的自相矛盾。现在两个消费者读同一份，
//   名单漂移在结构上不可能（守卫：`__tests__/trusted-origins.test.ts`）。
const ALLOWED_ORIGINS = buildAllowedOrigins(PORT);

app.use('*', cors({
  origin: (origin) => (origin && ALLOWED_ORIGINS.has(origin) ? origin : ''),
  // 2026-09-08 bug — DELETE missing: FE session-delete fetch died in CORS
  // preflight ("Load failed"), which is why deleted sessions resurrected
  // on reload (file delete never reached the sidecar). Audit shows DELETE
  // is the only other method the FE sends (gatewayService deleteSessionOnDisk).
  allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  exposeHeaders: ['X-Request-Id'],
}));

// ── auth middleware ────────────────────────────────────────────────────

import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, existsSync, chmodSync, mkdirSync, statSync, rmSync } from 'fs';
import { resolve as resolvePath } from 'path';

import {
  ensureLegacyWebKitLocalStorageMerged,
  getClawdaoHome,
  legacyLaunchAgentPlistPaths,
} from './paths';
// Plan 33 (v1.0.26) — runtimeRegistry was added in src/runtimeRegistry.ts
// and `app.get('/api/runtimes', ...)` (a few lines below) calls
// `listRuntimes()` / `readyCount()`. v1.0.26 ship forgot this import —
// the call sites referenced free names, so the rendered bin bundle
// (bun build) elided the runtimeRegistry module entirely as dead code
// and the route threw `ReferenceError: listRuntimes is not defined` (500)
// at runtime. v1.0.27 fix: import the symbols so bun keeps the module.
import { listRuntimes, readyCount } from './runtimeRegistry';
import {
  listProjects,
  runningCount,
  inspectProject,
  runProject,
  stopProject,
  openTerminal,
} from './projectRunner';

// Token + log paths sit under the system-config root, not the user-data
// root — credentials are dot-folder material. Keep this in sync with
// `core/paths::clawdao_config_home()` on the Rust side.

// ── routes ───────────────────────────────────────────────────────────

// ⭐ plan 076 S1.10：toolbox 的 4 个端点并入 sidecar（进程整个删掉）。
//   原先它们在一个**独立 Bun 进程 + 独立端口 5292**上，且**没有鉴权**；
//   搬进 sidecar 后受 `authMiddleware` 保护 ⇒ 这一步是**安全收紧**。
registerMediaRoutes(app, authMiddleware);

// ⭐ plan 076 W2：容器沙箱的端点（状态 / 构建镜像 / 执行 / 拉起容器）。
registerSandboxRoutes(app as never, authMiddleware);

// Health check — no auth
app.get('/api/health', (c: Context) => c.json({
  status: 'ok',
  timestamp: new Date().toISOString(),
  service: 'agent-server',
  version: '1.0.0',
}));

// ⭐⭐⭐ **会话建立端点**（2026-10-22 实测的真洞）。
//
//   背景：会话 cookie 之前**只在 gateway 自己发 HTML 时**才种
//   （`static.ts` 的 `setSessionCookie`）⇒ 只有「gateway 托管前端」这一种形态
//   才拿得到 cookie。
//   ⇒ **dev 形态（vite 代理到 5291）永远没有 cookie**（HTML 是 vite 发的
//     ⇒ 浏览器形态改成「只靠 cookie 鉴权」之后，dev 会 401。
//
//   这里显式给一条「建立会话」的端点：
//   · **过 `originGuard`**（来源必须通过 `checkOrigin`：本机 + origin/host 相符，
//     或桌面端 webview 那三个 origin）⇒ 别的站点拿不到会话；
//   · **不过 `authMiddleware`** —— 它就是「拿凭证的那条路」，不能要求先有凭证
//     （这正是 `gateway_get_token` 那个死循环的同款陷阱）。
//
//   ⚠️ 浏览器侧拿不到 cookie 时，唯一影响是「跨站」场景；cookie 是
//   `HttpOnly; SameSite=Strict` ⇒ 别的站点即使触发到这条请求也**送不回来**。
app.get('/api/session', originGuard, (c: Context) => {
  setSessionCookie(c);
  return c.json({ ok: true });
});

// ponytail: removed `/api/ceo/prompt` — plan 18 stage 2. CEO chat now
// routes through `/api/employee/ceo/prompt` (see `createCeoSessionViaGateway`
// in apps/desktop/src/services/adapters/pi-gateway.ts). One channel,
// one cancel key, one JSONL — no more drift between comment-claimed
// `clawdao:ceo` and actual `clawdao:employee:ceo` on disk.

// plan 039 (v1.0.29) — list the tools currently registered on an
// employee's session. The renderer uses this to drive the CEO
// 老板页's "extension tool set" badge (replaces the old
// `tools: []` hardcode at ceo-chat-service.ts:1004 — see plan
// 039 P1). Each tool is classified into `native` / `extension`
// / `mcp` via `getToolKind`, and `active` reflects the
// `setActiveToolsByName` state from the most recent prompt
// (false for tools the user temporarily disabled via the
// 能力 dropdown).
//
// Response shape:
//   { tools: Array<{
//       name: string;
//       kind: 'native' | 'extension' | 'mcp';
//       serverId?: string;            // MCP server id (mcp__<serverId>__*)
//       description?: string;         // Pi SDK's tool description, if any
//       active: boolean;              // currently in the active set
//     }> }
// ⭐⭐ **路由注册顺序 = 拆分前的原始顺序**（plan 076 R10 / W1）。
//   拆分只是「把注册代码搬到别的文件」⇒ **注册顺序必须一字不差**，
//   否则 Hono 的匹配顺序会变（`app.get('*')` 兜底必须留在最后）。
//   ⇒ 顺序由 `__tests__/route-inventory.test.ts` 守着（路由集合 72 条不变）。
registerEmployeeRoutes(app);
registerSessionsRoutes(app);
registerSessionManagerRoutes(app);
registerSessionShareRoutes(app);
registerApprovalRoutes(app);
registerMcpRoutes(app);
registerScriptsRoutes(app);
registerMemoryCronRoutes(app);
registerLlmRoutes(app);
registerAuthCrudRoutes(app);
registerSseRoutes(app);
registerTauriProxyRoutes(app);
registerCronRoutes(app);
registerLogsRoutes(app);
registerRuntimeRoutes(app);
// ⭐ fix-34：HTML 产物预览走**独立源**（自带宽松 CSP），不再用 `srcDoc`。
//   见 `routes/preview.ts` 顶部注释（为什么换源、令牌怎么发、越权怎么挡）。
registerPreviewRoutes(app);
// ⭐ v1.0.34 / plan 105 W6 —— 附件落盘（走 IPC 通道 ⇒ 不占 WKWebView 连接池）。
registerUploadRoutes(app);
// ── 静态托管（plan 076 W1）──────────────────────────────────────────────
//
// ⭐ 必须在**所有 /api 路由之后**注册：Hono 按注册顺序匹配，
//   `app.get('*')` 兜底只应该接住「不是 API 的那些路径」。
//
// 落地效果（验收 A1 / A12）：
//   `clawdao gateway start` ⇒ 浏览器打开 http://127.0.0.1:5291/
//   就能拿到完整前端，且**与 API 同源** ⇒ 不需要 CORS。
// ⭐ 包根（`packages/clawdao/` 或 npm 安装目录）—— 必须**先声明**再用，
//   否则 `const` 的 TDZ 会在模块求值时炸（`ReferenceError`）。
//
// ⭐⭐ 2026-10-22 / plan 076 W6：**不能**用 `resolvePath(import.meta.dir, '..', '..')`。
//
//   那个写法只在**源码形态**成立（`src/server/launcher.ts` ⇒ `../..` = 包根）。
//   而桌面端跑的是**打包产物** `bin/launcher.js`
//   ⇒ `import.meta.dir` = `<资源目录>/bin` ⇒ `../..` = **资源目录的上一级**
//   ⇒ `<上一级>/web/` 不存在 ⇒ **内嵌 gateway 永远 503（没有前端）**
//   ⇒ A12 的「切到 gateway 托管的前端」永远等不到可切的目标。
//
//   ⭐ 实测证据：新构建的 ClawDao.app 启动后，日志出现
//   `[GatewayFrontend] gateway :5291 没在发前端 ⇒ 保留打包的 dist（不切换）`
//   且 `GET /` 返回 **503**（资源目录里 `web/index.html` 明明存在）。
//
// ⇒ 改用 `resolvePackageRoot()`：**按 `manifest.json` 向上找**，
//   源码形态、bundle 形态、npm 安装形态**三种都对**。
const PKG_ROOT = resolvePackageRoot();

registerStaticRoutes(app, PKG_ROOT);

// ── startup ──────────────────────────────────────────────────────────

// v1.0.25-pi Stage 2.1 — default to loopback. SSE was bound to
// 0.0.0.0 with predictable topic names (`clawdao:ceo`) and no auth
// (EventSource can't send Authorization headers), so anyone on the
// same network could read the chat stream. Override via HOST env
// var only when you actually need LAN access.
// ⭐ plan 076 W0：把真实端点告诉命令注册表（`gateway_status` 要用它）。
setGatewayEndpoint(PORT, HOST);

async function main() {
  // ⭐⭐ P0-4 —— 先把 service-scoped env 文件读进内存（**只写 process.env**）。
  //
  //   ⚠️ 日志**只记名字、不记值**（打印密钥等于又泄露一次）。
  //   ⚠️ 文件不存在是正常形态（干净装机 / CLI 直接导出 env）⇒ 不报错。
  const serviceEnv = loadServiceScopedEnv();
  if (serviceEnv.error) {
    logger.warn({ path: serviceEnv.path, err: serviceEnv.error }, 'service env 文件读取失败（密钥可能缺失）');
  } else if (serviceEnv.loaded.length > 0) {
    logger.info(
      { path: serviceEnv.path, keys: serviceEnv.loaded },
      'service env 文件已载入内存（值不落日志）',
    );
  }

  // ⭐ v1.0.34 / fix-56 —— 必须先于任何 shell 工具调用补 PATH。
  //   只追加缺失目录（~/.bun/bin、/opt/homebrew/bin、nvm 最新 node…），
  //   不覆盖用户已有的顺序；幂等，重复调用无副作用。
  const shellPath = ensureShellPath();
  if (shellPath.added.length > 0) {
    logger.info({ added: shellPath.added }, 'shell PATH enriched (GUI-launch PATH was missing tool dirs)');
  }

  // ⭐ 2026-12-28：bundle id 由 `net.ddn.clawdao` 改为 `net.clawdao` ⇒ 旧 label 的 LaunchAgent
  //   若还在 `~/Library/LaunchAgents`，开机时会**两边都拉起**（都要 5291）⇒ 抢端口。
  //   ⇒ 启动时删掉那两个确定属于旧标识的 plist（新 label 由桌面端/daemon 自己注册）。
  try {
    if (process.platform === 'darwin') {
      for (const p of legacyLaunchAgentPlistPaths()) {
        if (!existsSync(p)) continue;
        rmSync(p, { force: true });
        logger.warn({ path: p }, '已清理旧标识的 LaunchAgent（net.ddn.clawdao*）');
      }
    }
  } catch (err) {
    logger.warn({ err }, '旧标识 LaunchAgent 清理失败（可忽略；手动删除即可）');
  }

  // ⭐ 2026-12-28：同一次 bundle id 变更里，WKWebView 的 LocalStorage 也按 bundle id 分目录。
  //   正常升级由 Rust 侧（`core/bundle_migration.rs`，先于 WebView）整体复制；这里只兜底
  //   「已经用只迁了主数据目录的构建启动过」的现场 —— 详见 `paths.ts` 的合并一节。
  try {
    const webkit = ensureLegacyWebKitLocalStorageMerged();
    if (webkit.status === 'merged' || webkit.status === 'failed') {
      logger.warn({ status: webkit.status, insertedKeys: webkit.insertedKeys }, `[webkit-localstorage-merge] ${webkit.detail}`);
    }
  } catch (err) {
    logger.warn({ err }, '旧标识 LocalStorage 合并异常（已忽略；不影响启动）');
  }

  logger.info('Starting Pi HTTP Gateway…');

  // ⭐ plan 076 W6：**启动时**打开主数据库。
  //
  //   Rust 侧：`Database::new()` 在应用启动时打开主库并跑 `run_migrations`
  //   （schema + `cleanup_memories_v2_legacy_rows` 存量清理）⇒ 失败即启动失败
  //   （`lib.rs` 里 `.expect("Failed to initialize database")` 直接 panic）。
  //
  //   sidecar 侧此前是**懒打开**（第一条 DB 命令才建库）⇒ 那套存量清理
  //   （Rust DB 层退役后唯一的执行者）根本不会在启动时跑。
  //   ⇒ 这里显式打开一次：清理随之执行；失败 ⇒ **启动中止**（与 Rust 同构）。
  try {
    getMainDb();
    logger.info('主数据库已就绪（共享 schema + memories_v2 存量清理完成）');
  } catch (err) {
    logger.error({ err }, '主数据库打开/迁移失败 ⇒ 启动中止（与 Rust 语义一致）');
    throw err;
  }

  // Initialize Pi runtime
  await init();

  // v1.0.30 runtime-stability fix — one-shot startup sweep of the
  // persistent bus log. A prior version could leave a 100 MB+
  // `agent-server.db` (its prune was a no-op — see
  // `bus-event-log.pruneStaleBusTopics`), and every SSE reconnect
  // then replayed that backlog into the renderer. Prune stale topics
  // + enforce the global row/byte budgets, then shrink the file if
  // enough pages were freed. Non-fatal: a cleanup error must not stop
  // the sidecar from booting.
  try {
    const { pruneBusLogOnStartup } = await import('./bus-event-log');
    const swept = pruneBusLogOnStartup();
    logger.info(swept, 'bus-event-log startup sweep');
  } catch (err) {
    logger.error({ err }, 'bus-event-log startup sweep failed (non-fatal)');
  }

  // ⭐⭐ v1.0.39 / plan 189 —— 图片处理引擎启动自检（真机 2026-12：安装包缺引擎的
  //   wasm ⇒ 所有图片在进模型之前被静默丢弃，而启动日志里一个字都没有）。
  //   非致命：引擎坏了不该阻止 sidecar 启动，但必须在日志里**说出来**。
  try {
    const { ensureImageEngineChecked } = await import('./image-engine-health');
    const engineStatus = await ensureImageEngineChecked();
    if (engineStatus === 'ok') {
      logger.info({ engineStatus }, 'image engine ready');
    } else {
      logger.error(
        { engineStatus },
        '图片处理引擎未加载 ⇒ 所有图片会在进模型之前被丢弃（安装包缺少图片引擎组件；见 plan 189）',
      );
    }
  } catch (err) {
    logger.error({ err }, 'image engine self-check failed (non-fatal)');
  }

  // ⭐⭐ v1.0.39 / plan 189 —— 派工台账收口（真机 2026-12-13：392 条 running
  //   从未关闭 —— 进程被杀时 settled 行永远没写出来）。启动时 inflight 必为空
  //   ⇒ 任何 running 都属于上一世 ⇒ 就地关闭（与读侧 plan 145 同文案）。
  //   非致命：修不动也不能阻止 sidecar 启动。
  try {
    const { repairStaleDispatchLedger } = await import('./extensions/dispatch-ledger-repair');
    const repaired = repairStaleDispatchLedger();
    if (repaired.closed > 0) {
      logger.info(
        repaired,
        'dispatch ledger startup repair: closed stale running/queued rows',
      );
    }
  } catch (err) {
    logger.error({ err }, 'dispatch ledger repair failed (non-fatal)');
  }

  // Start cron service (scheduled task execution)
  startCronService();

  // Start internal memory-system cron (P0 #1 + P0 #2 review follow-ups)
  // — daily-consolidate at 03:00, evict-expired at 04:00, session-extract
  // sweep every 30 minutes. Independent of user-facing scheduled tasks.
  try {
    const { startMemoryCron } = await import('./memory-cron');
    startMemoryCron();
  } catch (err) {
    logger.error({ err }, 'memory-cron failed to start (non-fatal)');
  }

  // ⭐ v1.0.38 / plan 166 W1-2 —— 空间索引的变更监听（watcher）。
  //   失败不许影响启动：cron（每 10 分钟）与检索时的增量刷新都是兜底。
  try {
    const { startSpaceIndexWatcher } = await import('./space-watcher');
    startSpaceIndexWatcher();
  } catch (err) {
    logger.error({ err }, 'space-watcher failed to start (non-fatal)');
  }

  // ⭐ plan 099 Phase 1 —— 客户端遥测上报器（匿名 30 分钟 / 登录 10 分钟）。
  //   ⚠️ 灰度开关：`CLAWDAO_TELEMETRY_ENABLED=1` 才启动。
  //   ⭐ v1.0.37 / plan 164 —— **闸门已由桌面端 spawn 点注入打开**
  //   （`apps/desktop/src-tauri/src/services/embedded.rs` 的 `embedded.rs`：
  //   agent-server 启动时注入 `CLAWDAO_TELEMETRY_ENABLED=1` +
  //   `CLAWDAO_APP_VERSION`（真实版本号））。
  //   ⚠️ 改造前该变量全仓**只被读、从未被写** ⇒ 任何客户端都不上报
  //   ⇒ 平台「客户端数据」页恒为 0（见 plan 164 §0 取证）。
  //   ⚠️ 首启披露（plan 099 / D-2「默认开启 + 非阻断披露」）**已作废**：
  //   v1.0.39 / P0-3 把遥测改成**默认关闭（opt-in）**。
  //   ⭐ 2026-12-13 十五次批注：**不再弹首启同意弹窗** —— 协议全文在「关于」里
  //   随时可查、安装使用即视为同意协议；遥测仍只由用户在 设置 →「隐私与数据」
  //   主动打开开关后才会上传。
  //   ⭐ 真正的门禁在**上传器**里（`telemetry/uploader.ts#flushNow`）：
  //   `hasTelemetryConsent() && uxOptIn` 才可能发，否则 `skipped: 'opt_out'` 并推进游标
  //   ⇒ 即使本闸门开着（桌面端注入 =1），**未同意的用户也一条都不会上报**。
  //   失败只记日志，绝不影响 sidecar 启动；`CLAWDAO_TELEMETRY_DISABLED=1` 可强制关闭。
  if (process.env.CLAWDAO_TELEMETRY_ENABLED === '1'
    && process.env.CLAWDAO_TELEMETRY_DISABLED !== '1') {
    try {
      const { startTelemetryUploader } = await import('./telemetry/uploader');
      startTelemetryUploader();
      logger.info('telemetry uploader started');
    } catch (err) {
      logger.error({ err }, 'telemetry uploader failed to start (non-fatal)');
    }
  }

  // ⭐ plan 099 Phase 3 —— 修复终端 runner（仅受控机器：配对 + repoPath）。
  //   ⭐ v1.0.35 / plan 122 W7 · D1：**不再只看 process.env** ——
  //   桌面端 Tauri 形态没有 CLI daemon 那层 env 注入 ⇒ 改由
  //   `managed-issues/config.ts`（env 优先 + `~/.clawdao/daemon.json`）统一回答。
  try {
    const { issueAgentEnabledSetting } = await import('./managed-issues/config');
    if (issueAgentEnabledSetting() === true) {
      const { startIssueAgentRunner } = await import('./issue-agent/boot');
      const result = await startIssueAgentRunner();
      logger.info({ result }, 'issue agent runner start');
    }
  } catch (err) {
    logger.error({ err }, 'issue agent runner failed to start (non-fatal)');
  }

  // ⭐ v1.0.35 / plan 122 W7 —— **托管承接单编排器（池 B）**。
  //   它是「跨端立即执行 / 私有 issue 定向执行」的常驻执行器：
  //   默认**已配对即自动启动**（显式关掉才不启动）；失败不影响 sidecar 启动。
  try {
    const { startManagedOrchestrator } = await import('./managed-issues/boot');
    const result = await startManagedOrchestrator();
    logger.info({ result }, 'managed orchestrator start');
  } catch (err) {
    logger.error({ err }, 'managed orchestrator failed to start (non-fatal)');
  }

  // ⭐ plan 098 W1 —— 允许 IM 出站事件桥到 18790 总线。只置开关，不建连接；
  //   第一条 `output:gen-ai:chat:*` 到达时才连接。失败只记日志，不影响本地总线。
  //   放在 `Bun.serve` **之前**：HTTP 一可访问就可能有 IM 回复进来，不能漏。
  enableAiriOutboundBridge();
  logger.info('IM outbound bridge armed (bus 18790, lazy connect)');

  // Start Hono server via Bun's native HTTP. Wrap in try/catch so a
  // EADDRINUSE (or any other bind failure) reaches the log instead of
  // dying silently — Rust's healthcheck will then time out and our
  // `Loader startup failed` line gives the user a useful error.
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      port: PORT,
      hostname: HOST,
      fetch: app.fetch,
      // v1.0.30 runtime-stability fix — disable Bun's default 10s
      // idleTimeout. SSE long-poll streams (/api/sse/:topic) are idle
      // between events by design; a finite timeout kills them mid-turn
      // and the webview logs "The network connection was lost" for
      // every dropped frame. See docs/solutions/runtime/
      // runtime-stability-sse-bus.md.
      idleTimeout: SSE_IDLE_TIMEOUT_SEC,
    });
    logger.info({ url: `http://${HOST}:${PORT}` }, 'Bun.serve bound');
  } catch (err) {
    logger.error({ err, port: PORT, host: HOST }, 'Bun.serve FAILED to bind');
    throw err;
  }

  // In-process self-test: prove the server is actually listening right
  // now, before we hand control to the Rust healthcheck. If this fails
  // it means Bun.serve returned successfully but the kernel hasn't yet
  // wired the socket — rare, but costs ~1ms and a single log line.
  try {
    const resp = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    logger.info({ status: resp.status, selfCheck: true }, 'self-test /api/health OK');
  } catch (err) {
    logger.error({ err }, 'self-test /api/health FAILED');
  }
  // Reference the server so it isn't garbage-collected mid-bench.
  void server;

  // Vite-style banner so the operator sees the URL at a glance in the
  // terminal that launched the Tauri app (stdout is inherited). When
  // HOST is loopback we collapse "Local" + the bound address into one
  // line; otherwise we print both. Network addresses are only shown
  // when HOST != loopback, matching Vite's "LAN URL only when bound
  // to a LAN address" rule.
  const localUrl = `http://${HOST === '0.0.0.0' || HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}/`;
  logger.info(`➜  Local:   ${localUrl}`);
  const networkUrls = listNetworkUrls(HOST, PORT);
  for (const url of networkUrls) {
    logger.info(`➜  Network: ${url}`);
  }
  // Helpful: tell devs/dev-tools where the structured log file lives.
  logger.info(`Logs: file=${getLogFilePath()} stdout=inherited`);
  const token = getAuthToken();
  logger.info(`Auth: ${token ? 'token configured' : '(none — dev mode)'}`);

  logger.info('Ready.');
}

/**
 * ⭐ 只在「本模块就是入口」时自动启动服务。
 *
 *   之前是无条件 `main().catch(...)` ⇒ **被 import 时也会起服务**
 *   ⇒ 单测 `import { app } from '../launcher'` 会真的监听端口
 *   （实测：端口被占 + 测试进程被服务拖住）。
 *   ⭐ 与 `src/cli/index.ts` 用的是同一套判断。
 */
function isLauncherEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const { realpathSync } = require('node:fs') as typeof import('node:fs');
    const { pathToFileURL } = require('node:url') as typeof import('node:url');
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isLauncherEntry()) {
  main().catch((err) => {
    console.error('[agent-server] Fatal error:', err);
    process.exit(1);
  });
}