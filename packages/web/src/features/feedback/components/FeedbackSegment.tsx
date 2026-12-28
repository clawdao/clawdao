/**
 * features/feedback/components/FeedbackSegment.tsx —— **通用 Issue 工作台**（plan 099 · plan 113 · **plan 122 W5 重构**）
 *
 * ## 这一页是什么（用户 2026-11-15 定调：「工作台做成通用的」）
 *
 * 工作台是**人操作**的地方 ⇒ 判据必须是人侧判据 ⇒ **列出全部 type，不按 type 过滤人侧操作**。
 * （取证：服务端人侧 `canClaim` 全程不看 type ⇒ 用户的直觉得到技术印证。）
 *
 * ## 两个作用域（同一个工作台，两种切面）
 *
 * | 界面页签（**用户口径**） | 内部 scope | 数据 | 说明 |
 * |---|---|---|---|
 * | **全部反馈** | `all` | 设备链路（`/api/v1/agent/issues`），不可用降级公开只读 | 服务端给什么渲染什么（G17） |
 * | **我的反馈** | `mine` | `GET /api/v1/user/issues?visibility=private` | ⭐ 同一条 issue + `visibility='private'` |
 *
 * ⚠️ 私有 issue **不是另一张表、不是另一个号段** —— 用户原话：「原来的 issues
 *   没有状态（private 或 public）字段吗？」⇒ 复用既有 `visibility` 列。
 *
 * ⭐ v1.0.35 / plan 123：界面**只说人话**（用户批注⑨）⇒ 页签叫「全部反馈 / 我的反馈」，
 *   「ddn-hub 全部 issues / 我的私有 issue」是**内部口径**，不再出现在界面上。
 *
 * ## ⭐⭐ plan 122 W5 修掉的两个真 bug
 *
 * - **Bug A**：旧实现把 **agent 判据**当**人**的判据渲染（`claimable` 含 type 白名单）
 *   ⇒ 改为**三道门分别渲染**（`issueGates.ts` + `IssueTable`）；
 * - **Bug B**：「认领」按钮接的是 **agent 端点** `issue_agent_claim_by_no` ⇒
 *   改为**人侧端点** `POST /api/v1/issues/:no/claim`（`claimIssueForUser`）。
 *
 * ## ⚠️ 顺带修的既有 bug：状态筛选是死的
 *
 * 旧实现 `:87` 的 `statuses`（状态 chips 选中集）**根本没传给取数**（`:134-140`）
 * ⇒ 只翻转高亮、不影响列表。现在真正进入查询（单值走服务端、多值在返回集上筛）。
 *
 * ## ⚠️ G8 / G9 / G16
 *
 * 界面不出现端点 / 字段名 / JSON；错误一律 `toUserFacingError()`；进度只在本机如实写明。
 *
 * @module features/feedback/components/FeedbackSegment
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import { showAppToast } from '../../../services/toast';
import { toUserFacingError } from '../../../services/gatewayError';
import { safeConfirm } from '../../../services/confirmService';
import { store } from '../../../store';
import { getClientId } from '../../../services/clientIdentity';
import { IssueAuthRequiredError } from '../../../services/issues/issueClient';
import { claimIssueForUser, claimNextIssue, fetchDeviceStatus, fetchIssueDetail } from '../agentApi';
import { browseManagedIssues, browseMyIssues, browseQueue } from '../browseQueue';
import { ISSUE_STATUS_META, STATUS_CHIP_ORDER } from '../constants';
import { bindIssue, clearBoundIssue, getBoundIssue, subscribeBoundIssue } from '../sessionBinding';
import type { FeedbackDeviceStatus, FeedbackIssue, WorkbenchScope } from '../types';
import { useAutoPair } from '../useAutoPair';
import { useManagedIssues } from '../../task-center/useManagedIssues';
import { describeDaemon, describeInstanceRegistration, describeLocalExecution, type LocalManagedState } from '../dispatchState';
import {
  adoptClaimedIssue,
  enableManaged,
  executeNow,
  hostConflictMessage,
  isHostConflictError,
  type ManageRequest,
} from '../manageClient';
import { openIssueInBoss } from '../openInBoss';
import { FeedbackSidePanel } from './FeedbackSidePanel';
import { FeedbackWorkbench } from './FeedbackWorkbench';
import { IssueDrawer } from './IssueDrawer';
import { ManageScheduleModal } from './ManageScheduleModal';
import { NewIssueModal } from './NewIssueModal';
import { Alert, Segmented, SecondaryButton } from './parts';

/** 类型筛选（7 类 + 全部）。 */
const TYPE_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'feature', label: '需求' },
  { value: 'crash', label: '崩溃' },
  { value: 'bug', label: 'Bug' },
  { value: 'question', label: '讨论' },
  { value: 'feedback', label: '反馈' },
  { value: 'security', label: '安全' },
  { value: 'docs', label: '文档' },
];

