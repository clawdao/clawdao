/**
 * features/feedback/agentApi.ts —— 修复终端命令桥（plan 099 / §22 W-C）
 *
 * ⭐ **前端只传 `publicNo`，不接触任何令牌**：
 *   - 设备令牌 `cld_…`：只在 sidecar 的 `~/.clawdao/issue-agent/credentials.json`；
 *   - 租约令牌 `lt_…`：只在 sidecar 内存（`issue-agent/lease.ts`）。
 *   前端拿到的租约只有掩码（`leaseTokenMasked`）⇒ 渲染进程不持有可提权凭据。
 *
 * @module features/feedback/agentApi
 */
import { invoke } from '../../services/tauri';
import type {
  FeedbackClaimResult,
  FeedbackDeviceStatus,
  FeedbackIssue,
  FeedbackIssueDetail,
  FeedbackListQuery,
} from './types';

export interface FeedbackListResult {
  items: FeedbackIssue[];
  total: number;
  limit: number;
  offset: number;
}

/** 设备状态（配对信息 + 当前租约视图；**不含**任何明文令牌）。 */
export async function fetchDeviceStatus(): Promise<FeedbackDeviceStatus> {
  return invoke<FeedbackDeviceStatus>('issue_agent_status');
}

/**
 * ⭐ **登录即自动连接**修复终端（plan 113 · ddn-hub plan 020）。
 *
 * - 传的是**用户登录态**（JWT），sidecar 拿它去服务端换一把**窄权限设备令牌**；
 * - ⭐ **JWT 不落盘**：sidecar 只把设备令牌写进凭据文件，用户 JWT 只在内存里过一下
 *   （plan 099 §9.6 / ADR-045）；
 * - 幂等：sidecar 里已有凭据就**直接返回**，不会反复向服务端要新设备。
 *
 * ⚠️ 这是**用户令牌**，不是设备令牌 —— 与渲染进程拿不到 `deviceToken` 的约束不冲突
 *   （用户 JWT 本来就在渲染进程手里，是用户自己的登录态）。
 */
export async function autoPairDevice(
  userToken: string,
  options: { deviceName?: string; force?: boolean } = {},
): Promise<{
  paired: boolean;
  alreadyPaired?: boolean;
  deviceId?: string;
  serverUrl?: string;
  /** plan 179：显式重新连接时，是否把本机 instanceId 换绑到了当前账号。 */
  instanceRebound?: boolean;
}> {
  return invoke('issue_agent_auto_pair', {
    userToken,
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
    ...(options.force ? { force: true } : {}),
  });
}

/** 解除配对（清本地凭据；服务端吊销需后台操作）。 */
export async function unpairDevice(): Promise<{ paired: boolean; removed: boolean }> {
  return invoke('issue_agent_unpair');
}

/**
 * 浏览待办列表（判据由服务端给：`claimable` = 门②，ClawDao 能接）。
 *
 * ⭐⭐ v1.0.35 / plan 122 W5 —— **修 `statuses` 死筛选**：
 * 界面有**多选**状态 chips，而服务端 `issue_agent_list` 只接受**单个** `status`
 * ⇒ 单值时就地降级成服务端参数（`total` 精确）；多值时在返回集上过滤
 * （`total` 如实标为命中数 —— 不假装是服务端总数）。
 */
export async function listIssues(query: FeedbackListQuery = {}): Promise<FeedbackListResult> {
  const multi = Array.isArray(query.statuses) ? query.statuses.filter(Boolean) : [];
  // ⭐ 单值 ⇒ 交给服务端（精确 + total 准）；多值 ⇒ 服务端不过滤，回来再筛
  const serverStatus = query.status || (multi.length === 1 ? multi[0] : undefined);
  const result = await invoke<{
    items?: FeedbackIssue[];
    total?: number;
    limit?: number;
    offset?: number;
  }>('issue_agent_list', {
    ...(query.type ? { type: query.type } : {}),
    ...(serverStatus ? { status: serverStatus } : {}),
    ...(query.priority === undefined ? {} : { priority: query.priority }),
    ...(query.keyword ? { keyword: query.keyword } : {}),
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    ...(query.offset === undefined ? {} : { offset: query.offset }),
    // ⭐ plan 121 —— `view=all` = 全量队列（看得见全部反馈）。
    ...(query.view ? { view: query.view } : {}),
  });
  let items = Array.isArray(result?.items) ? result.items : [];
  let total = Number(result?.total ?? 0);
  if (multi.length > 1) {
    const allow = new Set(multi);
    items = items.filter(item => allow.has(item.status));
    total = items.length;
  }
  return {
    items,
    total,
    limit: Number(result?.limit ?? 0),
    offset: Number(result?.offset ?? 0),
  };
}

/** 单条详情 + 上下文（**不含**私有崩溃摘要）。 */
export async function fetchIssueDetail(publicNo: string): Promise<FeedbackIssueDetail> {
  return invoke<FeedbackIssueDetail>('issue_agent_detail', { publicNo });
}

/** 长轮询抢单；没有任务时服务端返回空 ⇒ 这里返回 `{ claimed:false }`。 */
export async function claimNextIssue(waitSeconds?: number): Promise<FeedbackClaimResult> {
  return invoke<FeedbackClaimResult>('issue_agent_claim', {
    ...(waitSeconds === undefined ? {} : { wait: waitSeconds }),
  });
}

