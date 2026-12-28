/**
 * issue-agent/runner.ts —— 修复终端主循环（plan 099 / Phase 3）
 *
 * 流程：claim（长轮询）→ 建会话 → promptEmployee(issueMode) → heartbeat 续租
 *       → 公开进展/结案申请 → release。
 *
 * ⚠️ 这里**不直接调用 issue 工具**：agent 的工具在后续扩展里注册；
 *    本模块只负责「怎么把 issue 变成一次可中止的员工回合」。
 *
 * ⭐ v1.0.35 / plan 122 W7 —— 新增**托管承接单**执行入口 `runManagedClaim`：
 *   - 复用同一份回合内核（`runCore`）：prompt / 租约心跳 / 产物采集 / 评论 / release
 *     **只有一处实现**，`runClaim` 与 `runManagedClaim` 是它的两种配置；
 *   - 托管单的执行 `cwd` = 该单的**工作目录**（D2：一条 feedback 可能指向别的产品/仓库）；
 *   - **无租约降级**：服务端 `POST …/lease` 未上线 / 402/404 时，仍能跑完无头回合
 *     （只是不发评论、不 release）⇒ **绝不伪造租约**（Lead 裁决 1）。
 *
 * @module server/issue-agent/runner
 */
import type { AgentClaim, IssueAgentClient } from './client';
import { clearLease, setLease } from './lease';
import {
  collectFixArtifact,
  createDraftMr,
  type DraftMr,
  type FixArtifact,
} from './artifact';

export interface PromptResultLike {
  success: boolean;
  reply?: string;
  error?: string;
}

export interface IssueAgentRunnerDeps {
  client: Pick<IssueAgentClient, 'claim' | 'heartbeat' | 'release' | 'comment' | 'ask' | 'progress' | 'requestClose' | 'triage'>;
  prompt: (input: {
    prompt: string;
    sessionId: string;
    cwd: string;
    issueMode: boolean;
    signal: AbortSignal;
    /** ⭐ 无租约降级时**不传**（托管单的服务端 `/lease` 未上线时）。 */
    issueToolContext?: {
      client: IssueAgentRunnerDeps['client'];
      publicNo: string;
      leaseToken: string;
    };
  }) => Promise<PromptResultLike>;
  employeeId?: string;
  /** triage = 只分诊/提问；fix = 修代码。 */
  mode?: 'triage' | 'fix';
  repoPath: string;
  /** 测试注入；默认采集真实 git patch。 */
  artifact?: (input: { repoPath: string; publicNo: string }) => Promise<FixArtifact | null>;
  /** 测试注入；默认按 env 决定是否创建 GitLab draft MR。 */
  draftMr?: (input: {
    repoPath: string;
    publicNo: string;
    title: string;
    description: string;
  }) => Promise<DraftMr | null>;
  claimWaitSeconds?: number;
  heartbeatMs?: number;
  pollMs?: number;
}

/** `runManagedClaim` 的输入。 */
export interface ManagedRunOptions {
  /** ⭐ D2 —— 该单的**工作目录**（执行 cwd）；缺省由调用方回落到 `CLAWDAO_ISSUE_REPO_PATH`。 */
  workdir: string;
  /**
   * 是否拿到了服务端签发的租约。
   * - `true` ⇒ 心跳 / 评论 / release 全走（与 `runClaim` 同一份内核）；
   * - `false` ⇒ **无租约降级执行**：只跑无头回合 + 本地状态，不伪造 leaseToken。
   */
  lease?: boolean;
  /**
   * ⭐ 2026-12-11 —— **本次执行的会话 id**（缺省回落历史的固定 `managed-<publicNo>`）。
   *
   * 编排器每次执行都会给一个带 `execId` 的会话 id ⇒ **一次执行一个会话**
   * （与定时任务同一模型）⇒ 执行历史点第 N 次看到的就是第 N 次的对话。
   */
  sessionId?: string;
}

export interface ManagedRunResult {
  success: boolean;
  reply?: string;
  error?: string;
  /** 本机采集到的 patch 证据（托管单不上报服务端，只落本地）。 */
  artifact: FixArtifact | null;
}

