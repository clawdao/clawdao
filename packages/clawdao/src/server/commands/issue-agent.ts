/**
 * commands/issue-agent.ts —— 修复终端配对/状态 + 客户端工作台命令面（plan 099 / §22 W-B）
 *
 * Phase 3 先交付「配对 + 状态」；runner 在后续提交。
 * §22 追加「客户端反馈工作台」需要的命令面：列表 / 详情 / 抢单 / 按编号认领 / 租约内动作。
 *
 * ⭐ **凭据边界（本文件的硬约束）**：
 *   - 设备令牌 `cld_…` 与租约令牌 `lt_…` **只存在 sidecar**；
 *   - 命令返回值**永不**包含它们的明文（只有掩码）；
 *   - 前端只传 `publicNo`，由本层从租约登记表取 `leaseToken` 注入请求。
 *   （plan §9.6 + ADR-045；守卫 G6）
 *
 * @module server/commands/issue-agent
 */
import { hostname } from 'os';

import {
  IssueAgentClient,
  isInstanceConflictError,
  issueAgentClientFromCredentials,
  type AgentClaim,
  type AgentIssueList,
} from '../issue-agent/client';
import { issueAgentRunnerStatus, startIssueAgentRunner, stopIssueAgentRunner } from '../issue-agent/boot';
import {
  clearCredentials,
  credentialsStatus,
  loadCredentials,
  saveCredentials,
} from '../issue-agent/credentials';
import {
  clearLease,
  getLease,
  LEASE_TTL_MS,
  listLeaseViews,
  maskLeaseToken,
  setLease,
} from '../issue-agent/lease';
import { ensureInstanceIdentity, loadInstanceIdentity, rotateInstanceIdentity } from '../issue-agent/instance';
import { logger } from '../logger';

function serverUrlOf(value: unknown): string {
  const raw = String(value || process.env.CLAWDAO_HUB_URL || 'https://limschain.com').trim();
  return raw.replace(/\/+$/, '');
}

/**
 * ⭐ 从本地凭据构造客户端 —— 设备令牌**只在这一层**被读出来。
 *
 * ⚠️ 实现住在 `issue-agent/client.ts`（**唯一一份**，§10）——
 *   HTTP 路由（`routes/employee.ts` 的老板页 issue 回合）也要同一个客户端。
 */
function clientFromCredentials(): IssueAgentClient {
  // ⭐ v1.0.34 / plan 121 —— 旧文案是**死胡同**：
  //   「请先在「发现 → 反馈」里输入配对码」—— 可 plan 113 已经把配对码输入框删了
  //   （客户端改为「登录即自动连接」）⇒ 用户读到这句会**无路可走**。
  //   ⇒ 改成说清「登录后会自动连接」。
  return issueAgentClientFromCredentials();
}

/**
 * ⭐ 配对成功后**重建**托管编排器（池 B）—— 不要求用户再点一次「启动」。
 *
 * ⚠️⚠️ **必须先 stop 再 start**（2026-12-09 修「旧令牌残留导致 409 无限重试」）：
 *   `startManagedOrchestrator()` 是幂等的（已在跑就短路返回）⇒ 旧编排器会**继续持有
 *   旧设备令牌**（已绑到另一个账号）⇒ 就算凭据文件换了新的，注册仍然 409。
 *   而 409 现在是**终态**（不再自动重试）⇒ 不停旧的就永远不会恢复。
 *   先 stop 才能让新凭据真正生效（重建后注册状态从 `idle` 重来）。
 */
async function restartOrchestratorAfterPairing(): Promise<void> {
  try {
    const { startManagedOrchestrator, stopManagedOrchestrator } = await import('../managed-issues/boot');
    stopManagedOrchestrator();
    await startManagedOrchestrator();
  } catch {
    // 配对本身已成功；编排器起不来不阻塞配对（下次 daemon 启动会再试）
  }
}

