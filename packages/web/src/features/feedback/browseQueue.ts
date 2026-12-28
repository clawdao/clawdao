/**
 * features/feedback/browseQueue.ts —— 反馈队列的**取数编排**（plan 121 · W3 / plan 122 · W5 重修）
 *
 * ## ⭐ 核心语义：**看得见 ≠ 能认领**，且「能认领（人）」≠「ClawDao 能接」
 *
 * 用户 2026-11-14 原话：「等级不够无法认领，但是**不能不让看吧**」。
 *
 * ⇒ 取数有**两条路**：
 *   1. **设备链路**（`/api/v1/agent/issues`）：登录 + 贡献者等级够 ⇒ 列表带
 *      `claimable` / `claimBlockedReason`（**服务端给的 agent 判据**）⇒ 可以认领。
 *   2. **公开只读**（`/api/v1/public/issues`）：**任何人**都能看 ⇒ 但**没有**
 *      `claimable` 字段 ⇒ 客户端**一律禁用认领**。
 *
 * ## ⚠️⚠️ plan 122 W5 —— **修 Bug A**
 *
 * 旧实现在 `toReadOnlyIssue()` 里写死：
 * ```ts
 * claimable: false,
 * claimBlockedReason: '未连接修复终端，暂时只能浏览',
 * ```
 * 界面据此渲染成「**不可认领 · 类型『反馈』不在 agent 可认领范围内**」这类文案 ⇒
 * ⭐ **把 agent 判据当成了人的判据**（对 `type='feedback'` 的 issue，服务端人侧 `canClaim`
 * **其实放行**）。
 *
 * ⇒ 现在：
 * - `claimable` **只表示门②（ClawDao 能接）**，缺失就是 `undefined`（**不是 `false`**）；
 * - 「能不能认领（人）」由 `issueGates.ts` 的三道门分别算，判据只来自服务端的
 *   `humanClaimable`（缺失 ⇒ **unknown**，绝不退化成 agent 判据）；
 * - 「未连接」是**本地连接状态**，不是对「这条能不能认领」的判断 ⇒ 它只进 `notice`，不进判据。
 *
 * ⚠️ 客户端**不复制**服务端的判据（plan 113 硬边界 #2 / plan 122 G2·G5·G10）。
 *
 * @module features/feedback/browseQueue
 */
import {
  IssueClientScopeUnsupportedError,
  listMyIssues,
  listMyIssuesByClient,
  listPublicIssues,
  type IssueSummary,
  type PublicIssueItem,
} from '../../services/issues/issueClient';
import { listIssues } from './agentApi';
import type { FeedbackIssue, FeedbackListQuery } from './types';

/** 队列来源：设备链路（可认领）/ 公开只读（只能看）/ **我的**（服务端 `listMine`）/ **本机托管**（服务端定向下发）。 */
export type QueueSource = 'agent' | 'public' | 'mine' | 'managed';

export interface BrowseQueueResult {
  items: FeedbackIssue[];
  total: number;
  source: QueueSource;
  /** 降级/口径说明（人话）；正常时为 `null`。 */
  notice: string | null;
  /**
   * ⭐ v1.0.38 / plan 175 —— 「我的反馈」本次用的**取数口径**。
   *
   * ⚠️ 界面**必须**如实显示（用户批注①：「这里无法获得登录用户的反馈列表」）
   *   ⇒ 口径不同，说法必须不同。
   */
  scope?: 'client' | 'account';
}

/** 降级说明的固定文案（人话，不甩错误串）。 */
export const READ_ONLY_NOTICE =
  '当前未连接修复终端：这里显示的是**公开**反馈，可以随便看，但暂时不能认领。'
  + '登录亿检链账号后会自动连接；连接成功即可认领。';

/**
 * 判断这个错误是不是「设备链路不可用」（⇒ 可以降级到公开只读）。
 *
 * ⚠️ 只认**明确的**连接类错误（401/403 / 设备未连接 / 令牌无效）；
 *   网络故障、5xx 这类**不降级**（降级也会失败 ⇒ 直接把真因报出来更好）。
 */
export function isDeviceUnavailableError(raw: string): boolean {
  return /设备未配对|设备未连接|未连接|401|403|设备令牌|令牌无效|未授权|unauthorized/i.test(raw);
}

