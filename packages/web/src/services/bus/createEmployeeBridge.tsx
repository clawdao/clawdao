/**
 * createEmployeeBridge.tsx — 桌面对「建员工提案确认」与「建员工落库」的应答
 *
 * v1.0.33 / plan 052 §0.2.5（D-1 二次确认 / D-9 对话式加员工）
 *
 * ⭐⭐ v1.0.34 / plan 092 —— **两条事件、两个语义**（以前只有一条）：
 *   1. **`create-employee-proposal`**（提案确认）——
 *      sidecar 弹出提案 ⇒ 桌面**真的弹窗给用户看** ⇒ 用户点「同意创建 / 取消」
 *      ⇒ 回填 `{ok:true|false}`。
 *      ⛔ 这一步**什么都不写**（只是问人）。
 *   2. **`create-employee-request`**（落库）——
 *      sidecar 拿到 approvalId 后请求落库 ⇒ 桌面 `invoke('employee_create')`
 *      ⇒ 回填 `{ok, id, name}`。
 *
 * ⚠️⚠️ 为什么要拆成两条（真机 2026-11-05 的根因）：
 *   老实现只有第 2 条，而**弹窗是在第 2 条里弹的** ⇒
 *   · 模型在「提案」阶段告诉用户「请在弹窗里确认同意」⇒ **弹窗那时候还不存在**
 *   · ⇒ 用户只能反复在对话里说「同意」⇒ 体验上就是「AI 骗我」。
 *   ⇒ 现在弹窗在**提案阶段**就弹（真的弹、真的等人点），
 *     落库阶段不再重复弹（人已经点过了）。
 *
 * ⚠️ 为什么确认放在**桌面侧**而不是 sidecar 的工具里：
 * sidecar 拿不到 UI 决策权，而这条通道本身是「sidecar 请桌面办事」——
 * 桌面才是唯一能问用户的地方。
 *
 * ⚠️ 双重确认的安全意义：sidecar 侧的 approvalId 闸门挡住「LLM 直接建人」，
 *   这里的对话框挡住「用户没点头就建人」。两侧都要有，少一侧就漏。
 *   （v1.0.34 起：approvalId **只在用户点过「同意创建」之后**才发放。）
 */

import { useEffect, useRef, useState, type FC } from 'react';
import { invoke } from '../tauri';
// ⭐⭐ v1.0.34 / plan 082 W3 —— 回填走 **`postSidecarJson`**（独立连接池）。
//
// ⚠️ 以前这里是 `fetchWithAuth(path)` —— 裸 fetch 走**渲染进程**的连接池，
//   而那个池与 SSE 长连接**共用**（每主机 6 条上限）⇒ 6 个 session topic
//   的 SSE 就把它占满 ⇒ 回填请求**排队等一个永远不来的 socket**
//   ⇒ 用户点了「确认」，sidecar 那边等 30s 后报「桌面端未响应」。
// ⇒ `postSidecarJson` 走**原生 IPC**（Rust 自己的连接池）⇒ SSE 挤不到它。
//
// ⚠️ 判定逻辑**不许顺手改**：`postSidecarJson` 返回 `{ok, status}`，
//   与 `Response.ok` / `Response.status` 语义一致（404 仍然要当「幂等忽略」，
//   见 `routes/approval.ts` 的注释）。
import { postSidecarJson } from '../http/sidecarPost';
// ⭐ v1.0.34 / plan 092 W1 —— 超时时长**从共享真相源取**（与 sidecar 同源）。
import { PROPOSAL_CONFIRM_TIMEOUT_MS } from '@clawdao/clawdao/shared/desktop-command-kinds';

/**
 * ⭐⭐ 当前组织 id（**兜底**用的真相：用户正待在哪个组织里）。
 *
 * ⚠️ 为什么用**动态 import** 而不是顶层 `import { store }`：
 *   `store` → `services/llm` → `services/llm/modelPin` → `services/adapters/agent-server`
 *   → **本文件** ⇒ 顶层 import 会形成**循环依赖** ⇒ ESM 的 TDZ 会在运行时炸。
 *   动态 import 把这条边打断成运行时的、且失败可降级。
 */