export function buildIssuePrompt(claim: AgentClaim, repoPath: string, mode: 'triage' | 'fix' = 'fix'): string {
  const issue = claim.issue;
  const context = claim.context || {};
  if (mode === 'triage') {
    return [
      '你是 ClawDao 官方分诊助手，正在处理一个**新公开 issue**。',
      '你的任务：判断类型/优先级、查重、决定是否需要作者补充信息。**不要修改代码**。',
      '',
      '## 硬规则',
      '1. 不要调用 ask_user_question；需要信息时调用 `issue_triage` 的 questions 字段（一次问清，最多 10 条）。',
      '2. 信息足够 ⇒ 调用 `issue_triage` 只设 priority/labels/type，让它进入 ready 等修复者。',
      '3. 明显重复 ⇒ 调用 `issue_triage` 设 duplicateOf（公开编号）。',
      '4. 不要写公开评论刷屏；分诊结果由 issue_triage 落库。',
      '',
      '## Issue',
      `- 编号：${issue.publicNo}`,
      `- 类型：${issue.type}`,
      `- 标题：${issue.title}`,
      '',
      '### 正文',
      issue.bodyMd || '（无正文）',
      '',
      '### 环境（脱敏）',
      JSON.stringify(issue.env || {}, null, 2),
      '',
      '### 已知回答',
      JSON.stringify(issue.answers || {}, null, 2),
      '',
      '完成后调用 issue_triage；不要询问用户。',
    ].join('\n');
  }
  return [
    '你是 ClawDao 官方修复工程师，正在处理一个**公开 issue**。',
    `仓库工作区：${repoPath}`,
    '',
    '## 硬规则',
    '1. 不要调用 ask_user_question。需要信息时在最终回复里说明「需要补充什么」，由分诊助手去 issue 里问。',
    '2. 只改当前 issue 相关的最小范围；不要改主分支、不要 merge。',
    '3. 必须跑相关测试；失败不要提交结论。',
    '4. 最终回复用 Markdown，包含：根因 / 改动 / 测试 / 风险 / 建议修复版本。',
    '',
    '## Issue',
    `- 编号：${issue.publicNo}`,
    `- 类型：${issue.type}`,
    `- 优先级：P${issue.priority ?? 2}`,
    `- 标题：${issue.title}`,
    '',
    '### 正文',
    issue.bodyMd || '（无正文）',
    '',
    '### 环境（脱敏）',
    JSON.stringify(issue.env || {}, null, 2),
    '',
    '### 评论/上下文',
    JSON.stringify(context.comments || [], null, 2).slice(0, 8000),
    '',
    '### 已知回答',
    JSON.stringify(issue.answers || {}, null, 2),
    '',
    '### 已知崩溃摘要（私有，不要原样贴到公开评论）',
    JSON.stringify(context.crash || {}, null, 2).slice(0, 4000),
    '',
    '完成后直接给出结论；不要询问用户。',
  ].join('\n');
}

/**
 * ⭐ **托管承接单**的回合提示词（plan 122 W7 · D2）。
 *
 * 与 `buildIssuePrompt` 的三点差别（都来自方案）：
 * 1. 不说「公开 issue」——托管单可能是**私有 issue**，也可能是别的产品/仓库；
 * 2. 明确给出**工作目录**，并要求只改这个目录（D2：一条反馈可能指向别的产品）；
 * 3. 不承诺「评论/结案」能力（无租约降级时没有 issue 工具）——只要求产出结论。
 *
 * ⭐⭐ plan 047 §9（用户 2026-12-10 确认）—— **结论标记**：
 * 无人值守回合结束后，runner 要**自动回写**（结案申请 / 追问 / 失败原因），
 * 判据必须**结构化**（不能靠猜回复的语气）⇒ 要求第一行固定结论标记，
 * runner 用 `parseManagedConclusion` 解析。
 */
export function buildManagedIssuePrompt(claim: AgentClaim, workdir: string): string {
  const issue = claim.issue;
  const context = claim.context || {};
  return [
    '你正在处理一条**已托管给本机 ClawDao 执行**的 issue。',
    `工作目录（只在其中改动）：${workdir}`,
    '',
    '## 硬规则',
    '1. 不要调用 ask_user_question（无人值守回合）。需要信息时在最终回复里写清「需要补充什么」。',
    '2. **只在给定工作目录内改动**，最小范围；不要改主分支、不要 merge、不要 push。',
    '3. 必须跑相关测试；失败不要给出「已完成」结论。',
    '4. 最终回复用 Markdown，包含：根因 / 改动 / 测试 / 风险 / 建议修复版本。',
    '5. 最终回复的**第一行**必须是结论标记（三选一，格式固定，独占一行）：',
    '   - `[结论:已完成]` —— 修复完成、相关测试通过；',
    '   - `[结论:需补充信息]` —— 条件不足无法继续；随后写清「需要补充什么」（列出缺失项，让作者能照着补）；',
    '   - `[结论:执行失败]` —— 尝试过但失败；写明失败原因（人话，让作者能理解）。',
    '',
    '## Issue',
    `- 编号：${issue.publicNo}`,
    `- 类型：${issue.type}`,
    `- 优先级：P${issue.priority ?? 2}`,
    `- 标题：${issue.title}`,
    '',
    '### 正文',
    issue.bodyMd || '（无正文）',
    '',
    '### 环境（脱敏）',
    JSON.stringify(issue.env || {}, null, 2),
    '',
    '### 评论/上下文',
    JSON.stringify(context.comments || [], null, 2).slice(0, 8000),
    '',
    '### 已知回答',
    JSON.stringify(issue.answers || {}, null, 2),
    '',
    '### 已知崩溃摘要（不要原样贴到公开评论）',
    JSON.stringify(context.crash || {}, null, 2).slice(0, 4000),
    '',
    '完成后直接给出结论；不要询问用户。',
  ].join('\n');
}