/** ⭐ 清理凭据后停掉编排器（没有令牌就既不能注册也不能长轮询）。 */
async function stopOrchestratorAfterUnpair(): Promise<void> {
  try {
    const { stopManagedOrchestrator } = await import('../managed-issues/boot');
    stopManagedOrchestrator();
  } catch {
    // 停止失败不影响本地清理
  }
}

/**
 * ⭐⭐ **换绑当前账号**：显式「重新连接」时，若本机 `instanceId` 仍被服务端判为
 * 属于另一个账号 ⇒ 轮换本机实例身份再注册（plan 179）。
 *
 * ## 为什么不能只靠 force 重新配对（plan 178 的出口是死胡同）
 * 服务端 `registerInstance` 的判据是 `user_instances.instanceId → userId`（**全局唯一**）：
 * 旧账号已用这个 `instanceId` 注册过 ⇒ 即便 force 签发了当前账号的新设备令牌，
 * `device.userId` 仍 ≠ 该行的 `userId` ⇒ 永远 409「这台机器已经注册到另一个账号」。
 * ⇒ 换账号必须**换本机 instanceId**（等价于以当前账号重新注册这台机器）。
 *
 * @param register 用**当前账号的新设备令牌**去注册（由调用方注入，便于测试）
 * @returns `rotated=true` 表示真的换了身份（旧账号的托管单不会迁移）
 */
export async function rebindInstanceIfConflict(
  register: (instanceId: string, deviceName: string) => Promise<unknown>,
): Promise<{ rotated: boolean; instanceId: string }> {
  const identity = ensureInstanceIdentity();
  try {
    await register(identity.instanceId, identity.deviceName);
    return { rotated: false, instanceId: identity.instanceId };
  } catch (err) {
    // 非冲突错误（网络/5xx）不换身份 —— 那是可恢复的，换身份只会白白丢掉托管定向。
    if (!isInstanceConflictError(err)) return { rotated: false, instanceId: identity.instanceId };
    const next = rotateInstanceIdentity();
    logger.warn(
      { from: identity.instanceId, to: next.instanceId, reason: err instanceof Error ? err.message : String(err) },
      'issue-agent: instance rebound to current account',
    );
    return { rotated: true, instanceId: next.instanceId };
  }
}

/** 租约内操作的前置：拿当前租约的明文令牌（**不外泄**）。 */
function requireLease(publicNo: string): { leaseToken: string; leaseExpiresAt: string } {
  const lease = getLease(publicNo);
  if (!lease) throw new Error(`当前设备没有持有 ${publicNo} 的租约：请先认领该条目`);
  return { leaseToken: lease.leaseToken, leaseExpiresAt: lease.leaseExpiresAt };
}

/** `issue_agent_pair` —— 一次性配对码换设备令牌。 */
export async function issueAgentPair(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const serverUrl = serverUrlOf(args.serverUrl);
  const code = String(args.code || '').trim();
  if (!code) throw new Error('缺少配对码');
  const client = new IssueAgentClient({ baseUrl: serverUrl });
  const result = await client.pair({
    code,
    deviceName: String(args.deviceName || hostname()).slice(0, 120),
    capabilities: Array.isArray(args.capabilities) ? args.capabilities.map(String) : [ 'triage', 'fix' ],
    repoScopes: Array.isArray(args.repoScopes) ? args.repoScopes.map(String) : [ 'clawdao' ],
    ...(args.agentRole === 'issue-triage' || args.agentRole === 'issue-fixer' || args.agentRole === 'both'
      ? { agentRole: args.agentRole }
      : {}),
  });
  saveCredentials({
    schemaVersion: 1,
    serverUrl,
    deviceId: String(result.deviceId || ''),
    deviceName: String(args.deviceName || hostname()).slice(0, 120),
    deviceToken: String(result.deviceToken || ''),
    agentRole: result.agentRole === 'issue-triage' || result.agentRole === 'issue-fixer' ? result.agentRole : 'both',
    capabilities: Array.isArray(args.capabilities) ? args.capabilities.map(String) : [ 'triage', 'fix' ],
    repoScopes: Array.isArray(args.repoScopes) ? args.repoScopes.map(String) : [ 'clawdao' ],
    pairedAt: new Date().toISOString(),
  });
  await restartOrchestratorAfterPairing();
  return { paired: true, deviceId: result.deviceId, serverUrl };
}