async function currentOrgId(): Promise<string | undefined> {
  try {
    const { store } = await import('../../store');
    const id = store.getState()?.org?.currentOrg?.id;
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * ⭐ v1.0.34 / plan 092 —— **组织名**（弹窗里要显示「他会落到哪个组织」）。
 *
 * ⚠️ 为什么必须显示：真机 2026-11-03 的事故就是「员工落进了悬空组织
 *   ⇒ 建成了却永远看不见」⇒ 用户必须**在点头之前**看见组织。
 *   查不到就退回 orgId（不猜名字）。
 */
async function orgNameOf(orgId?: string): Promise<string | undefined> {
  if (!orgId) return undefined;
  try {
    const { store } = await import('../../store');
    const orgs = (store.getState() as any)?.org?.organizations ?? [];
    const hit = orgs.find((o: any) => o?.id === orgId);
    const name = typeof hit?.name === 'string' ? hit.name.trim() : '';
    return name || undefined;
  } catch {
    return undefined;
  }
}

/**
 * ⭐⭐ v1.0.34 / plan 092 —— **刷新员工列表**（真机 2026-11-05 的第 2 个 bug）。
 *
 * ⚠️⚠️ 根因：`create_employee` 的落库走的是**裸 `invoke('employee_create')`**，
 *   **绕过了 redux 的 `createEmployee` thunk** ⇒ redux 里的 `employee.items`
 *   还是启动时的快照 ⇒ 右侧「成员」Tab（读 `selectAllEmployees`）
 *   **永远看不到刚建的员工**（真机：库里明明有那一行，界面上没有）。
 *   而两处「拉一次员工」的 `useEffect` 都是 **`employees.length === 0` 才拉**
 *   ⇒ 列表非空之后**再也不会刷新**。
 *
 * ⇒ 这里在落库成功后**主动重拉一次**（后端是唯一真相源）。
 */
async function refreshEmployeeList(orgId: string): Promise<void> {
  try {
    const [{ store }, slice] = await Promise.all([
      import('../../store'),
      import('../../store/slices/employee.slice'),
    ]);
    await store.dispatch(slice.fetchEmployees(orgId) as any);
  } catch (err) {
    // 刷新失败**不许**影响建人结果（人已经建成了）⇒ 只记日志。
    console.warn('[createEmployeeBridge] 员工列表刷新失败:', err);
  }
}

export interface EmployeeDraftPayload {
  name: string;
  systemPrompt: string;
  role: string;
  /**
   * ⭐ v1.0.34 —— **职位**（面板显示 `emp.title || emp.role`）。
   * 少了它，员工在列表里显示的是 `role`（'member'）⇒ 看着像没资料。
   */
  title?: string;
  roleTitle?: string;
  department?: string;
  icon?: string;
  toolAccess: 'none' | 'read' | 'readwrite';
  isFallback: boolean;
  /**
   * ⭐⭐ **组织归属** —— 决定这个员工**能不能被看见**。
   *
   * ⚠️⚠️ 真机事故（2026-11-03）：这一栏曾从未被填 ⇒ 落库时写成了
   *   字面量 `'default'` ⇒ 组织表里没这个 id ⇒ 面板按 org 过滤
   *   ⇒ 员工**建成功了却永远不出现**（派工会话还报「员工数据缺失」）。
   */
  orgId?: string;
}

export interface CreateEmployeeRequestEvent {
  callId: string;
  sessionKey: string;
  /**
   * ⭐ v1.0.34 / plan 092 W1 —— `true` = **用户已经在提案弹窗里点过
   *   「同意创建」** ⇒ 桌面端**不再弹第二次**。
   *
   * ⛔ 缺省值是 `false`（弹窗）⇒ 老的 sidecar 配新的桌面仍然安全。
   */
  confirmed?: boolean;
  /**
   * ⭐ v1.0.34 / plan 092 W1 —— **幂等键**：同一个 approvalId 重复 commit
   *   ⇒ 返回**同一个员工**，不再新建（真机 2026-11-05：一次提案建出了
   *   两个同名员工）。
   */
  approvalId?: string;
  draft: EmployeeDraftPayload;
}

/**
 * ⭐ v1.0.34 / plan 092 W1 —— **提案确认**事件（只问人，什么都不写）。
 */
export interface CreateEmployeeProposalEvent {
  callId: string;
  sessionKey: string;
  draft: EmployeeDraftPayload;
  /**
   * ⭐ sidecar 下发的**自毁时长**（毫秒）—— 两端同源（plan 085 G3）。
   */
  timeoutMs?: number;
}

type Listener = (evt: CreateEmployeeRequestEvent) => void;
const listeners = new Set<Listener>();

/** 供测试与其它模块订阅。 */
export function onCreateEmployeeRequest(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** ws bus 事件分发入口（由 App 的 bus 订阅调用）。 */
export function dispatchCreateEmployeeRequest(evt: CreateEmployeeRequestEvent): void {
  for (const fn of listeners) {
    try {
      fn(evt);
    } catch (err) {
      console.warn('[createEmployeeBridge] listener threw:', err);
    }
  }
}

/** 把结果回填给 sidecar。失败只记日志 —— 回填失败时 sidecar 会超时，
 *  那是它自己的错误路径，不该在这里再抛一次。 */
async function submitResult(
  callId: string,
  result: { ok: boolean; id?: string; name?: string; error?: string },
): Promise<void> {
  try {
    const res = await postSidecarJson('/api/desktop-command/result', { callId, result });
    if (!res.ok) {
      console.warn(
        `[createEmployeeBridge] 回填失败 HTTP ${res.status}（callId=${callId}）`,
      );
    }
  } catch (err) {
    console.warn('[createEmployeeBridge] 回填请求异常:', err);
  }
}

/**
 * ⭐ v1.0.34 / plan 092 W1 —— 提案弹窗的**倒计时**。
 *
 * ⚠️ 为什么要有：sidecar 只等 `timeoutMs`（3 分钟）⇒ 弹窗必须**自己**关掉，
 *   否则用户会看到一个「已经作废」的窗口（plan 085 G3 的同款坑：
 *   FE 写死 135s / sidecar 等 60s ⇒ 窗口成僵尸）。
 */
const ProposalCountdown: FC<{
  deadline: number;
  onExpire: () => void;
}> = ({ deadline, onExpire }) => {
  const [remain, setRemain] = useState(() =>
    Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
  );
  // ⚠️ onExpire 每次渲染都是新函数 ⇒ 用 ref 固定它，否则定时器会被反复重建。
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemain(left);
      if (left <= 0) expireRef.current();
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  return (
    <span className="text-xs text-claude-textTertiary">
      {remain > 0 ? `${remain} 秒后自动取消` : '已超时，等待关闭…'}
    </span>
  );
};

/** 提案弹窗的兜底自毁时长（sidecar 没下发 timeoutMs 时用）。
 *  ⛔ 必须**不大于** sidecar 的等待时长 —— 否则弹窗会活得比
 *    sidecar 的耐心更久 ⇒ 用户点「同意」时 sidecar 已经放弃了。
 *  ⭐ 取**共享真相源**那个值 ⇒ 两端同源（plan 085 G3）。 */
export const PROPOSAL_CONFIRM_FALLBACK_MS = PROPOSAL_CONFIRM_TIMEOUT_MS;

/** 用户确认对话框的注入点（测试可替换，避免真弹窗）。 */
export type ConfirmFn = (evt: CreateEmployeeRequestEvent) => Promise<boolean>;

/**
 * ⭐ v1.0.34 / plan 092 W1 —— **提案确认**的注入点（测试可替换）。
 */
export type ProposalConfirmFn = (evt: CreateEmployeeProposalEvent) => Promise<boolean>;

/** 提案预览的正文（弹窗与工具输出共用同一份口径 ⇒ 不会各说各话）。 */
export function proposalPreviewLines(d: EmployeeDraftPayload): string[] {
  return [
    `职位：${d.roleTitle ?? d.title ?? d.name}`,
    d.department ? `部门：${d.department}` : '',
    `工具权限：${d.toolAccess}`,
    d.isFallback ? '兜底员工：是（无匹配时由它接单）' : '',
    '',
    '人格描述：',
    d.systemPrompt,
  ].filter(Boolean);
}

/**
 * ⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认弹窗**（真的弹，真的等人点）。
 *
 * ⚠️ 为什么必须有（真机 2026-11-05）：
 *   老实现里**没有这一步** ⇒ 模型说「请在弹窗里确认」时，弹窗根本不存在
 *   ⇒ 用户反复在对话里说「同意」。
 */
let proposalConfirmFn: ProposalConfirmFn = async (evt) => {
  // antd v5：Modal 不再挂在 `modal` 属性上（v4 的 `modal.confirm` 已移除）
  const { Modal } = await import('antd');
  // ⭐ v1.0.34 / plan 085 W1 —— 系统级确认必须盖住决策点遮罩
  //   （antd 默认 zIndex 1000 ⇒ 旧实现里被 9900 的审批遮罩压在下面）。
  const { DIALOG_LAYERS } = await import('../../components/common/dialog-layers');
  const d = evt.draft;
  const timeoutMs =
    typeof evt.timeoutMs === 'number' && evt.timeoutMs > 0
      ? evt.timeoutMs
      : PROPOSAL_CONFIRM_FALLBACK_MS;
  const deadline = Date.now() + timeoutMs;
  const orgName = await orgNameOf(d.orgId);
  const lines = [
    ...(d.orgId ? [`所属组织：${orgName ?? d.orgId}`] : []),
    ...proposalPreviewLines(d),
  ];
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (v: boolean) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    // ⚠️ modal 实例要在 content 渲染之后才拿得到 ⇒ 用 ref 兜住
    //   （倒计时到期时要主动 destroy）。
    let modalRef: { destroy?: () => void } | null = null;
    const expire = () => {
      settle(false);
      modalRef?.destroy?.();
    };
    modalRef = Modal.confirm({
      title: `创建员工「${d.name}」？`,
      width: 520,
      zIndex: DIALOG_LAYERS.system,
      content: (
        <div>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: 0 }}>
            {lines.join('\n')}
          </pre>
          <div className="mt-2 text-right">
            <ProposalCountdown deadline={deadline} onExpire={expire} />
          </div>
        </div>
      ),
      okText: '同意创建',
      cancelText: '取消',
      onOk: () => settle(true),
      onCancel: () => settle(false),
      afterClose: () => settle(false),
    });
  });
};