/**
 * ⭐⭐ plan 047 §9 —— **托管回合结论解析**（纯函数，守卫直接测它）。
 *
 * 托管回合是无人值守的 ⇒ 结束后 runner 要自动回写（结案 / 追问 / 失败），
 * 判据不能靠猜语气 ⇒ 提示词要求第一行固定结论标记，这里解析它。
 *
 * - 标记必须是**第一个非空行**且独占一行（格式见 `buildManagedIssuePrompt` 规则 5）；
 * - `body` = 去掉标记行后的正文（评论时不再重复标记）；
 * - 无标记 ⇒ `unknown`（保守：只评论，不自动结案/追问 —— 宁可人看一眼，不可误判）。
 */
export type ManagedConclusionKind = 'done' | 'need_info' | 'failed' | 'unknown';

export function parseManagedConclusion(reply: string): {
  kind: ManagedConclusionKind;
  body: string;
} {
  const lines = String(reply || '').split('\n');
  let markerIndex = -1;
  for (let i = 0; i < lines.length && i < 3; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^\[结论:(已完成|需补充信息|执行失败)\]$/.test(trimmed)) markerIndex = i;
    break;
  }
  if (markerIndex < 0) {
    return { kind: 'unknown', body: String(reply || '').trim() };
  }
  const marker = lines[markerIndex].trim();
  const kind: ManagedConclusionKind = marker === '[结论:已完成]'
    ? 'done'
    : marker === '[结论:需补充信息]'
      ? 'need_info'
      : 'failed';
  const body = lines
    .slice(markerIndex + 1)
    .join('\n')
    .trim();
  return { kind, body };
}

/**
 * 从「需补充信息」回复里提取追问内容（纯函数）。
 *
 * 服务端 `ask` 的问题形状是 `{ key, label, type? }`（key 只能字母数字 `_.-`）；
 * 无人值守回合只有一段自由文本 ⇒ 提取「需要补充」小节（没有就整段），截到 200 字
 * 作为**单个**问题的 label（key 固定 `missing_info`，作者在网页端按问题补充）。
 */
export function buildMissingInfoQuestion(body: string): Array<Record<string, unknown>> {
  const text = String(body || '');
  const match = text.match(/需要补充[\s\S]*/);
  const label = (match ? match[0] : text).replace(/^需要补充[:：]?\s*/, '').trim().slice(0, 200);
  return [
    {
      key: 'missing_info',
      label: label || '请补充问题的更多信息（环境、复现步骤、期望与实际表现）',
      type: 'text',
    },
  ];
}

/** `runCore` 的配置（两种入口只在参数上有差别 ⇒ 内核只有一份）。 */
interface RunCoreOptions {
  cwd: string;
  promptText: string;
  sessionId: string;
  /** 有租约 ⇒ 登记/心跳/评论/release 全走。 */
  leaseEnabled: boolean;
  /** 结果是否发 issue 评论（需要租约）。 */
  commentOnResult: boolean;
  /** 是否采集 git patch 产物（默认 true）。 */
  collectArtifact?: boolean;
  /**
   * ⭐⭐ plan 047 §9 —— **收尾规则**（仅托管单 + 有租约时启用）：
   * 已完成 ⇒ 自动申请结案（→ 待验证）；需补充信息 ⇒ 自动 ask（→ 待补充）；
   * 执行失败 / 无标记 ⇒ 只评论（失败原因已在回复里）。
   */
  closureRules?: boolean;
}