/**
 * `issue_agent_status` —— 只读状态，永不返回 token。
 *
 * ⭐ v1.0.35 / plan 122 W7：追加 `instanceId`（本机持久化实例 id，**不是凭据**，
 * 前端用来打账号 API 的 `X-Instance-Id`）。`instanceId` 与
 * `managed_issue_list.instanceId` **同源**（同一个持久化文件）。
 */
export async function issueAgentStatus(): Promise<Record<string, unknown>> {
  return {
    ...credentialsStatus(),
    instanceId: loadInstanceIdentity()?.instanceId ?? null,
    leases: listLeaseViews(),
  };
}

/**
 * ⭐ `issue_agent_auto_pair` —— **登录即自动签发设备令牌**（plan 113 · ddn-hub plan 020）。
 *
 * ⭐ **凭据边界（不变）**：用户 JWT 只在**内存里**过一下（一次 HTTP 请求），
 *   落盘的永远是服务端签发的**窄权限设备令牌** `cld_…` —— 用户 JWT 不进凭据文件
 *   （plan 099 §9.6 / ADR-045）。
 *
 * ⭐ 幂等：已经配对过 ⇒ **直接返回**，不再向服务端要第二台设备
 *   （否则每次进页面都会多出一台可吊销的设备）。
 *
 * @param args { userToken: string, serverUrl?: string, deviceName?: string, force?: boolean }
 */
export async function issueAgentAutoPair(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const serverUrl = serverUrlOf(args.serverUrl);
  const userToken = String(args.userToken || '').trim();
  if (!userToken) throw new Error('缺少登录态：请先登录亿检链账号');

  const force = args.force === true;
  if (!force) {
    const existing = loadCredentials();
    if (existing && existing.deviceToken) {
      return { paired: true, alreadyPaired: true, deviceId: existing.deviceId, serverUrl: existing.serverUrl || serverUrl };
    }
  }

  const client = new IssueAgentClient({ baseUrl: serverUrl });
  const result = await client.pairByUser(userToken, {
    deviceName: String(args.deviceName || hostname()).slice(0, 80),
    capabilities: Array.isArray(args.capabilities) ? args.capabilities.map(String) : [ 'triage', 'fix' ],
    repoScopes: Array.isArray(args.repoScopes) ? args.repoScopes.map(String) : [ 'clawdao' ],
  });

  // ⚠️ 这里落盘的只有设备令牌；`userToken` 出了这个函数就没人再持有。
  saveCredentials({
    schemaVersion: 1,
    serverUrl,
    deviceId: String(result.deviceId || ''),
    deviceName: String(args.deviceName || hostname()).slice(0, 80),
    deviceToken: String(result.deviceToken || ''),
    agentRole: result.agentRole === 'issue-triage' || result.agentRole === 'issue-fixer' ? result.agentRole : 'both',
    capabilities: Array.isArray(args.capabilities) ? args.capabilities.map(String) : [ 'triage', 'fix' ],
    repoScopes: Array.isArray(args.repoScopes) ? args.repoScopes.map(String) : [ 'clawdao' ],
    pairedAt: new Date().toISOString(),
  });

  // ⭐⭐ plan 179：**只有用户显式「重新连接」才尝试换绑**。
  //  force 配对只换了设备令牌；若 instanceId 仍属于旧账号，服务端继续 409
  //  ⇒ 这里用新令牌探一次注册，确认冲突就轮换 instanceId（当前账号重新注册本机）。
  //  非冲突错误（网络/5xx）不换身份，交给编排器的退避重试处理。
  let instanceRebound = false;
  if (force) {
    const freshClient = clientFromCredentials();
    const rebind = await rebindInstanceIfConflict(
      (instanceId, deviceName) => freshClient.registerInstance({ instanceId, deviceName }),
    );
    instanceRebound = rebind.rotated;
  }

  await restartOrchestratorAfterPairing();
  return { paired: true, alreadyPaired: false, deviceId: result.deviceId, serverUrl, instanceRebound };
}

