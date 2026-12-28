/**
 * `features/feedback/manageClient.ts` —— 托管开关 / 立即执行的**接线层**（plan 122 W5 + W6）
 *
 * ## ⭐ 分工（与 `sidecar-orchestrator` 定死的契约）
 *
 * 托管事实（`auto_manage`）是**服务端**的，而**只有前端持有用户登录态**（用户 JWT）；
 * sidecar 只有 `cld_` 设备令牌 ⇒ **写服务端只能由我（渲染层）做，sidecar 不代写**。
 *
 * ⇒ 「托管」和「立即执行」都是**两步**，顺序不能反：
 *
 * | 动作 | ① 前端（登录态） | ② sidecar（本机执行器） |
 * |---|---|---|
 * | 托管 | `POST /api/v1/issues/:publicNo/managed`（写 `mgEnabled/mgMode/notBefore/assigneeId/instanceId`） | `managed_issue_enqueue`（登记本机执行态 + 入队） |
 * | 立即执行 | 先把 `mgMode='urgent'` 写到服务端 | `managed_issue_execute_now`（唤醒长轮询 + 本机紧急优优先） |
 * | 取消托管 | `POST .../managed { mgEnabled: false }` | —（服务端不再下发 ⇒ 本机自然不再领） |
 *
 * ⚠️ ① 失败 ⇒ **不调 ②**（否则本机在跑一个服务端不知道的单 ⇒ 三端事实分裂）。
 * ⚠️ ② 失败 ⇒ ①**已生效**（服务端事实已改）⇒ **如实提示**「托管已生效，但本机执行器没接住」，
 *   不能回滚服务端（回滚会让三端看到来回抖动），由长轮询下次启动时补上。
 *
 * ## ⚠️ G6 红线
 *
 * 本模块只传 `publicNo` / 排期 / 执行人 id，**不接触任何令牌**。
 *
 * @module features/feedback/manageClient
 */
import { invoke, isTauriMode } from '../../services/tauri';
import { toUserFacingError } from '../../services/gatewayError';
import { IssueRequestError, setManaged } from '../../services/issues/issueClient';

/** 托管排期策略（服务端 `mgMode` —— ⚠️ 不是本地触发方式的 `mode`）。 */
export type ManageMode = 'urgent' | 'normal' | 'scheduled';

/** 托管请求（弹窗产出的形状）。 */
export interface ManageRequest {
  publicNo: string;
  mode: ManageMode;
  /** 定时排期时刻（ISO）；只有 `mode === 'scheduled'` 时有值。 */
  notBefore?: string | null;
  /** 指定执行人（数字员工 id）；空 ⇒ 编排器自选。 */
  assigneeId?: string | null;
  /** 本机实例 id（目标机器）；拿不到 ⇒ 不传（服务端按当前设备兜底）。 */
  instanceId?: string | null;
  /** 标题/类型（sidecar 登记本机执行态时用；可选）。 */
  title?: string;
  issueType?: string;
  priority?: number;
}

/** 托管结果（界面据此选文案）。 */
export interface ManageResult {
  /** 服务端托管事实是否写入成功。 */
  serverOk: boolean;
  /** 本机执行器是否接住（`false` ⇒ 只写成了服务端事实）。 */
  enqueued: boolean;
  /** 需要显示给人看的一句话（人话，G9）。 */
  message: string;
}

/**
 * sidecar 命令名（⭐ 与 `sidecar-orchestrator` 定死的契约）。
 */
export const MANAGED_ENQUEUE_COMMAND = 'managed_issue_enqueue';
export const MANAGED_EXECUTE_NOW_COMMAND = 'managed_issue_execute_now';

/**
 * ⭐⭐ **托管请求被服务端 409（冲突）拒绝** —— 典型：这条已经被**别的客户端**执行完成
 *   （或已被别人托管），本机再写托管事实没有意义。
 *
 * ⚠️ 判据**只看状态码**（客户端不猜原因）；原因以服务端 `msg` 为准。
 */
export function isHostConflictError(error: unknown): boolean {
  return error instanceof IssueRequestError && error.status === 409;
}

/**
 * 409 时给用户的一句**清晰提示**（绝不静默失败）：服务端给了人话就原样带上。
 *
 * @param publicNo 编号（提示里点名是哪一条）
 */
export function hostConflictMessage(publicNo: string, error: unknown): string {
  return `${publicNo} 不能再托管：${toUserFacingError(error)}（已刷新列表）`;
}

/** 把请求里的 `auto_manage` 子集（**11 键冻结契约里属于客户端写的部分**）。 */
function toServerPayload(request: ManageRequest): {
  mgEnabled: boolean;
  mgMode: ManageMode;
  notBefore?: string | null;
  assigneeId?: string | null;
  instanceId?: string | null;
} {
  return {
    mgEnabled: true,
    mgMode: request.mode,
    // 只有排期模式才带时刻（服务端：`notBefore` 仅 `mgMode='scheduled'` 时有值）
    ...(request.mode === 'scheduled' && request.notBefore ? { notBefore: request.notBefore } : {}),
    ...(request.assigneeId ? { assigneeId: request.assigneeId } : {}),
    ...(request.instanceId ? { instanceId: request.instanceId } : {}),
  };
}