/**
 * ⚠️ 落库阶段的**兜底**确认框（`confirmed !== true` 时才用）。
 *
 * ⭐ v1.0.34 / plan 092 W1 —— 现在**正常路径走不到这里**了
 *   （提案阶段已经弹过一次，人点过了）。
 *   保留它是为了**兼容老 sidecar**（没发 `confirmed` 字段）⇒ 那时仍弹窗
 *   ⇒ 不会因为升级桌面端就静默建人（fail-safe 默认值）。
 */
let confirmFn: ConfirmFn = async (evt) => {
  // antd v5：Modal 不再挂在 `modal` 属性上（v4 的 `modal.confirm` 已移除）
  const { Modal } = await import('antd');
  // ⭐ v1.0.34 / plan 085 W1 —— 系统级确认必须盖住决策点遮罩
  //   （antd 默认 zIndex 1000 ⇒ 旧实现里被 9900 的审批遮罩压在下面）。
  const { DIALOG_LAYERS } = await import('../../components/common/dialog-layers');
  const d = evt.draft;
  const orgName = await orgNameOf(d.orgId);
  const lines = [
    ...(d.orgId ? [`所属组织：${orgName ?? d.orgId}`] : []),
    ...proposalPreviewLines(d),
  ];
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (v: boolean) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    Modal.confirm({
      title: `创建员工「${d.name}」？`,
      width: 520,
      zIndex: DIALOG_LAYERS.system,
      content: (
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: 0 }}>
          {lines.join('\n')}
        </pre>
      ),
      okText: '确认创建',
      cancelText: '取消',
      onOk: () => settle(true),
      onCancel: () => settle(false),
      afterClose: () => settle(false),
    });
  });
};