/**
 * 公开列表项 ⇒ 客户端的 issue 形状（**只读**）。
 *
 * ⭐ plan 122 W5（修 Bug A）：这里**不再**写 `claimable: false` / 写死拒绝原因。
 * - `claimable` 留 `undefined` ⇒ 门② = **以服务端为准**（界面显示「以服务端为准」，不是「不接」）；
 * - `humanClaimable` 也留 `undefined` ⇒ 门① = unknown（**绝不**用 agent 判据顶替）。
 */
export function toReadOnlyIssue(item: PublicIssueItem): FeedbackIssue {
  return {
    publicNo: item.publicNo,
    type: item.type,
    status: item.status,
    priority: Number(item.priority ?? 2),
    title: item.title,
    bodyMd: item.bodyMd,
    labels: item.labels || [],
    votes: Number(item.voteCount ?? 0),
    comments: Number(item.commentCount ?? 0),
    firstResponseAt: item.firstResponseAt ?? null,
    createdAt: item.createdAt ?? null,
    updatedAt: item.updatedAt ?? null,
    visibility: 'public',
    // ⚠️ 刻意**不**写 `claimable: false` —— 那是把「我看不到判据」当成「判据是 no」
    //   （Bug A 的一半就是这个）。缺失 ⇒ 界面显示「以服务端为准」。
  };
}

/**
 * 「我的 issue」列表项 ⇒ 客户端形状（作用域 = 我的私有 / 我的全部）。
 *
 * ⭐ 私有 issue 与公共 issue 是**同一条记录**，只是 `visibility='private'` ——
 *   所以这里**不做任何过滤**（过滤在服务端做，前端过滤会让分页 total 失真）。
 */
export function toMineIssue(item: IssueSummary): FeedbackIssue {
  return {
    publicNo: item.publicNo,
    type: item.type,
    status: item.status,
    priority: item.priority ?? 2,
    title: item.title,
    labels: item.labels || [],
    votes: Number(item.voteCount ?? 0),
    comments: Number(item.commentCount ?? 0),
    createdAt: item.createdAt ?? null,
    updatedAt: item.updatedAt ?? null,
    visibility: item.visibility,
    // ⭐ 服务端冻结字段**原样透传**（客户端只渲染，不解释）：
    humanClaimable: item.humanClaimable ?? undefined,
    claimable: item.claimable ?? undefined,
    claimBlockedReason: item.claimBlockedReason ?? undefined,
    mine: item.mine ?? undefined,
    srv: item.srv ?? undefined,
    reason: item.reason ?? undefined,
    autoManage: item.autoManage ?? null,
    // ⭐⭐ 「本机还能不能托管」—— 服务端算好的布尔，**原样透传**（客户端不推断）。
    //   `null` / 缺失 ⇒ `undefined` ⇒ 界面**保持现状**（不猜）。
    canHost: item.canHost ?? undefined,
  };
}

/**
 * 取**我的** issue（作用域 B）。
 *
 * ⚠️ 未登录 ⇒ `IssueAuthRequiredError`（调用方显示「请先登录」），
 *   **不**降级成公开列表（公开列表里根本没有私有 issue ⇒ 降级只会让人以为「一条都没有」）。
 *
 * ⭐⭐ v1.0.38 / plan 175 —— **可切换查询源**：
 *
 * | 情形 | 走的路 | notice（人话） |
 * |---|---|---|
 * | 有本机 CID 且服务端支持 | **CID 维度**（`/api/v1/client/issues`） | `null` |
 * | 服务端不支持 CID 维度 | 回退**账号**维度 | 「服务端暂不支持按本机 CID 查询，已回退到账号维度」 |
 * | 读不到本机 CID | 账号维度 | 「读不到本机标识（CID），已按账号维度查询」 |
 *
 * ⚠️ **绝不静默显示 0**（用户批注①）：口径变化必须**说出来**。
 */