/**
 * sidecar 侧入队的公共 args。
 *
 * ⚠️ 只吃「登记执行态」真正需要的字段 ⇒ **不含** `mode`（那是「托管/立即执行」的
 *   语义，不是执行态登记的语义）。
 *
 * ⚠️⚠️ **`workdir` 刻意不传**（Lead 2026-11-15 裁决：本轮不做，登记为已知缺口）：
 *   一条 issue 可能指向别的产品/仓库（sidecar D2），但**前端目前没有「这条 issue
 *   对应哪个工作目录」的事实来源** —— 选仓库的 UI 属新功能。
 * ⇒ 全部回落 sidecar 的 `CLAWDAO_ISSUE_REPO_PATH`。
 * ⇒ ⚠️ **UI 上也不得暗示「它会改到正确的仓库」**（那会让用户误以为它知道该改哪个 repo）；
 *   排期弹窗里的说明条只讲「托管事实在服务端 / 进度只在本机」，**不提工作目录**。
 * ⇒ 下一轮做「托管时选工作目录」时，在这里加 `...(request.workdir ? { workdir } : {})`。
 */
function toSidecarArgs(request: {
  publicNo: string;
  title?: string;
  issueType?: string;
  priority?: number;
  assigneeId?: string | null;
  notBefore?: string | null;
}): Record<string, unknown> {
  return {
    publicNo: request.publicNo,
    ...(request.title ? { title: request.title } : {}),
    ...(request.issueType ? { issueType: request.issueType } : {}),
    ...(typeof request.priority === 'number' ? { priority: request.priority } : {}),
    ...(request.assigneeId ? { assigneeId: request.assigneeId } : {}),
    ...(request.notBefore ? { notBefore: request.notBefore } : {}),
  };
}

/**
 * ⭐ **开托管**：先写服务端，再登记本机。
 *
 * ⚠️ ② 在纯浏览器 dev 模式（无 sidecar）下会跳过 —— 这时如实返回 `enqueued: false`。
 */
export async function enableManaged(request: ManageRequest): Promise<ManageResult> {
  // ① 服务端（登录态）—— 失败就直接抛（不调 ②）
  await setManaged(request.publicNo, toServerPayload(request));

  // ② 本机执行器
  if (!isTauriMode()) {
    return {
      serverOk: true,
      enqueued: false,
      message: '托管已生效（网站与手机都看得到）；但本机执行器没运行，它启动后会自动接单。',
    };
  }
  try {
    await invoke(MANAGED_ENQUEUE_COMMAND, toSidecarArgs(request));
    return {
      serverOk: true,
      enqueued: true,
      message: '已交给 ClawDao 自动处理：网站端与手机端立即可见，执行进度只在这台电脑上。',
    };
  } catch (error) {
    return {
      serverOk: true,
      enqueued: false,
      message: `托管已生效（网站与手机看得到），但本机执行器没接住：${toUserFacingError(error)}`,
    };
  }
}

/** ⭐ **取消托管**：只写服务端（本机不再领取是自然结果）。 */
export async function disableManaged(publicNo: string): Promise<void> {
  await setManaged(publicNo, { mgEnabled: false });
}

/**
 * ⭐ **人侧认领成功后 → 登记本机执行态 + 唤醒长轮询**（v1.0.35 / plan 126 W2）。
 *
 * ## 为什么需要它
 *
 * 用户点「认领」走的是**人侧**端点（`POST /api/v1/issues/:no/claim`）⇒ 服务端写
 * `assigneeType='human'` ⇒ **本机拿不到租约** ⇒ 左栏「回报动作」全灰
 *   ⇒ 人既不能评论也不能提交结论 ⇒ 这条 issue 永远结束不了（plan 126 E1/E3）。
 *
 * ## 判据在服务端，客户端**不**自己算
 *
 * 服务端侧（W0 契约的另一半）已经实现「人侧认领后**自动**托管给责任人注册的机器」
 *   ⇒ 客户端**不需要**调 `setManaged`、**也不该**自己算 instance id。
 * ⇒ 本函数只做本机那一半：**登记执行态 + 唤醒长轮询**（编排器 ≤1s 接走）。
 *
 * ⚠️ 本机**不会**因为这一步就拿到租约 —— 租约由编排器在真正执行前向服务端申请。
 */
export async function adoptClaimedIssue(issue: {
  publicNo: string;
  title?: string;
  type?: string;
  priority?: number;
}): Promise<{ enqueued: boolean; message: string }> {
  if (!isTauriMode()) {
    return {
      enqueued: false,
      message: '已认领（本机执行器没运行，它启动后会自动接单）。',
    };
  }
  try {
    await invoke(MANAGED_ENQUEUE_COMMAND, toSidecarArgs({
      publicNo: issue.publicNo,
      title: issue.title,
      issueType: issue.type,
      priority: issue.priority,
    }));
    return {
      enqueued: true,
      message: '已认领并交给本机 ClawDao 处理（进度只在这台电脑上）。',
    };
  } catch (error) {
    return {
      enqueued: false,
      message: `已认领，但本机执行器没接住：${toUserFacingError(error)}`,
    };
  }
}

/**
 * ⭐ **立即执行**：先把服务端 `mgMode='urgent'`，再唤醒本机。
 *
 * ⚠️ 文案三态由**调用方**按事实渲染（`autoManage.dispatchedAt` / `daemon.running`），
 *   本函数只负责把动作做对。
 */
export async function executeNow(request: ManageRequest): Promise<ManageResult> {
  await setManaged(request.publicNo, {
    ...toServerPayload({ ...request, mode: 'urgent' }),
    mgMode: 'urgent',
  });
  if (!isTauriMode()) {
    return {
      serverOk: true,
      enqueued: false,
      message: '已下发 · 本机 ClawDao 未运行，将在它启动后立即执行',
    };
  }
  try {
    await invoke(MANAGED_EXECUTE_NOW_COMMAND, toSidecarArgs(request));
    return {
      serverOk: true,
      enqueued: true,
      message: '已下发 · 本机 ClawDao 正在处理',
    };
  } catch (error) {
    return {
      serverOk: true,
      enqueued: false,
      message: `已下发 · 本机执行器没接住：${toUserFacingError(error)}`,
    };
  }
}
