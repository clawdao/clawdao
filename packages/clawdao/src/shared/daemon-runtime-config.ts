/**
 * shared/daemon-runtime-config.ts —— **常驻 daemon 运行配置**的唯一解析器
 * （v1.0.35 / plan 122 W7 · 修 §10.14.5 **D1**）。
 *
 * ## 它修的是什么
 *
 * `cli/daemon.ts` 生成的 launchd / systemd / 计划任务单元里，env 过去**只有**
 * `{ PORT, HOST }`（`daemon.ts:118`）⇒ `CLAWDAO_ISSUE_AGENT_ENABLED` /
 * `CLAWDAO_ISSUE_REPO_PATH` **带不进去** ⇒ 常驻进程里 issue runner 与托管编排器
 * 都不启动 ⇒ 「本机在线」是**假在线**（服务端下发的单没人接）。
 *
 * ## 为什么是**配置单一份**
 *
 * 三条路径要看到同一份规则：
 *   ① CLI `clawdao daemon install` —— 把配置**翻译成 env** 写进单元文件；
 *   ② sidecar 进程启动（桌面端 Tauri 形态**没有** env 注入）—— 直接读配置文件；
 *   ③ 测试 —— 传字符串进来，不碰磁盘。
 * ⇒ 解析/校验/翻译**只有这一份实现**（纯函数，零 fs），三层各自只做「读文件」3 行。
 *
 * 配置文件：`<configHome>/config.json`（即 `~/.clawdao/config.json` —— **复用 CLI 已有的
 * 那份配置**（`clawdao config set` 可直接写），不新造第二个配置文件）：
 *
 * ```jsonc
 * {
 *   "issueAgent":    { "enabled": true, "repoPath": "/path/to/repo" },
 *   "managedIssues": { "enabled": true, "maxParallel": 2, "urgentReserve": 1, "pollWaitSeconds": 25 }
 * }
 * ```
 *
 * ⚠️ **env 优先于文件**（运维临时覆盖的常规语义）；两者都没给 ⇒ 字段为 `undefined`
 * （由各调用方给默认值，本模块不替业务做「默认开/关」的决定）。
 *
 * @module shared/daemon-runtime-config
 */

/** 常驻修复终端（公开 issue 抢单器）开关。 */
export interface IssueAgentRuntimeConfig {
  /** `true` ⇒ 常驻进程启动 runner；`undefined` ⇒ 未配置（保持历史默认：不启动）。 */
  enabled?: boolean;
  /** runner 的工作副本路径（`CLAWDAO_ISSUE_REPO_PATH` 等价物）。 */
  repoPath?: string;
}

/**
 * ⭐ 池 B（sidecar 托管编排器）的运行参数。
 *
 * ⚠️ **这是「池 B」**：前端 `taskQueue` 是**池 A**，两个池各自计数、UI 分开标注
 * （方案 §10.14.7 —— 不假装是一个池）。设计目标是「规则参数统一放服务端」；
 * 服务端规则端点落地前，这里是**唯一一份**本地规则来源（配置单一份，env 可覆盖）。
 */
export interface ManagedIssuesRuntimeConfig {
  /** `undefined` ⇒ 未配置（调用方决定：已配对即自动启动）。 */
  enabled?: boolean;
  /** 池 B 并发上限。 */
  maxParallel?: number;
  /** 紧急预留槽（「立即执行」可突破普通闸门占用的名额）。 */
  urgentReserve?: number;
  /** 服务端定向长轮询的 `wait` 秒数（服务端 clamp 到 [0,30]）。 */
  pollWaitSeconds?: number;
}

export interface DaemonRuntimeConfig {
  issueAgent: IssueAgentRuntimeConfig;
  managedIssues: ManagedIssuesRuntimeConfig;
}

/** 池 B 的内置默认值（配置/ env 都没有时用）。 */
export const MANAGED_POOL_DEFAULTS = {
  maxParallel: 2,
  urgentReserve: 1,
  pollWaitSeconds: 25,
} as const;