export async function browseMyIssues(
  query: {
    visibility?: 'public' | 'private';
    page?: number;
    pageSize?: number;
  } = {},
  options: { clientId?: string | null } = {},
): Promise<BrowseQueueResult> {
  const clientId = String(options.clientId ?? '').trim();
  if (clientId) {
    try {
      const result = await listMyIssuesByClient({ clientId, ...query });
      return {
        items: result.items.map(toMineIssue),
        total: result.total,
        source: 'mine',
        notice: null,
        scope: 'client',
      };
    } catch (error) {
      // ⚠️ 只有「服务端不支持 CID 维度」才回退；其它错误（401/403/网络）**原样抛**
      //   ⇒ 服务端给的人话不会被吞（G16）。
      if (!(error instanceof IssueClientScopeUnsupportedError)) throw error;
    }
  }
  const result = await listMyIssues(query);
  return {
    items: result.items.map(toMineIssue),
    total: result.total,
    source: 'mine',
    notice: clientId
      ? '服务端暂不支持按本机 CID 查询，已回退到账号维度（下面显示的是按账号查到的结果）'
      : '读不到本机标识（CID），已按账号维度查询',
    scope: 'account',
  };
}

/**
 * ⭐⭐ v1.0.38 / plan 175 —— 取**「服务端下发给本机」的托管单**（作用域 C）。
 *
 * ## 为什么不用 `view=all`
 *
 * `view=all` 是**公共全量队列**（按等级 / type 过滤），**不含**「定向托管给本机」的单
 * ⇒ 网页端点的托管单在工作台里**永远看不见**（用户批注②）。
 *
 * ## 两条服务端通道
 *
 * · `GET /api/v1/agent/issues?view=auto-managed` —— 活跃单（sidecar 编排器也在用）；
 * · `GET /api/v1/agent/issues?view=managed-history` —— plan 048 新增的**只读终态单**，
 *   只给「已结束」卡片用；sidecar **绝不**调用它，避免已跑完的单被重跑。
 *
 * ⚠️ 判据**不在客户端**：服务端下发了就是下发了（`view=auto-managed` 命中即有权）。
 */
export async function browseManagedIssues(
  query: { limit?: number; offset?: number } = {},
): Promise<BrowseQueueResult> {
  const base = {
    limit: query.limit ?? 50,
    ...(query.offset === undefined ? {} : { offset: query.offset }),
  };
  // ⭐⭐ plan 048 —— 两条通道各司其职：
  //   · `auto-managed` = **活跃**单（sidecar 也用它，终态单绝不进执行队列）；
  //   · `managed-history` = **只读**终态单，只给「已结束」卡片 / 列表用。
  //   缺了后者，跑完的单会从界面上凭空消失、「已结束」永远是 0（CL-3 真机报）。
  const active = await listIssues({ view: 'auto-managed', ...base });
  let history = { items: [] as FeedbackIssue[], total: 0 };
  let notice: string | null = null;
  try {
    const result = await listIssues({ view: 'managed-history', ...base });
    // ⚠️ 老服务端不认识 view=managed-history 时会退回可认领池 ⇒ 只收**确实带终态事实**
    //   的行；活跃通道同理，防止老服务端把终态单喂进执行视图。
    history = {
      items: result.items.filter(item => Boolean(item.autoManage?.terminalAt)),
      total: result.total,
    };
  } catch {
    notice = '服务端暂不支持「已结束」托管历史，先只显示正在排队 / 执行的单。';
  }

  const seen = new Set(
    active.items.filter(item => !item.autoManage?.terminalAt).map(item => item.publicNo),
  );
  const items = [
    ...active.items.filter(item => !item.autoManage?.terminalAt),
    ...history.items
      .filter(item => !seen.has(item.publicNo))
      .map(item => ({ ...item, managedHistory: true })),
  ];
  return {
    items,
    total: active.total + history.total,
    source: 'managed',
    notice,
  };
}

/**
 * 取反馈队列：先走设备链路，不可用就**降级到公开只读**。
 *
 * ⚠️ 降级也失败时 ⇒ 抛出**设备链路的原始错误**（它才是真因；
 *   公开列表失败多半是网络问题，报它更没用）。
 */
export async function browseQueue(query: FeedbackListQuery = {}): Promise<BrowseQueueResult> {
  try {
    const result = await listIssues(query);
    return { items: result.items, total: result.total, source: 'agent', notice: null };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    if (!isDeviceUnavailableError(raw)) throw error;
    try {
      const fallback = await listPublicIssues({
        ...(query.type ? { type: query.type } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.keyword ? { keyword: query.keyword } : {}),
      });
      return {
        items: fallback.items.map(toReadOnlyIssue),
        total: fallback.total,
        source: 'public',
        notice: READ_ONLY_NOTICE,
      };
    } catch {
      // 公开列表也取不到 ⇒ 报**设备链路**的原始错误（真因在那儿）。
      throw error;
    }
  }
}
