/**
 * managed-issues/config.ts —— 池 B（sidecar 托管编排器）的**运行配置读取口**
 * （v1.0.35 / plan 122 W7 · 修 §10.14.5 D1）。
 *
 * ## 单一真相源在哪
 *
 * 解析/校验/翻译全在 **`shared/daemon-runtime-config.ts`**（纯函数）；
 * 本文件只做两件事：**读文件**（`<configHome>/daemon.json`）+ **给默认值**。
 * ⇒ CLI（生成 daemon 单元文件的 env）与 sidecar（进程内直接读）看到**同一份规则**。
 *
 * ## 为什么 sidecar 也要读文件（不只读 env）
 *
 * 桌面端 Tauri 形态**没有** CLI daemon 那层 env 注入（`planDaemon` 只管 launchd /
 * systemd / 计划任务）。若 sidecar 只认 env ⇒ 桌面用户永远带不进
 * `CLAWDAO_ISSUE_AGENT_ENABLED` / `CLAWDAO_ISSUE_REPO_PATH` ⇒ 「本机在线」是假在线。
 *
 * @module server/managed-issues/config
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import {
  DAEMON_CONFIG_FILENAME,
  MANAGED_POOL_DEFAULTS,
  resolveDaemonRuntimeConfig,
  type DaemonRuntimeConfig,
} from '../../shared/daemon-runtime-config';
import { getClawdaoConfigHome } from '../paths';

/** 配置文件绝对路径（展示 / 报错用）。 */
export function daemonConfigPath(): string {
  return join(getClawdaoConfigHome(), DAEMON_CONFIG_FILENAME);
}

/** 读配置（env 优先）；坏文件/读不到 ⇒ 当作没配置（常驻进程不该起不来）。 */
export function loadDaemonRuntimeConfig(env: Record<string, string | undefined> = process.env): DaemonRuntimeConfig {
  let fileRaw: string | null = null;
  try {
    const file = daemonConfigPath();
    if (existsSync(file)) fileRaw = readFileSync(file, 'utf-8');
  } catch {
    fileRaw = null;
  }
  return resolveDaemonRuntimeConfig({ fileRaw, env });
}

/** 池 B 生效参数（配置 / env / 内置默认值，三者合并后的最终值）。 */
export function managedPoolConfig(env: Record<string, string | undefined> = process.env): {
  maxParallel: number;
  urgentReserve: number;
  pollWaitSeconds: number;
} {
  const config = loadDaemonRuntimeConfig(env);
  return {
    maxParallel: config.managedIssues.maxParallel ?? MANAGED_POOL_DEFAULTS.maxParallel,
    urgentReserve: config.managedIssues.urgentReserve ?? MANAGED_POOL_DEFAULTS.urgentReserve,
    pollWaitSeconds: config.managedIssues.pollWaitSeconds ?? MANAGED_POOL_DEFAULTS.pollWaitSeconds,
  };
}

/**
 * 编排器是否被**显式**开启/关闭。
 *
 * @returns `true` / `false` = 配置或 env 明确指定；`undefined` = 未配置
 *          （由 boot 决定：**已配对即自动启动** —— 跨端闭环的默认体验）
 */
export function managedOrchestratorEnabledSetting(
  env: Record<string, string | undefined> = process.env,
): boolean | undefined {
  return loadDaemonRuntimeConfig(env).managedIssues.enabled;
}

/** 公开 issue 抢单器（修复终端）是否被显式开启。 */
export function issueAgentEnabledSetting(
  env: Record<string, string | undefined> = process.env,
): boolean | undefined {
  return loadDaemonRuntimeConfig(env).issueAgent.enabled;
}

/** 修复终端 runner 的工作副本路径（env 优先于配置文件）。 */
export function issueAgentRepoPathSetting(
  env: Record<string, string | undefined> = process.env,
): string {
  return String(loadDaemonRuntimeConfig(env).issueAgent.repoPath || '').trim();
}