/** 测试可替换确认行为。 */
export function __setConfirmFn(fn: ConfirmFn): void {
  confirmFn = fn;
}

/** 测试可替换提案确认行为。 */
export function __setProposalConfirmFn(fn: ProposalConfirmFn): void {
  proposalConfirmFn = fn;
}

/**
 * ⭐ v1.0.34 / plan 092 W1 —— **幂等表**：approvalId → 已建成的员工。
 *
 * ⚠️ 为什么需要（真机 2026-11-05）：一次提案建出了**两个**同名员工。
 *   机制：sidecar 等桌面回执只有 30s，而桌面那个弹窗是**等人点**的 ⇒
 *   用户稍微慢一点，sidecar 就报「桌面端未响应」⇒ 模型以为失败 ⇒ 重新提案 ⇒
 *   而桌面那边用户其实点了 ⇒ 又建一个。
 *   ⇒ 现在弹窗移到**提案阶段**（3 分钟，等得起），落库阶段不再等人；
 *   再加上这张表 ⇒ **同一个提案重复到达 ⇒ 同一个员工**。
 */
const createdByApprovalId = new Map<string, { id?: string; name?: string }>();

/** 测试用：当前记住的幂等条目数。 */
export function createdByApprovalIdCount(): number {
  return createdByApprovalId.size;
}