/**
 * ⭐ 配置文件 = CLI 已有的 `~/.clawdao/config.json`（`clawdao config get|set` 的落点）。
 *
 * 为什么复用它而不新建 `daemon.json`：配置入口**只能有一个**，否则用户改了一份、
 * 进程读另一份 ⇒ 又是一次「同一份真相源被漏掉一处」。
 */
export const DAEMON_CONFIG_FILENAME = 'config.json';

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : (typeof value === 'number' ? value : NaN);
  if (!Number.isFinite(n)) return undefined;
  const i = Math.floor(n);
  return i > 0 ? i : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : (typeof value === 'number' ? value : NaN);
  if (!Number.isFinite(n)) return undefined;
  const i = Math.floor(n);
  return i >= 0 ? i : undefined;
}

function boolOf(value: unknown): boolean | undefined {
  if (value === true || value === 'true' || value === '1' || value === 1) return true;
  if (value === false || value === 'false' || value === '0' || value === 0) return false;
  return undefined;
}

function strOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  // 「字面量 undefined / null」不是合法配置（历史踩坑：env 赋值 undefined 会变成字符串）
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return undefined;
  return trimmed;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * 解析一份配置对象（**容错**：坏字段一律忽略，不抛）。
 *
 * @param raw `JSON.parse` 之后的对象（或任意值）
 */
export function parseDaemonRuntimeConfig(raw: unknown): DaemonRuntimeConfig {
  const root = recordOf(raw);
  const issueAgentRaw = recordOf(root.issueAgent);
  const managedRaw = recordOf(root.managedIssues);

  const out: DaemonRuntimeConfig = {
    issueAgent: {},
    managedIssues: {},
  };

  const issueEnabled = boolOf(issueAgentRaw.enabled);
  if (issueEnabled !== undefined) out.issueAgent.enabled = issueEnabled;
  const repoPath = strOf(issueAgentRaw.repoPath);
  if (repoPath) out.issueAgent.repoPath = repoPath;

  const managedEnabled = boolOf(managedRaw.enabled);
  if (managedEnabled !== undefined) out.managedIssues.enabled = managedEnabled;
  const maxParallel = positiveInt(managedRaw.maxParallel);
  if (maxParallel !== undefined) out.managedIssues.maxParallel = maxParallel;
  const urgentReserve = nonNegativeInt(managedRaw.urgentReserve);
  if (urgentReserve !== undefined) {
    const cap = maxParallel ?? MANAGED_POOL_DEFAULTS.maxParallel;
    // 预留槽不能把普通闸门挤成 0 ⇒ 夹在 [0, maxParallel-1]。
    out.managedIssues.urgentReserve = Math.min(urgentReserve, Math.max(0, cap - 1));
  }
  const pollWait = positiveInt(managedRaw.pollWaitSeconds);
  if (pollWait !== undefined) out.managedIssues.pollWaitSeconds = Math.min(30, pollWait);

  return out;
}

/** env 覆盖（与配置文件同名的语义；只认白名单键）。 */
export function parseDaemonRuntimeConfigEnv(
  env: Record<string, string | undefined>,
): DaemonRuntimeConfig {
  const out: DaemonRuntimeConfig = { issueAgent: {}, managedIssues: {} };
  const issueEnabled = boolOf(env.CLAWDAO_ISSUE_AGENT_ENABLED);
  if (issueEnabled !== undefined) out.issueAgent.enabled = issueEnabled;
  const repoPath = strOf(env.CLAWDAO_ISSUE_REPO_PATH);
  if (repoPath) out.issueAgent.repoPath = repoPath;

  const managedEnabled = boolOf(env.CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED);
  if (managedEnabled !== undefined) out.managedIssues.enabled = managedEnabled;
  const maxParallel = positiveInt(env.CLAWDAO_MANAGED_MAX_PARALLEL);
  if (maxParallel !== undefined) out.managedIssues.maxParallel = maxParallel;
  const urgentReserve = nonNegativeInt(env.CLAWDAO_MANAGED_URGENT_RESERVE);
  if (urgentReserve !== undefined) out.managedIssues.urgentReserve = urgentReserve;
  const pollWait = positiveInt(env.CLAWDAO_MANAGED_POLL_WAIT_SECONDS);
  if (pollWait !== undefined) out.managedIssues.pollWaitSeconds = Math.min(30, pollWait);
  return out;
}

