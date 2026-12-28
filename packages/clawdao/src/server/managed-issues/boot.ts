/**
 * managed-issues/boot.ts —— 托管编排器（池 B）的单例启动/停止
 * （v1.0.35 / plan 122 W7）。
 *
 * ## 启动条件（三个都要满足）
 *
 * 1. **已配对**（`~/.clawdao/issue-agent/credentials.json` 存在设备令牌）——
 *    没凭据就既不能注册实例、也不能长轮询。
 * 2. **没被显式关闭**：配置 `daemon.json` / env 明确 `false` ⇒ 不启动；
 *    **未配置 ⇒ 已配对即自动启动**（跨端闭环的默认体验：桌面端装好登录后
 *    「本机在线」必须是真的，不能要求用户再手动开一个开关）。
 * 3. 本进程是 sidecar 常驻（launcher 里调用）。
 *
 * ## 与公开 issue 抢单器（`issue-agent/boot.ts`）的关系
 *
 * 两者**并存、职责不同**：
 * - `issue-agent/boot.ts` = 修复终端（抢公共 ready 池，产出 patch/draft MR）；
 * - 本文件 = **托管承接单**编排器（只处理服务端定向下发给本机的单，含私有 issue）。
 *
 * ⚠️ 执行**不新建引擎**：`runManaged` 内部创建一次性的 `IssueAgentRunner`，
 * 调用其 `runManagedClaim`（内核 = 既有 `promptEmployee` 无头回合）。
 *
 * @module server/managed-issues/boot
 */
import { IssueAgentClient, type AgentClaim } from '../issue-agent/client';
import { loadCredentials } from '../issue-agent/credentials';
import { ensureInstanceIdentity } from '../issue-agent/instance';
import { IssueAgentRunner, type ManagedRunResult } from '../issue-agent/runner';
import { resolveUnattendedModelPin, unattendedModelPinFields } from '../extensions/unattended-model-pin';
import type { RosterEmployee } from '../extensions/employee-roster';
import { logger } from '../logger';
import type { EmployeePromptRequest, EmployeePromptResponse } from '../pi-runtime';
import { resolveManagedEmployeeId } from './employee';
import {
  issueAgentRepoPathSetting,
  managedOrchestratorEnabledSetting,
  managedPoolConfig,
} from './config';
import {
  ManagedOrchestrator,
  type ManagedOrchestratorStatus,
} from './orchestrator';

let orchestrator: ManagedOrchestrator | null = null;
let startedInstanceId: string | null = null;

export interface StartManagedOrchestratorResult {
  started: boolean;
  reason?: string;
  instanceId?: string;
}

/**
 * ⭐ v1.0.39 / plan 181 —— 「托管回合到底钉没钉模型」的可注入依赖。
 *
 * 为什么要可注入：这条链路**没有渲染层**（无人值守），以前**从来没被单测覆盖过**
 * ⇒ “不钉模型 ⇒ 上游 404”这种退化会静悄悄回来。注入后，
 * `__tests__/plan181-hosted-task-model-pin.test.ts` 能直接钉死行为。
 */
export interface BuildRunManagedDeps {
  /** 注入 `promptEmployee`（缺省动态 import `pi-runtime`）。 */
  promptEmployee?: (
    employeeId: string,
    req: EmployeePromptRequest,
  ) => Promise<EmployeePromptResponse>;
  /** 注入花名册（缺省读库）。 */
  roster?: readonly RosterEmployee[];
}

/**
 * 执行一条托管单：**每次创建一个 runner**（不带跨执行状态 ⇒ 池 B 可并发）。
 *
 * 租约由编排器在调用前尝试获取；`opts.lease=false` ⇒ 无租约降级执行。
 */