export function FeedbackSegment({
  onSelectIssue,
}: {
  /** 点列表行时**在右栏「内容」页签**打开（plan 117）；不传则退回抽屉。 */
  onSelectIssue?: (issue: FeedbackIssue) => void;
} = {}) {
  // ── 作用域 ──────────────────────────────────────────────────────────
  const [scope, setScope] = useState<WorkbenchScope>('all');

  // ── 数据 ────────────────────────────────────────────────────────────
  const [status, setStatus] = useState<FeedbackDeviceStatus | null>(null);
  const [items, setItems] = useState<FeedbackIssue[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [listReady, setListReady] = useState(true);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  /** ⭐ 未登录（私有作用域不可用）。 */
  const [guest, setGuest] = useState(false);
  /**
   * ⭐⭐ v1.0.38 / plan 175 —— **本机 CID**（客户端身份）。
   *
   * ⚠️ 「我的反馈」优先按 **CID** 取（服务端支持时）；服务端不支持 ⇒ 回退账号维度
   *   并**如实提示**（绝不静默显示 0 —— 用户批注①）。
   */
  const [clientId, setClientId] = useState<string | null>(null);

  // ── 筛选 ────────────────────────────────────────────────────────────
  const [type, setType] = useState('');
  const [priority, setPriority] = useState('all');
  /** ⭐⭐ 状态多选（修：这个状态以前**根本没传给取数** ⇒ 筛选是死的）。 */
  const [statuses, setStatuses] = useState<string[]>([]);
  const [keyword, setKeyword] = useState('');
  const [queueView, setQueueView] = useState<'all' | 'claimable'>('all');

  // ── 弹层 ────────────────────────────────────────────────────────────
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerIssue, setDrawerIssue] = useState<FeedbackIssue | null>(null);
  const [drawerMode, setDrawerMode] = useState<'detail' | 'claim'>('detail');
  const [claimPending, setClaimPending] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [bound, setBound] = useState<FeedbackIssue | null>(getBoundIssue());

  /** 托管排期弹窗（**勾选开关不直接托管** ⇒ 先弹窗，取消则复位）。 */
  const [manageTarget, setManageTarget] = useState<FeedbackIssue | null>(null);
  const [newIssueOpen, setNewIssueOpen] = useState(false);

  const [now, setNow] = useState(Date.now());
  /**
   * ⭐⭐ v1.0.35 / plan 123 —— 当前组织 id（取本机员工清单用）。
   *
   * ## 修掉的真 bug（用户 2026-11-16 批注①：「为什么读不到？」）
   *
   * 旧实现读的是 **`state.orgEditor.currentOrgId`**（**画布编辑器**的组织）⇒
   * 反馈页几乎永远拿到 `null` ⇒ 托管弹窗里「指定执行人」永远是禁用态
   * （提示「当前没有组织上下文，读不到本机员工清单」）。
   *
   * ⭐ 而**全仓员工清单的真源**是 `state.org.currentOrg?.id ?? organizations[0]?.id`
   *   （员工页 `EmployeeManager.tsx`、右栏 `right-panel.tsx`、花名册 `member-roster.tsx`
   *   全都是这一个）⇒ 反馈页**读错了 slice**。
   *
   * ⚠️ 刻意**不用** `useAppSelector`：本组件会被**裸渲染**（无 Provider）或挂在只有
   *   最小 store 上（既有守卫测试就是这么做的）⇒ hook 版会抛
   *   「could not find react-redux context value」⇒ 炸掉一堆不相关用例。
   *   ⇒ 改成**订阅 store**（组织可能晚于本组件加载 ⇒ 订阅才能拿到后来的值）。
   */
  const [orgId, setOrgId] = useState<string | null>(null);
  useEffect(() => {
    const readOrgId = () => {
      try {
        const state = store.getState() as any;
        const current = state?.org?.currentOrg?.id;
        const first = state?.org?.organizations?.[0]?.id;
        const next = typeof current === 'string' && current ? current : typeof first === 'string' && first ? first : null;
        setOrgId(prev => (prev === next ? prev : next));
      } catch {
        setOrgId(prev => (prev === null ? prev : null));
      }
    };
    readOrgId();
    return store.subscribe(readOrgId);
  }, []);
  const managed = useManagedIssues(30_000);

  useEffect(() => subscribeBoundIssue(() => setBound(getBoundIssue())), []);

  // ⭐⭐ plan 175 —— 取本机 CID（唯一出口：`services/clientIdentity`）。
  useEffect(() => {
    let alive = true;
    void getClientId()
      .then(id => {
        if (alive) setClientId(id);
      })
      .catch(() => {
        if (alive) setClientId(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 每秒推进一次时间（相对时间 + 租约倒计时共用）
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await fetchDeviceStatus());
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  /**
   * 取数（按作用域分派）。
   *
   * ⚠️ **客户端不按域过滤**（G17）：服务端给什么就渲染什么。
   */
  const loadList = useCallback(async () => {
    setLoading(true);
    setListError(null);
    setQueueNotice(null);
    try {
      if (scope === 'mine') {
        // ⭐⭐ plan 175 —— **可切换查询源**：CID 优先，取不到回退账号维度。
        // ⭐⭐ plan 048 —— **不再写死 `visibility: 'private'`**：页签叫「我的反馈」
        //   （不是「我的私有反馈」）。CL-3 是 public，但作者就是当前账号，
        //   写死 private 会让它在这一页永远消失（真机 2026-12-11 报）。
        //   服务端已按（CID ∨ 账号）∧ 可见面收口，客户端不做第二道过滤。
        const result = await browseMyIssues(
          { pageSize: 50 },
          { clientId },
        );
        setItems(result.items);
        setTotal(result.total);
        setGuest(false);
        setListReady(true);
        setQueueNotice(result.notice);
        return;
      }
      if (scope === 'managed') {
        // ⭐⭐ plan 175 —— **服务端定向下发给本机**的托管单（网页端点的托管/排期）。
        const result = await browseManagedIssues({ limit: 50 });
        setItems(result.items);
        setTotal(result.total);
        setGuest(false);
        setListReady(true);
        setQueueNotice(result.notice);
        return;
      }
      const result = await browseQueue({
        ...(type ? { type } : {}),
        ...(priority === 'all' ? {} : { priority: Number(priority) }),
        // ⭐⭐ 修：状态筛选**真正**进入查询（以前这里是死代码）
        ...(statuses.length > 0 ? { statuses } : {}),
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        ...(queueView === 'all' ? { view: 'all' as const } : {}),
        limit: 50,
      });
      setItems(result.items);
      setTotal(result.total);
      setQueueNotice(result.notice);
      setGuest(false);
      setListReady(true);
    } catch (error) {
      // ⭐ 原始串留着判「未登录 / 服务端未就绪」；**显示**给人看的才是剥过的短句（G16）
      const raw = error instanceof Error ? error.message : String(error);
      setItems([]);
      setTotal(0);
      // ⭐⭐ plan 175 —— 游客判定改用 **`instanceof`**：
      //   旧实现用正则 `/需要登录|未登录|401|unauthorized/` ⇒ 服务端 403 的 msg
      //   只要含「登录」二字就被当成游客 ⇒ **服务端给的人话被吞成「需要登录」**（G16 违规）。
      const needLogin = error instanceof IssueAuthRequiredError;
      setGuest(needLogin);
      // ⚠️ 未登录**不是错误**（私有作用域需要登录是正常的）⇒ 不弹红条
      setListError(needLogin ? null : toUserFacingError(error));
      setListReady(!/\b(404|501|not found|不存在)\b/i.test(raw));
    } finally {
      setLoading(false);
    }
  }, [scope, type, priority, statuses, keyword, queueView, clientId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // 登录即自动连接修复终端（plan 113）；连上后刷新状态与列表
  const { state: connection, error: connectionError, retry, reconnect, login } = useAutoPair(result => {
    if (result.instanceRebound) {
      showAppToast('这台机器已用当前账号重新注册，托管单现在可以下发到本机（旧账号上的托管不会迁移）', 'info');
    }
    // ⭐ plan 180：重新连接会轮换 instanceId ⇒ 必须立刻重读本机执行态，
    //   否则弹窗仍拿旧 id 去写服务端托管（403「只能托管到你自己注册过的机器上」，
    //   用户看到的就是「弹窗点了没反应」）。
    void managed.refresh();
    void refreshStatus();
    void loadList();
  });

  const selectIssue = useCallback(
    (issue: FeedbackIssue) => {
      if (onSelectIssue) {
        onSelectIssue(issue);
        return;
      }
      setDrawerMode('detail');
      setDrawerOpen(true);
      setClaimError(null);
      setDrawerIssue(issue);
    },
    [onSelectIssue],
  );

  /** ⭐ 人侧认领（**Bug B 修复**：不再走 agent 端点）。 */
  const startClaim = useCallback((issue: FeedbackIssue) => {
    setDrawerIssue(issue);
    setDrawerMode('claim');
    setDrawerOpen(true);
    setClaimError(null);
  }, []);

  const confirmClaim = useCallback(async () => {
    if (!drawerIssue) return;
    setClaimPending(true);
    setClaimError(null);
    try {
      await claimIssueForUser(drawerIssue.publicNo);
      // ⭐⭐ plan 126 W2 —— 登记本机执行态 + 唤醒长轮询（否则人认领了但本机不接
      //   ⇒ 租约永远拿不到 ⇒ 人也没法回报）。
      //   ⚠️ 客户端**不**自己调 `setManaged`、**不**自己算 instance id（判据在服务端）。
      const adopted = await adoptClaimedIssue(drawerIssue);
      showAppToast(`${drawerIssue.publicNo} 已认领 · ${adopted.message}`, 'info');
      setDrawerMode('detail');
      await Promise.all([refreshStatus(), loadList()]);
    } catch (error) {
      setClaimError(toUserFacingError(error));
    } finally {
      setClaimPending(false);
    }
  }, [drawerIssue, refreshStatus, loadList]);

  /** 长轮询抢单（⚠️ 这条**是** agent 侧动作 ⇒ 仍走 agent 端点，语义正确）。 */
  const pollClaim = useCallback(async () => {
    try {
      const result = await claimNextIssue(5);
      if (!result.claimed || !result.issue) {
        // ⚠️ 说清「谁」没有 —— 否则会和「人的认领」混淆（Lead 裁决 1）
        showAppToast('本机 ClawDao 现在没有可领的条目', 'info');
        return;
      }
      setDrawerIssue(result.issue);
      setDrawerMode('detail');
      setDrawerOpen(true);
      showAppToast(`${result.issue.publicNo} 已领取`, 'info');
      await Promise.all([refreshStatus(), loadList()]);
    } catch (error) {
      showAppToast(`本机 ClawDao 领单失败：${toUserFacingError(error)}`, 'error');
    }
  }, [refreshStatus, loadList]);

  /**
   * ⭐⭐ plan 047 §9（用户 2026-12-10 确认）：「处理」= 弹确认框 → **一键进托管池**。
   *
   * 确认后做两件事（顺序不能反，manageClient 契约）：
   *   ① `enableManaged`（urgent）—— 先落**服务端**托管事实（登录态只在前端有）；
   *   ② `bindIssue` —— 同时写入当前员工会话（想手动盯着也能盯）。
   *
   * ⚠️ ① 失败 ⇒ 不执行 ② 之外的一切（本机不再领是自然结果），错误人话透出。
   */
  /**
   * ⭐⭐ **托管请求被服务端 409 拒绝**（典型：这条已经被**别的客户端**执行完成）⇒
   *   清晰提示 + **立刻重读列表**（那一行会按服务端 `canHost=false` 收敛成「已完成」）。
   *
   * ⚠️ 不静默失败：既弹提示，也刷新 —— 否则用户看到的仍是可勾选的旧行。
   */
  const handleHostConflict = useCallback(
    (publicNo: string, error: unknown) => {
      showAppToast(hostConflictMessage(publicNo, error), 'error');
      void loadList();
    },
    [loadList],
  );

  const handleIssue = useCallback(
    (issue: FeedbackIssue) => {
      void (async () => {
        const ok = await safeConfirm(
          `把 ${issue.publicNo} 交给 ClawDao 托管处理？\n将以紧急模式写入托管池，本机 ClawDao 自动持续承接；执行结束后自动把结果回写到平台（结案 / 追问缺失信息 / 失败原因）。`,
          { title: '处理这条反馈', confirmLabel: '进托管池', kind: 'info' },
        );
        if (!ok) return;
        bindIssue(issue);
        try {
          const result = await enableManaged({
            publicNo: issue.publicNo,
            mode: 'urgent',
            title: issue.title,
            issueType: issue.type,
            priority: issue.priority,
          });
          showAppToast(result.message, 'info');
          await loadList();
          managed.refresh();
        } catch (error) {
          if (isHostConflictError(error)) {
            handleHostConflict(issue.publicNo, error);
            return;
          }
          showAppToast(`进托管池失败：${toUserFacingError(error)}`, 'error');
        }
      })();
    },
    [loadList, managed, handleHostConflict],
  );

  /**
   * ⭐ v1.0.35 / plan 123 —— 「在老板页打开」= **真的带过去**（不再只弹一句提示）。
   *
   * 用户 2026-11-16 批注⑥：「难道不能将内容复制并跳转到「老板」页？」
   * ⇒ 把 issue 正文写进老板页输入框（交接稿）并跳过去（`openInBoss.ts`）。
   *
   * ⭐⭐ v1.0.35 / plan 126 W3 —— 交接稿带**诊断字段**（`env` / `answers` / `labels`）
   *   与**私有栈**（`crash`）⇒ 这些**全部来自服务端响应**
   *   （`issue_agent_detail` 的 `issue` / `context`）。
   *   ⚠️ **web 不判断租约**：服务端在持有效租约时才给 `context.crash`，
   *   无租约时它就是 `null` ⇒ 这里原样搬运（C3：客户端不推断判据）。
   */
  const handleOpenInBoss = useCallback(() => {
    if (!bound) {
      showAppToast('当前会话还没有绑定 issue —— 先在列表点「处理」', 'info');
      return;
    }
    void (async () => {
      let draft = bound;
      try {
        const detail = await fetchIssueDetail(bound.publicNo);
        draft = {
          ...bound,
          ...(detail.issue || {}),
          // ⭐ B 档私有栈：**服务端给什么就是什么**（无租约 ⇒ null ⇒ 不带）。
          crash: detail.context?.crash ?? detail.issue?.crash ?? null,
        };
      } catch {
        // 取不到详情 ⇒ 降级成「只有基本字段」的交接稿（**不带**任何私有数据）。
        draft = { ...bound, crash: null };
      }
      const result = openIssueInBoss(draft);
      if (result.ok) {
        showAppToast(`已把 ${bound.publicNo} 带到老板页输入框，发送即可开工`, 'info');
      } else {
        showAppToast(result.reason || '没能带到老板页', 'error');
      }
    })();
  }, [bound]);

  /** ⭐ 本机执行态（与「服务端状态」分开 —— 用户批注⑤）。 */
  const boundLocalExecution = useMemo(() => {
    if (!bound) return describeLocalExecution(null);
    const row = managed.items.find(item => item.publicNo === bound.publicNo);
    return describeLocalExecution(row?.managed ?? null);
  }, [bound, managed.items]);

  /**
   * ⭐⭐ v1.0.35 / plan 123 —— **本机实例在 ddn-hub 的注册状态**（托管定向的前提）。
   *
   * ## 为什么要它（用户批注②「已经登录了」的另一半）
   *
   * 服务端 `setManaged` 的 `instanceId` 判据：**必须注册在当前账号名下**，否则 403
   *   「只能托管到你自己注册过的机器上」⇒ 而**不传** `instanceId` 也**不等于**能下发
   *   （服务端 `autoManagedWhere` 要求 `auto_manage->>'instanceId'` **精确相等**）
   *   ⇒ 唯一的路是「这台机器注册成功」。
   *
   * ⇒ 客户端**提前把这件事说清楚**，而不是等提交后弹一句「需要登录」。
   */
  const instanceWarning = useMemo(() => {
    if (!managed.instanceId) {
      return '本机还没向 ddn-hub 注册过实例 —— 托管单没法定向到这台电脑';
    }
    if (managed.daemon?.lastRegisteredAt) return null;
    const reason = managed.daemon?.lastRegistrationError;
    return reason
      ? `本机实例还没在 ddn-hub 注册成功（${reason}）—— 托管单没法定向到这台电脑`
      : '本机实例还没在 ddn-hub 注册成功 —— 托管单没法定向到这台电脑';
  }, [managed.instanceId, managed.daemon]);

  /**
   * ⭐ 托管开关：开 ⇒ 弹排期弹窗（**不直接托管**）；关 ⇒ 直接取消。
   *
   * ⭐⭐ plan 047 §9（用户 2026-12-10 确认）：**本机执行中禁取消** ——
   *   执行中取消会留下半成品改动；要停止走「会话中止 ⇒ 失败终态」的链路。
   */
  const handleToggleManage = useCallback(
    (issue: FeedbackIssue, next: boolean) => {
      if (next) {
        setManageTarget(issue);
        return;
      }
      const localRunning =
        managed.items.find(item => item.publicNo === issue.publicNo)?.managed?.status === 'running';
      if (localRunning) {
        showAppToast(
          `${issue.publicNo} 本机执行中，不能取消托管 —— 要停止请在对应员工会话里中止（会记为失败并回写原因）`,
          'error',
        );
        return;
      }
      // 取消托管 ⇒ 只写服务端（本机不再领是自然结果）
      void (async () => {
        try {
          const { disableManaged } = await import('../manageClient');
          await disableManaged(issue.publicNo);
          showAppToast(`${issue.publicNo} 已取消托管`, 'info');
          await loadList();
        } catch (error) {
          if (isHostConflictError(error)) {
            handleHostConflict(issue.publicNo, error);
            return;
          }
          showAppToast(`取消托管失败：${toUserFacingError(error)}`, 'error');
        }
      })();
    },
    [loadList, managed, handleHostConflict],
  );

  /** 排期弹窗确认 ⇒ 先写服务端，再登记本机（顺序由 `manageClient` 保证）。 */
  const confirmManage = useCallback(
    async (request: ManageRequest) => {
      const target = manageTarget;
      try {
        const result = await enableManaged(request);
        setManageTarget(null);
        showAppToast(result.message, 'info');
        await loadList();
        if (target && result.serverOk) {
          // 托管成功后立刻让本机执行侧下拉一次（承接任务 Tab 才能马上看到）
          managed.refresh();
        }
      } catch (error) {
        // ⭐⭐ 409（这条已被别的客户端执行完成）⇒ 关掉弹窗 + 清晰提示 + 重读列表
        //   （那一行会按服务端 `canHost=false` 收敛成「已完成」；不静默失败）。
        if (isHostConflictError(error)) {
          setManageTarget(null);
          handleHostConflict(request.publicNo, error);
          return;
        }
        // ⭐ plan 123：把服务端的人话**原样**透出；若卡在「实例没注册」，
        //   再补上**本机**的注册失败原因（两边合起来才是完整答案）。
        const base = toUserFacingError(error);
        const regError = managed.daemon?.lastRegistrationError;
        throw new Error(regError && /机器|实例/.test(base) ? `${base}（本机注册失败：${regError}）` : base);
      }
    },
    [manageTarget, loadList, managed, handleHostConflict],
  );

  /** ⭐ 「立即执行」：先把服务端置紧急，再唤醒本机。 */
  const handleExecuteNow = useCallback(
    (issue: FeedbackIssue) => {
      void (async () => {
        try {
          const result = await executeNow({
            publicNo: issue.publicNo,
            mode: 'urgent',
            title: issue.title,
            issueType: issue.type,
            priority: issue.priority,
            instanceId: managed.instanceId,
          });
          showAppToast(result.message, 'info');
          await loadList();
          managed.refresh();
        } catch (error) {
          if (isHostConflictError(error)) {
            handleHostConflict(issue.publicNo, error);
            return;
          }
          showAppToast(`下发失败：${toUserFacingError(error)}`, 'error');
        }
      })();
    },
    [loadList, managed, handleHostConflict],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
    return counts;
  }, [items]);

  /**
   * ⭐⭐ plan 175 —— **本机执行态**（按编号）。
   *
   * ⚠️ 真源是 sidecar 的 `managed_issues`（第 ③ 层，不上报服务端）
   *   ⇒ 拿不到就是「拿不到」，**不拿服务端状态顶替**。
   */
  const localStates = useMemo(() => {
    const map: Record<string, LocalManagedState> = {};
    for (const item of managed.items) {
      if (item.managed) map[item.publicNo] = item.managed;
    }
    return map;
  }, [managed.items]);

  const toggleStatus = (value: string) => {
    setStatuses(prev => (prev.includes(value) ? prev.filter(item => item !== value) : [...prev, value]));
  };

  const resetFilters = () => {
    setType('');
    setPriority('all');
    setStatuses([]);
    setKeyword('');
  };

  const lease = status?.leases?.[0] || null;
  const leaseRemainingMs = lease ? Math.max(0, new Date(lease.leaseExpiresAt).getTime() - now) : 0;
  const leaseExpired = Boolean(lease) && leaseRemainingMs <= 0;
  const daemonInfo = describeDaemon(managed.daemon);
  /**
   * ⭐⭐ 2026-12-09 —— 本机实例注册问题（终态 vs 可自愈）。
   *
   * 终态 = 同一 DAO 内已绑到另一个账号（`instanceId` 被占）⇒ 重试不会好
   * ⇒ 必须给用户一个**可操作的出口**（「重新连接」= force 重新配对 + 重建本机执行器）。
   */
  const registrationProblem = useMemo(
    () => describeInstanceRegistration(managed.daemon),
    [managed.daemon],
  );

  return (
    <div className="h-full w-full flex bg-claude-bg" data-testid="feedback-segment">
      <FeedbackSidePanel
        status={status}
        connection={connection}
        connectionError={connectionError}
        onRetryConnection={retry}
        onReconnect={reconnect}
        onLogin={() => void login()}
        onRefreshStatus={refreshStatus}
        bound={bound}
        onClearBound={clearBoundIssue}
        onOpenSession={handleOpenInBoss}
        localExecution={boundLocalExecution}
        leaseRemainingMs={leaseRemainingMs}
        leaseExpired={leaseExpired}
      />

      <div className="flex-1 min-w-0 flex flex-col overflow-y-auto">
        <div className="px-4 py-3 space-y-2">
          {/* 页头 */}
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h1 className="text-[17px] font-semibold text-claude-text flex items-center gap-2">
                Issue 工作台
              </h1>
              {/* ⭐ v1.0.35 / plan 123 —— 作用域切换（用户口径：**全部反馈 / 我的反馈**） */}
              <div className="mt-2">
                <Segmented
                  testId="feedback-scope-switch"
                  value={scope}
                  onChange={next => setScope(next === 'mine' ? 'mine' : next === 'managed' ? 'managed' : 'all')}
                  options={[
                    { value: 'all', label: '全部反馈' },
                    { value: 'mine', label: '我的反馈' },
                    // ⭐⭐ plan 175 —— 「本机托管」：服务端**定向推给这台电脑**的托管单
                    //   （网页端点的「修改托管 / 排期」就是这一路 ⇒ 用户批注②）。
                    { value: 'managed', label: '本机托管' },
                  ]}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* ⭐ 两个动作**主体不同**，措辞必须分开（Lead 裁决 1）：
                  「认领」= **人**认领（人侧端点）；这里 = **本机 ClawDao** 从公共池抢单。
                  ⚠️ plan 123：说明文字**收进按钮的 hover**（用户批注 ⑧），
                  不再在页面上挂一段解释性文字。 */}
              {scope === 'all' ? (
                <SecondaryButton
                  onClick={() => void pollClaim()}
                  testId="feedback-poll-claim"
                  title={
                    '本机 ClawDao 会从公共池里自动领一条来修；你自己想处理某一条，就点那一行右侧的「认领」。'
                  }
                >
                  让 ClawDao 自动领一条
                </SecondaryButton>
              ) : null}
              <SecondaryButton onClick={() => void loadList()} testId="feedback-refresh">
                刷新
              </SecondaryButton>
            </div>
          </div>

          {/* ⭐ 本机执行器状态条（「立即执行」三态的事实来源） */}
          <div
            data-testid="feedback-daemon-status"
            data-online={daemonInfo.online ? 'true' : 'false'}
            className="flex items-center gap-2 rounded-lg border border-claude-border bg-claude-surface px-3 py-1.5 text-[11px] text-claude-textSecondary"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${daemonInfo.online ? 'bg-claude-accent' : 'bg-claude-textTertiary'}`} />
            {daemonInfo.text}
          </div>

          {/* 工具栏（只在「全部」作用域有意义） */}
          {scope === 'all' ? (
            <section className="rounded-lg border border-claude-border bg-claude-surface">
              <div className="px-3 py-2 flex flex-col gap-2 border-b border-claude-border">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11.5px] text-claude-textTertiary">类型</span>
                  <select
                    value={type}
                    onChange={event => setType(event.target.value)}
                    data-testid="feedback-filter-type"
                    className="h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                  >
                    {TYPE_OPTIONS.map(option => (
                      <option key={option.value || 'all'} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-[11.5px] text-claude-textTertiary ml-1">状态</span>
                  <span className="flex gap-1.5 flex-wrap">
                    {STATUS_CHIP_ORDER.map(value => {
                      const meta = ISSUE_STATUS_META[value];
                      const active = statuses.includes(value);
                      return (
                        <button
                          key={value}
                          type="button"
                          onClick={() => toggleStatus(value)}
                          aria-pressed={active}
                          data-testid={`feedback-status-chip-${value}`}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] inline-flex items-center gap-1 transition-colors ${
                            active
                              ? 'bg-claude-accent/10 border-claude-accent text-claude-accent font-medium'
                              : 'border-claude-border bg-claude-surface text-claude-textSecondary hover:border-claude-accent'
                          }`}
                        >
                          {meta.label}
                          <span className="text-claude-textTertiary tabular-nums">{statusCounts[value] || 0}</span>
                        </button>
                      );
                    })}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    value={keyword}
                    onChange={event => setKeyword(event.target.value)}
                    placeholder="编号 / 标题"
                    data-testid="feedback-filter-keyword"
                    className="h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] w-[200px] outline-none focus:border-claude-accent"
                  />
                  <Segmented
                    testId="feedback-queue-view"
                    value={queueView}
                    onChange={next => setQueueView(next === 'claimable' ? 'claimable' : 'all')}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'claimable', label: '可领池' },
                    ]}
                  />
                  <SecondaryButton onClick={resetFilters} testId="feedback-filter-reset">
                    重置
                  </SecondaryButton>
                </div>
              </div>
            </section>
          ) : null}

          {/* ⭐⭐ 2026-12-09 —— 本机实例**注册**问题（终态 ⇒ 终态提示 + 重新连接出口）。
              旧实现只禅一行黄字、且 sidecar 每 30s 重试一次 409（日志里 25,855 条）。
              ⇒ 现在：`blocked`（instanceId 已绑别的账号）= 终态，明确提示 + 「重新连接」按钮；
                      可恢复错误 = 告知已改为指数退避重试（不需用户动手）。 */}
          {registrationProblem ? (
            <div
              data-testid="feedback-daemon-registration-error"
              data-terminal={registrationProblem.terminal ? 'true' : 'false'}
              className={`flex items-start gap-2 rounded-lg border px-3 py-1.5 text-[11px] ${
                registrationProblem.terminal
                  ? 'border-claude-error/40 bg-claude-error/10 text-claude-error'
                  : 'border-claude-warning/40 bg-claude-warning/10 text-claude-warning'
              }`}
            >
              <div className="flex-1 min-w-0">
                <div>{registrationProblem.label}</div>
                {registrationProblem.detail ? (
                  <div
                    data-testid="feedback-daemon-registration-detail"
                    className="mt-0.5 text-claude-textSecondary break-all"
                  >
                    服务端原话：{registrationProblem.detail}
                  </div>
                ) : null}
              </div>
              {registrationProblem.terminal ? (
                <SecondaryButton
                  onClick={() => reconnect()}
                  disabled={connection === 'connecting'}
                  testId="feedback-instance-reconnect"
                  title="用当前登录账号重新注册这台电脑：重新签发设备令牌；若本机仍属于旧账号，会自动换一个新的机器身份并重建本机执行器（旧账号上的托管不会迁移）"
                >
                  {connection === 'connecting' ? '正在重新连接…' : '重新连接'}
                </SecondaryButton>
              ) : null}
            </div>
          ) : null}

          {/* 主体：作用域说明 + 统计卡（fbStats）+ 列表 */}
          <FeedbackWorkbench
            scope={scope}
            items={items}
            total={total}
            loading={loading}
            error={listError}
            queueNotice={queueNotice}
            listReady={listReady}
            guest={guest}
            now={now}
            leasedPublicNo={lease?.publicNo || null}
            daemon={managed.daemon}
            localStates={localStates}
            onSelectIssue={selectIssue}
            onClaim={startClaim}
            onHandle={handleIssue}
            onToggleManage={handleToggleManage}
            onNewIssue={() => setNewIssueOpen(true)}
          />

          {/* 「立即执行」入口（有托管中的条目才显示） */}
          {items.some(item => item.autoManage?.mgEnabled === true || item.srv === true) ? (
            <div className="flex flex-wrap items-center gap-2" data-testid="feedback-execute-now">
              <span className="text-[11px] text-claude-textSecondary">已托管的条目可以立即下发：</span>
              {items
                .filter(item => item.autoManage?.mgEnabled === true || item.srv === true)
                .slice(0, 5)
                .map(item => (
                  <SecondaryButton
                    key={item.publicNo}
                    onClick={() => handleExecuteNow(item)}
                    testId={`execute-now-${item.publicNo}`}
                  >
                    立即执行 {item.publicNo}
                  </SecondaryButton>
                ))}
            </div>
          ) : null}

          {!listReady ? (
            <Alert tone="warn" title="服务端未就绪">
              服务端还没有这一路数据时，这里如实显示为不可用 —— 不画假数据。
            </Alert>
          ) : null}
        </div>
      </div>

      {/* 弹层 */}
      <IssueDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        issue={drawerIssue}
        mode={drawerMode}
        claimPending={claimPending}
        claimError={claimError}
        onBackToDetail={() => setDrawerMode('detail')}
        onConfirmClaim={() => void confirmClaim()}
        onHandle={() => {
          if (drawerIssue) handleIssue(drawerIssue);
        }}
      />

      <ManageScheduleModal
        open={Boolean(manageTarget)}
        publicNo={manageTarget?.publicNo ?? ''}
        title={manageTarget?.title ?? ''}
        orgId={orgId}
        instanceId={managed.instanceId}
        instanceWarning={instanceWarning}
        onCancel={() => setManageTarget(null)}
        onConfirm={confirmManage}
      />

      <NewIssueModal
        open={newIssueOpen}
        defaultVisibility={scope === 'mine' ? 'private' : 'public'}
        onClose={() => setNewIssueOpen(false)}
        onCreated={publicNo => {
          setNewIssueOpen(false);
          showAppToast(`${publicNo} 已创建`, 'info');
          void loadList();
        }}
      />
    </div>
  );
}

export default FeedbackSegment;