/** `issue_agent_start` —— 启动修复终端 runner（需配对 + repoPath）。 */
export async function issueAgentStart(): Promise<Record<string, unknown>> {
  return { ...(await startIssueAgentRunner()) };
}

/** `issue_agent_stop` —— 停止 runner（不吊销设备令牌）。 */
export async function issueAgentStop(): Promise<Record<string, unknown>> {
  stopIssueAgentRunner();
  return { running: false };
}

/** `issue_agent_runner_status` —— runner 是否在跑 + 仓库路径。 */
export async function issueAgentRunnerStatusCmd(): Promise<Record<string, unknown>> {
  return issueAgentRunnerStatus();
}

/** `issue_agent_unpair` —— 清本地凭据（服务端吊销需后台操作）。 */
export async function issueAgentUnpair(): Promise<Record<string, unknown>> {
  const existed = Boolean(loadCredentials());
  clearCredentials();
  await stopOrchestratorAfterUnpair();
  return { paired: false, removed: existed };
}

// ── 客户端反馈工作台（plan 099 §22 W-B）────────────────────────────────

/** `issue_agent_list` —— 浏览待办列表（判据由服务端给：`claimable`）。 */
export async function issueAgentList(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client = clientFromCredentials();
  const view = args.view ? String(args.view) : undefined;
  const data = await client.list({
    type: args.type ? String(args.type) : undefined,
    status: args.status ? String(args.status) : undefined,
    priority: args.priority === undefined || args.priority === null || args.priority === ''
      ? undefined
      : Number(args.priority),
    keyword: args.keyword ? String(args.keyword) : undefined,
    limit: args.limit === undefined ? undefined : Number(args.limit),
    offset: args.offset === undefined ? undefined : Number(args.offset),
    // ⭐ plan 121 —— `view=all` = 全量队列（看得见全部反馈）。
    view,
    // ⭐⭐ v1.0.38 / plan 175 —— `view=auto-managed` = **服务端定向下发给本机**的托管单
    //   （网页端点的「修改托管 / 排期」就是这一路）⇒ 前端要能看见它。
    //   ⚠️ 带上本机 instanceId（契约表里有这个参数；服务端当前按设备令牌解析身份，
    //   带上它更稳 ⇒ 未来服务端改成显式校验时不必改客户端）。
    ...(view === 'auto-managed' ? { instanceId: loadInstanceIdentity()?.instanceId } : {}),
  });
  const list = (data || { items: [] }) as AgentIssueList;
  return {
    items: Array.isArray(list.items) ? list.items : [],
    total: Number(list.total ?? (Array.isArray(list.items) ? list.items.length : 0)),
    limit: Number(list.limit ?? 0),
    offset: Number(list.offset ?? 0),
  };
}

/** `issue_agent_detail` —— 单条详情 + 上下文（**不含**私有崩溃摘要）。 */
export async function issueAgentDetail(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  if (!publicNo) throw new Error('缺少编号');
  const client = clientFromCredentials();
  return (await client.detail(publicNo)) as unknown as Record<string, unknown>;
}

/** ⭐ 认领成功后登记租约 —— 返回值里**不含** `leaseToken` 明文。 */
function toClaimView(claim: AgentClaim): Record<string, unknown> {
  setLease({
    publicNo: claim.issue.publicNo,
    leaseToken: claim.leaseToken,
    leaseExpiresAt: claim.leaseExpiresAt,
    claimedAt: new Date().toISOString(),
  });
  return {
    issue: claim.issue,
    leaseExpiresAt: claim.leaseExpiresAt,
    leaseTokenMasked: maskLeaseToken(claim.leaseToken),
    context: claim.context || {},
  };
}