/** 合并：**env 优先**于文件；未给的字段保持 `undefined`。 */
export function mergeDaemonRuntimeConfigs(
  fileConfig: DaemonRuntimeConfig,
  envConfig: DaemonRuntimeConfig,
): DaemonRuntimeConfig {
  const merge = <T extends object>(a: T, b: T): T => {
    const out = { ...a } as Record<string, unknown>;
    for (const [ key, value ] of Object.entries(b)) {
      if (value !== undefined) out[key] = value;
    }
    return out as unknown as T;
  };
  return {
    issueAgent: merge(fileConfig.issueAgent, envConfig.issueAgent),
    managedIssues: merge(fileConfig.managedIssues, envConfig.managedIssues),
  };
}

/**
 * ⭐ 主入口：`fileRaw`（配置文件原文，可空）+ `env` ⇒ 合并后的配置。
 *
 * 坏 JSON ⇒ **当作没配置**（不抛）——常驻进程不该因为一个手写坏的文件起不来。
 */
export function resolveDaemonRuntimeConfig(input: {
  fileRaw?: string | null;
  env?: Record<string, string | undefined>;
}): DaemonRuntimeConfig {
  let fileConfig: DaemonRuntimeConfig = { issueAgent: {}, managedIssues: {} };
  if (input.fileRaw) {
    try {
      fileConfig = parseDaemonRuntimeConfig(JSON.parse(input.fileRaw) as unknown);
    } catch {
      fileConfig = { issueAgent: {}, managedIssues: {} };
    }
  }
  const envConfig = parseDaemonRuntimeConfigEnv(input.env ?? {});
  return mergeDaemonRuntimeConfigs(fileConfig, envConfig);
}

/**
 * 把配置**翻译成 daemon 单元文件里的 env**（plan 122 W7 · D1 的落点）。
 *
 * ⭐ 只输出**有值**的键 ⇒ 单元文件里不出现空 env（空 `CLAWDAO_ISSUE_REPO_PATH`
 * 比没有更糟：会让人以为配置生效了）。`undefined` 的字段不写键。
 */
export function daemonRuntimeConfigEnv(config: DaemonRuntimeConfig): Record<string, string> {
  const env: Record<string, string> = {};
  if (config.issueAgent.enabled !== undefined) {
    env.CLAWDAO_ISSUE_AGENT_ENABLED = config.issueAgent.enabled ? '1' : '0';
  }
  if (config.issueAgent.repoPath) env.CLAWDAO_ISSUE_REPO_PATH = config.issueAgent.repoPath;
  if (config.managedIssues.enabled !== undefined) {
    env.CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED = config.managedIssues.enabled ? '1' : '0';
  }
  if (config.managedIssues.maxParallel !== undefined) {
    env.CLAWDAO_MANAGED_MAX_PARALLEL = String(config.managedIssues.maxParallel);
  }
  if (config.managedIssues.urgentReserve !== undefined) {
    env.CLAWDAO_MANAGED_URGENT_RESERVE = String(config.managedIssues.urgentReserve);
  }
  if (config.managedIssues.pollWaitSeconds !== undefined) {
    env.CLAWDAO_MANAGED_POLL_WAIT_SECONDS = String(config.managedIssues.pollWaitSeconds);
  }
  return env;
}