export function buildRunManaged(client: IssueAgentClient, deps: BuildRunManagedDeps = {}) {
  return async (
    claim: AgentClaim,
    opts: { workdir: string; lease: boolean; employeeId?: string; sessionId?: string },
  ): Promise<ManagedRunResult> => {
    const promptEmployee = deps.promptEmployee
      ?? (await import('../pi-runtime')).promptEmployee;
    // ⭐ 2026-12-11 —— 执行人**优先用编排器定死的那位**（本机登记 / 服务端
    //   `auto_manage.assigneeId`），没给才回落环境变量与历史兜底。
    //   旧实现只看环境变量 ⇒ 用户在界面上指定的执行人**完全不生效**（静默错配）。
    const employeeId = opts.employeeId || resolveManagedEmployeeId();
    // ⭐⭐⭐ v1.0.39 / plan 181 —— **无人值守回合必须钉选模型**。
    //
    // 真机（2026-12-11）：托管单报 `LLM 请求失败: 404: {"type":"not_found_error"}`。
    //   根因：**这条链路不传 modelProvider/modelName** ⇒ SDK 走
    //   `findInitialModel()` 的兜底分支，从**内置目录**挑了
    //   `deepseek/deepseek-v4-pro`；provider composer 又把用户自配的
    //   provider 级 baseUrl（`…/anthropic`）盖到它身上、保留内置
    //   api（`openai-completions`）⇒ 拼出 `…/anthropic/chat/completions`
    //   ⇒ 上游 404。
    //
    // ⇒ 现在走**与原生派工同一套**钉选（`resolveUnattendedModelPin`，
    //   内部复用 fix-52 的 `resolveDispatchModelPin`）⇒ 拿到的是用户
    //   **自己配过**的模型（models.json 里 api/baseUrl 成对）⇒ 不会混搭。
    const modelPin = resolveUnattendedModelPin({
      employeeId,
      ...(deps.roster ? { roster: deps.roster } : {}),
    });
    if (modelPin) {
      logger.info(
        {
          employeeId,
          provider: modelPin.provider,
          model: modelPin.model,
          source: modelPin.source,
        },
        'managed issue model pin resolved',
      );
    } else {
      // ⚠️ 没有钉选 ⇒ 落进 SDK 的默认模型（可能与用户自配 provider 协议族不一致）
      //   ⇒ **必须留一条可见痕迹**，否则又是一条「不知道为什么会 404」的失败。
      logger.warn(
        { employeeId },
        'managed issue has no model pin (员工与 CEO 都没配模型) — 回落到 sidecar 默认模型',
      );
    }
    const runner = new IssueAgentRunner({
      client,
      repoPath: opts.workdir,
      employeeId,
      prompt: async input => {
        const result = await promptEmployee(employeeId, {
          prompt: input.prompt,
          sessionId: input.sessionId,
          cwd: input.cwd,
          issueMode: true,
          signal: input.signal,
          ...(input.issueToolContext ? { issueToolContext: input.issueToolContext } : {}),
          // ⭐ plan 181 —— 钉了模型就**钉死**（fix-52 的同一条纪律）；
          //   字段展开走**共享实现** `unattendedModelPinFields`（§10 单一机制）。
          ...unattendedModelPinFields(modelPin),
        });
        return {
          success: result.success,
          reply: result.reply,
          error: result.error,
        };
      },
    });
    return runner.runManagedClaim(claim, {
      workdir: opts.workdir,
      lease: opts.lease,
      // ⭐ 每次执行一个会话（编排器给的带 execId 的会话 id）。
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    });
  };
}

/**
 * 启动托管编排器（幂等）。
 *
 * @returns `{started:false, reason}` 而不是抛错 —— 常驻进程的「可选能力」
 *          不该让 sidecar 启动失败。
 */
export async function startManagedOrchestrator(): Promise<StartManagedOrchestratorResult> {
  if (orchestrator?.status().running) {
    return { started: true, instanceId: startedInstanceId ?? undefined };
  }
  if (managedOrchestratorEnabledSetting() === false) {
    return { started: false, reason: 'disabled' };
  }
  const cred = loadCredentials();
  if (!cred) return { started: false, reason: 'not-paired' };

  const identity = ensureInstanceIdentity(cred.deviceName);
  const client = new IssueAgentClient({ baseUrl: cred.serverUrl, token: cred.deviceToken });
  const pool = managedPoolConfig();
  const defaultWorkdir = issueAgentRepoPathSetting();

  orchestrator = new ManagedOrchestrator({
    client,
    instanceId: identity.instanceId,
    deviceName: cred.deviceName || identity.deviceName,
    pool,
    defaultWorkdir,
    runManaged: buildRunManaged(client),
    log: (event, payload) => logger.info({ event, ...(payload || {}) }, `managed-orchestrator: ${event}`),
  });
  const result = await orchestrator.start();
  startedInstanceId = identity.instanceId;
  logger.info(
    { instanceId: identity.instanceId, pool, defaultWorkdir, result },
    'managed orchestrator started',
  );
  return { started: result.started, instanceId: identity.instanceId };
}

/** 停止编排器（不吊销凭据）。 */
export function stopManagedOrchestrator(): void {
  orchestrator?.stop();
  orchestrator = null;
  startedInstanceId = null;
}

/** 编排器状态（未启动 ⇒ `null`；命令面用 `null` 表示「本机执行器未上报」）。 */
export function managedOrchestratorStatus(): ManagedOrchestratorStatus | null {
  if (!orchestrator) return null;
  return orchestrator.status();
}

/** 已启动的编排器实例（命令面 enqueue/wake 用；未启动 ⇒ `null`）。 */
export function getManagedOrchestrator(): ManagedOrchestrator | null {
  return orchestrator;
}

/** 测试用：直接注入一个编排器（不碰凭据/网络）。 */
export function _setManagedOrchestratorForTests(next: ManagedOrchestrator | null): void {
  orchestrator = next;
}