/** `issue_agent_claim` —— 长轮询抢单（现有端点）；无任务返回 `{ claimed:false }`。 */
export async function issueAgentClaim(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client = clientFromCredentials();
  const cred = loadCredentials();
  const claim = await client.claim({
    wait: args.wait === undefined ? undefined : Number(args.wait),
    capabilities: Array.isArray(args.capabilities)
      ? args.capabilities.map(String)
      : (cred?.capabilities ?? []),
    repoScopes: Array.isArray(args.repoScopes)
      ? args.repoScopes.map(String)
      : (cred?.repoScopes ?? []),
    maxConcurrent: 1,
  });
  if (!claim) return { claimed: false };
  return { claimed: true, ...toClaimView(claim) };
}

/** `issue_agent_claim_by_no` —— 按编号人工认领（plan 099 §22 W-A 新端点）。 */
export async function issueAgentClaimByNo(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  if (!publicNo) throw new Error('缺少编号');
  const client = clientFromCredentials();
  const claim = await client.claimByNo(publicNo);
  return { claimed: true, ...toClaimView(claim) };
}

/** `issue_agent_heartbeat` —— 续租（令牌由本层注入）。 */
export async function issueAgentHeartbeat(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  const result = await client.heartbeat(publicNo, leaseToken);
  return {
    cancel: Boolean(result?.cancel),
    // ⭐ TTL 常量住在 `lease.ts`（**唯一一份**）⇒ 不再两处各写一个魔数。
    leaseExpiresAt: new Date(Date.now() + LEASE_TTL_MS).toISOString(),
  };
}

/** `issue_agent_release` —— 释放租约（主动放弃，issue 退回可认领）。 */
export async function issueAgentRelease(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  await client.release(publicNo, leaseToken, String(args.reason || 'client-release'));
  clearLease(publicNo);
  return { released: true, publicNo };
}

/** `issue_agent_comment` —— 发评论（public / internal）。 */
export async function issueAgentComment(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const bodyMd = String(args.bodyMd || '').trim();
  if (!bodyMd) throw new Error('评论内容不能为空');
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  const visibility = args.visibility === 'internal' ? 'internal' : 'public';
  await client.comment(publicNo, leaseToken, bodyMd, visibility);
  return { ok: true, publicNo, visibility };
}

/** `issue_agent_ask` —— 反问用户（issue 转 need_info）。 */
export async function issueAgentAsk(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const questions = Array.isArray(args.questions) ? args.questions : [];
  if (questions.length === 0) throw new Error('至少要有一个问题');
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  await client.ask(publicNo, leaseToken, questions);
  return { ok: true, publicNo, status: 'need_info' };
}

/** `issue_agent_progress` —— 回报进展（只写 run.progress，不写公开评论）。 */
export async function issueAgentProgress(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  const percent = Math.max(0, Math.min(100, Number(args.percent ?? 0)));
  await client.progress(publicNo, leaseToken, {
    percent,
    phase: String(args.phase || '').slice(0, 120),
    summary: String(args.summary || '').slice(0, 2000),
    ...(args.eta ? { eta: String(args.eta).slice(0, 120) } : {}),
  });
  return { ok: true, publicNo, percent };
}

/** `issue_agent_request_close` —— 提交完成回报（issue 转 verifying，仍需平台审批）。 */
export async function issueAgentRequestClose(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const evidence = args.evidence && typeof args.evidence === 'object'
    ? args.evidence as Record<string, unknown>
    : {};
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  await client.requestClose(publicNo, leaseToken, evidence);
  return { ok: true, publicNo, status: 'verifying' };
}

/** `issue_agent_triage` —— 分诊（priority / labels / type / duplicateOf / questions）。 */
export async function issueAgentTriage(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const publicNo = String(args.publicNo || '').trim();
  const payload = args.payload && typeof args.payload === 'object'
    ? args.payload as Record<string, unknown>
    : {};
  const { leaseToken } = requireLease(publicNo);
  const client = clientFromCredentials();
  const result = await client.triage(publicNo, leaseToken, payload);
  return result;
}