export class IssueAgentRunner {
  private deps: IssueAgentRunnerDeps;
  private running = false;
  private currentAbort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: IssueAgentRunnerDeps) {
    this.deps = deps;
  }

  /** 单次 claim + 执行；返回是否领到任务（测试用）。 */
  async runOnce(): Promise<boolean> {
    const claim = await this.deps.client.claim({
      wait: this.deps.claimWaitSeconds ?? 25,
      capabilities: this.deps.mode === 'triage' ? [ 'triage' ] : [ 'fix' ],
      repoScopes: [ 'clawdao' ],
      maxConcurrent: 1,
    });
    if (!claim) return false;
    await this.runClaim(claim);
    return true;
  }

  async runClaim(claim: AgentClaim): Promise<void> {
    await this.runCore(claim, {
      cwd: this.deps.repoPath,
      promptText: buildIssuePrompt(claim, this.deps.repoPath, this.deps.mode || 'fix'),
      sessionId: `issue-${claim.issue.publicNo}`,
      leaseEnabled: true,
      commentOnResult: true,
    });
  }

  /**
   * ⭐ **托管承接单**执行入口（plan 122 W7）。
   *
   * 与 `runClaim` 共用同一份内核（`runCore`），差别只有三处：
   * `cwd` = 该单工作目录 / 提示词是托管版 / 允许**无租约降级**。
   */
  async runManagedClaim(claim: AgentClaim, opts: ManagedRunOptions): Promise<ManagedRunResult> {
    const leaseEnabled = Boolean(opts.lease && claim.leaseToken);
    return this.runCore(claim, {
      cwd: opts.workdir,
      promptText: buildManagedIssuePrompt(claim, opts.workdir),
      // ⭐ 2026-12-11 —— 调用方给了就**用它的**（每次执行一个会话）；没给才回落历史形态。
      sessionId: opts.sessionId || `managed-${claim.issue.publicNo}`,
      leaseEnabled,
      commentOnResult: leaseEnabled,
      // ⭐ plan 047 §9：收尾规则只在「有租约」时启用（ask / requestClose 都要租约）。
      closureRules: leaseEnabled,
    });
  }

  private async runCore(claim: AgentClaim, opts: RunCoreOptions): Promise<ManagedRunResult> {
    const { client } = this.deps;
    const { publicNo } = claim.issue;
    const abort = new AbortController();
    this.currentAbort = abort;
    let artifact: FixArtifact | null = null;

    // ⭐ 租约登记进**设备侧登记表**（plan 099 §22 W-B）：
    //   「当前这台设备持有哪条租约」只有一份答案 ⇒ UI 与 runner 不会各说各话。
    //   登记表的租约令牌**只存在 sidecar 内存**，不会流向渲染进程。
    //   ⚠️ 无租约降级时**不登记**（否则 `issue_agent_status.leases` 会出现一条假租约）。
    if (opts.leaseEnabled) {
      setLease({
        publicNo,
        leaseToken: claim.leaseToken,
        leaseExpiresAt: claim.leaseExpiresAt,
        claimedAt: new Date().toISOString(),
      });
      this.heartbeatTimer = setInterval(() => {
        void client.heartbeat(publicNo, claim.leaseToken)
          .then(result => {
            if (result?.cancel) {
              abort.abort();
              void client.comment(publicNo, claim.leaseToken, '收到停止指令，正在中止修复。').catch(() => {});
            }
          })
          .catch(() => {
            // 租约丢了/网络抖动：让回合自己结束，finally 会 release（失败也不阻塞）
          });
      }, this.deps.heartbeatMs ?? 60_000);
    }

    try {
      const result = await this.deps.prompt({
        prompt: opts.promptText,
        sessionId: opts.sessionId,
        cwd: opts.cwd,
        issueMode: true,
        signal: abort.signal,
        ...(opts.leaseEnabled
          ? {
            issueToolContext: {
              client: this.deps.client,
              publicNo,
              leaseToken: claim.leaseToken,
            },
          }
          : {}),
      });

      if (result.success) {
        // ⭐ plan 047 §9 —— 先解析结论标记（托管提示词要求第一行固定标记）；
        // 评论里不再重复标记行；无标记（unknown）⇒ 原样评论。
        const conclusion = parseManagedConclusion(result.reply || '');
        const summary = (conclusion.body || result.reply || '修复回合已结束。').slice(0, 6000);

        // 修复产物：patch 证据（内部）+ 可选 draft MR（显式 env 才启用）。
        if (opts.collectArtifact !== false && (this.deps.mode || 'fix') !== 'triage') {
          try {
            artifact = await (this.deps.artifact || collectFixArtifact)({
              repoPath: opts.cwd,
              publicNo,
            });
            if (artifact && artifact.changedFiles.length > 0 && opts.leaseEnabled) {
              await client.comment(
                publicNo,
                claim.leaseToken,
                `修复产物：${artifact.changedFiles.length} 个文件\n${artifact.diffStat}\npatch: ${artifact.patchPath}`,
                'internal',
              );
              try {
                const mr = await (this.deps.draftMr || createDraftMr)({
                  repoPath: opts.cwd,
                  publicNo,
                  title: `${publicNo} ${claim.issue.title}`.slice(0, 200),
                  description: `${summary}\n\nRefs ${publicNo}`,
                });
                if (mr) {
                  await client.comment(
                    publicNo,
                    claim.leaseToken,
                    `Draft MR：${mr.webUrl}`,
                  );
                }
              } catch (error) {
                await client.comment(
                  publicNo,
                  claim.leaseToken,
                  `Draft MR 创建失败：${(error instanceof Error ? error.message : String(error)).slice(0, 1000)}`,
                  'internal',
                ).catch(() => {});
              }
            }
          } catch (error) {
            if (opts.leaseEnabled) {
              await client.comment(
                publicNo,
                claim.leaseToken,
                `修复产物采集失败：${(error instanceof Error ? error.message : String(error)).slice(0, 1000)}`,
                'internal',
              ).catch(() => {});
            }
          }
        }

        // ⭐⭐ plan 047 §9（用户 2026-12-10 确认）—— **收尾规则**（仅托管单 + 有租约）：
        //   已完成 ⇒ 自动申请结案（→ 待验证，平台审批后才完成 —— 不直接置已完成）；
        //   需补充信息 ⇒ 自动 ask（→ 待补充信息，作者补充后重新入池）；
        //   执行失败 / 无标记 ⇒ 只评论（失败原因已在结论评论里）。
        //   ⭐ agent 在回合内自己调过 issue_request_close ⇒ 服务端会拒绝重复申请；
        //     收尾失败只记 internal 评论，**不阻塞、不回滚**（不能让收尾吃掉执行成果）。
        if (opts.commentOnResult) {
          await client.comment(publicNo, claim.leaseToken, summary);
        }
        if (opts.closureRules && opts.commentOnResult) {
          const token = claim.leaseToken;
          if (conclusion.kind === 'done') {
            try {
              await client.requestClose(publicNo, token, {
                summary: summary.slice(0, 2000),
                source: 'managed-runner',
                hasArtifact: Boolean(artifact && artifact.changedFiles.length > 0),
              });
            } catch (error) {
              const msg = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
              await client.comment(publicNo, token, `自动结案申请未成功（结论评论已保留）：${msg}`, 'internal').catch(() => {});
            }
          } else if (conclusion.kind === 'need_info') {
            try {
              await client.ask(publicNo, token, buildMissingInfoQuestion(conclusion.body));
            } catch (error) {
              const msg = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
              await client.comment(publicNo, token, `自动追问未成功（缺失信息见结论评论）：${msg}`, 'internal').catch(() => {});
            }
          }
        }
        return {
          success: true,
          reply: result.reply,
          artifact,
        };
      }

      const reason = (result.error || '未知错误').slice(0, 2000);
      if (opts.commentOnResult) {
        await client.comment(publicNo, claim.leaseToken, `修复中止：${reason}`);
      }
      return { success: false, error: result.error, artifact };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (opts.leaseEnabled) {
        try {
          await client.comment(publicNo, claim.leaseToken, `修复异常：${reason.slice(0, 2000)}`);
        } catch {
          // 连评论都发不出去：只释放租约
        }
      }
      return { success: false, error: reason, artifact };
    } finally {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
      this.currentAbort = null;
      if (opts.leaseEnabled) {
        clearLease(publicNo);
        await client.release(publicNo, claim.leaseToken, 'runner-finished').catch(() => {});
      }
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      try {
        const worked = await this.runOnce();
        if (!worked) {
          await new Promise(resolve => setTimeout(resolve, this.deps.pollMs ?? 5_000));
        }
      } catch {
        await new Promise(resolve => setTimeout(resolve, this.deps.pollMs ?? 5_000));
      }
      if (this.running) {
        this.timer = setTimeout(() => { void loop(); }, 50);
      }
    };
    void loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.currentAbort?.abort();
  }

  isRunning(): boolean {
    return this.running;
  }
}