/**
 * ⚠️⚠️ **agent 侧**按编号认领（`issue_agent_claim_by_no` → `POST /api/v1/agent/issues/:no/claim`）。
 *
 * ## ⭐ 这不是「人的认领」（Bug B 的根源）
 *
 * 它走的是 **ClawDao 自动修复器**那条路（`assigneeType='agent'` + 设备租约）。
 * 用户点「认领」按钮时，**应该走人侧端点** —— 见 `claimIssueForUser()`。
 *
 * ⚠️ 保留这个函数是因为**「长轮询抢单」等 agent 自有动作仍需要它**；
 *   但**界面上的「认领」按钮不许再调它**（守卫 `G2` 用 AST 盯着调用点）。
 */
export async function claimIssueByNo(publicNo: string): Promise<FeedbackClaimResult> {
  return invoke<FeedbackClaimResult>('issue_agent_claim_by_no', { publicNo });
}

/**
 * ⭐⭐ **人侧认领**（plan 122 W5 · **修 Bug B**）。
 *
 * 用户点「认领」按钮时**唯一**该调的入口 —— 走
 * `POST /api/v1/issues/:publicNo/claim`（`issueContributor.claim`，`assigneeType='human'`）。
 *
 * ## 为什么一定要分开（取证结论）
 *
 * 服务端有**两个并行的认领端点**，都置 `in_progress` 但写不同的 `assigneeType`：
 *
 * | 端点 | service | 写 `assigneeType` |
 * |---|---|---|
 * | ⭐ **人侧** `POST /api/v1/issues/:no/claim` | `issueContributor.claim` | `'human'` |
 * | agent 侧 `POST /api/v1/agent/issues/:no/claim` | `issueAgentBrowse.claimByNo` | `'agent'` |
 *
 * ⇒ 旧实现把界面「认领」接到了**agent 侧** ⇒ **桌面端从来没走过「人的认领」**。
 *
 * ## 返回值形状适配
 *
 * 人侧端点返回 `{ status }`（服务端 issue 状态），而界面沿用 `FeedbackClaimResult`
 * （`claimed` + 可选 `issue`）⇒ 这里做一次**最小适配**：
 * - 成功 ⇒ `{ claimed: true, issue: { publicNo, status } }`（只填服务端给的事实，
 *   `claimable` / 租约等字段一概不编 —— 客户端不持有租约，人侧认领**没有租约**）；
 * - 失败 ⇒ 原样抛（调用方 `toUserFacingError()` 转人话，G9）。
 */
export async function claimIssueForUser(publicNo: string): Promise<FeedbackClaimResult> {
  const { claimIssue } = await import('../../services/issues/issueClient');
  const result = await claimIssue(publicNo);
  return {
    claimed: true,
    ...(result?.status
      ? { issue: { publicNo, type: '', title: '', status: result.status } as FeedbackIssue }
      : {}),
  };
}

/** 心跳续租（返回 `cancel:true` 表示平台要求停下）。 */
export async function heartbeat(publicNo: string): Promise<{ cancel?: boolean }> {
  return invoke<{ cancel?: boolean }>('issue_agent_heartbeat', { publicNo });
}

/** 释放租约。 */
export async function releaseLease(publicNo: string, reason?: string): Promise<{ released: boolean }> {
  return invoke<{ released: boolean }>('issue_agent_release', {
    publicNo,
    ...(reason ? { reason } : {}),
  });
}

/** 发评论（public / internal）。 */
export async function postComment(
  publicNo: string,
  bodyMd: string,
  visibility: 'public' | 'internal' = 'public',
): Promise<{ ok: boolean }> {
  return invoke<{ ok: boolean }>('issue_agent_comment', { publicNo, bodyMd, visibility });
}

/** 反问用户（issue 转 need_info）。 */
export async function askUser(
  publicNo: string,
  questions: Array<Record<string, unknown>>,
): Promise<{ ok: boolean; status?: string }> {
  return invoke<{ ok: boolean; status?: string }>('issue_agent_ask', { publicNo, questions });
}

/** 回报进展（只更新 run.progress，不写公开评论）。 */
export async function reportProgress(
  publicNo: string,
  progress: { percent: number; phase: string; summary: string; eta?: string },
): Promise<{ ok: boolean; percent?: number }> {
  return invoke<{ ok: boolean; percent?: number }>('issue_agent_progress', { publicNo, ...progress });
}

/** 提交完成回报（issue 转 verifying，**仍需平台人工审批**）。 */
export async function requestClose(
  publicNo: string,
  evidence: Record<string, unknown>,
): Promise<{ ok: boolean; status?: string }> {
  return invoke<{ ok: boolean; status?: string }>('issue_agent_request_close', { publicNo, evidence });
}

/** 分诊（需要先持有租约）。 */
export async function triageIssue(
  publicNo: string,
  payload: {
    priority?: number;
    labels?: string[];
    type?: string;
    duplicateOf?: string;
    questions?: Array<Record<string, unknown>>;
  },
): Promise<{ publicNo?: string; status?: string; priority?: number }> {
  return invoke('issue_agent_triage', { publicNo, payload });
}