/**
 * 处理一次创建请求：确认 → 落库 → 回填。
 *
 * 导出以便 `dispatchCreateEmployeeRequest` 之外直接调用（单测）。
 */
export async function handleCreateEmployeeRequest(
  evt: CreateEmployeeRequestEvent,
): Promise<void> {
  try {
    // ⭐ 幂等：同一个 approvalId 已经建过 ⇒ 直接回同一个结果，**不再新建**。
    if (evt.approvalId) {
      const cached = createdByApprovalId.get(evt.approvalId);
      if (cached) {
        await submitResult(evt.callId, { ok: true, id: cached.id, name: cached.name });
        return;
      }
    }

    // ⭐ 人已在**提案弹窗**里点头 ⇒ 不再弹第二次（老 sidecar 没这个字段 ⇒ 仍弹）。
    const approved = evt.confirmed === true ? true : await confirmFn(evt);
    if (!approved) {
      await submitResult(evt.callId, { ok: false, error: '用户取消了创建' });
      return;
    }
    // ⭐⭐ 组织归属（真机 2026-11-03 的根因修复）。
    //
    // ⚠️ 旧写法：`orgId: evt.draft.orgId ?? 'default'`
    //   ⇒ sidecar 从不传 orgId ⇒ 恒为 `'default'` ⇒ **悬空组织**
    //   ⇒ 员工建成功了但面板永远不显示（`employee_list` 按 org 过滤），
    //     CEO 派给它的会话还报「员工数据缺失」。
    //
    // ⇒ 现在：**sidecar 解析（数据库真相）→ 桌面兜底（当前组织）→ 都拿不到就报错**。
    //   ⛔ 绝不再写 `'default'` —— 那等于建了一个看不见的员工。
    const orgId = evt.draft.orgId?.trim() || (await currentOrgId());
    if (!orgId) {
      await submitResult(evt.callId, {
        ok: false,
        error:
          '无法确定新员工所属的组织（当前没有选中的组织）—— ' +
          '请先在「组织」页选中一个组织后重试。',
      });
      return;
    }
    const created = await invoke<{ id?: string; name?: string }>('employee_create', {
      input: {
        name: evt.draft.name,
        role: evt.draft.role,
        orgId,
        avatarType: 'none',
        capabilities: [],
        knowledgeBaseIds: [],
        systemPrompt: evt.draft.systemPrompt,
        // ⭐ 职位 —— 少了它，列表里显示的是 `role`（'member'）
        title: evt.draft.title ?? evt.draft.roleTitle,
        roleTitle: evt.draft.roleTitle,
        department: evt.draft.department,
        icon: evt.draft.icon,
        toolAccess: evt.draft.toolAccess,
        isFallback: evt.draft.isFallback,
      },
    });
    if (evt.approvalId) {
      createdByApprovalId.set(evt.approvalId, {
        id: created?.id,
        name: created?.name ?? evt.draft.name,
      });
      // 有界：只留最近的若干条（会话很长时不能无限增长）。
      while (createdByApprovalId.size > 200) {
        const oldest = createdByApprovalId.keys().next().value;
        if (oldest === undefined) break;
        createdByApprovalId.delete(oldest);
      }
    }
    // ⭐⭐ 刷新员工列表（真机 2026-11-05：建成功了但右侧「成员」列表不显示）。
    await refreshEmployeeList(orgId);
    await submitResult(evt.callId, {
      ok: true,
      id: created?.id,
      name: created?.name ?? evt.draft.name,
    });
  } catch (err) {
    await submitResult(evt.callId, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 事件分发入口（供 `adapters/agent-server.ts` 的 bus 订阅调用）。
 *
 * ⭐ 校验失败**静默丢弃**并留下 warn：bus 的每一帧都可能是 SSE 重放的，
 * 重复投递由这里的 `handledCallIds` 幂等吸收（同 ask 的处理）。
 */
const handledCallIds = new Set<string>();

export function handleCreateEmployeeRequestEvent(payload: unknown): void {
  const evt = payload as CreateEmployeeRequestEvent | undefined;
  if (!evt || typeof evt !== 'object' || !evt.callId || !evt.draft) {
    console.warn('[createEmployeeBridge] 收到不合法载荷，已丢弃');
    return;
  }
  if (handledCallIds.has(evt.callId)) return;
  handledCallIds.add(evt.callId);
  // 简单的容量上限，避免长会话无限增长
  if (handledCallIds.size > 200) {
    const first = handledCallIds.values().next().value;
    if (first) handledCallIds.delete(first);
  }
  void handleCreateEmployeeRequest(evt);
}

/**
 * ⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认事件**的入口。
 *
 * ⛔ 这一步**只问人**，什么都不写：
 *   · 用户点「同意创建」⇒ 回填 `{ok:true}` ⇒ sidecar 才发放 approvalId；
 *   · 用户点「取消」/ 超时 ⇒ 回填 `{ok:false}` ⇒ sidecar **不发** approvalId
 *     ⇒ 模型没法 commit ⇒ D-1 的确认闸门**第一次真的生效**。
 */
const handledProposalCallIds = new Set<string>();

export function handleCreateEmployeeProposalEvent(payload: unknown): void {
  const evt = payload as CreateEmployeeProposalEvent | undefined;
  if (!evt || typeof evt !== 'object' || !evt.callId || !evt.draft) {
    console.warn('[createEmployeeBridge] 收到不合法提案载荷，已丢弃');
    return;
  }
  if (handledProposalCallIds.has(evt.callId)) return;
  handledProposalCallIds.add(evt.callId);
  if (handledProposalCallIds.size > 200) {
    const first = handledProposalCallIds.values().next().value;
    if (first) handledProposalCallIds.delete(first);
  }
  void (async () => {
    const approved = await proposalConfirmFn(evt);
    await submitResult(
      evt.callId,
      approved
        ? { ok: true }
        : { ok: false, error: '用户没有确认这个创建提案' },
    );
  })();
}
