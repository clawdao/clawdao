/**
 * features/feedback/components/IdeasSegment.tsx —— 创意页（plan 099 / §22 W-C · plan 113 可认领）
 *
 * ⭐ **plan 113 之前**：只读页 + 一大段「不能认领」的说明 + STEP1/2/3 流程草图
 *   + 「下沉为反馈 · 待新增」禁用按钮（用户批注：「何必要专门生成 issue？」
 *   「流程草图…客户端需要知道吗？」）。
 *
 * ⭐ **现在**：创意的唯一动作就是**认领** ——
 *   1. 填一句实现计划（服务端既有端点**必填**）；
 *   2. 服务端在事务里建**远端项目**（认领记录 + 项目，= 公开承诺）；
 *   3. 本地**自动建一个应用文件夹**（含 `docs/创意方案.md`）并绑定远端 uuid；
 *   4. **自动模式**：审批通过 / 直接认领即派一个无人值守员工任务开始执行
 *      （对齐「反馈」的托管回合）；**手动模式**：停在「已认领」，给
 *      「直接执行」「进入会话」两个按钮。
 *
 * ⇒ 「下沉为反馈」这条链路**整个取消**：同一份诉求不该在两张表各有一份状态。
 *
 * @module features/feedback/components/IdeasSegment
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useStore } from 'react-redux';

import { showAppToast } from '../../../services/toast';
import { toUserFacingError } from '../../../services/gatewayError';
import { useDdnHubAccountSession } from '../../../hooks/useDdnHubAccountSession';
import type { AppDispatch } from '../../../store';
import { setActiveProject } from '../../../store/slices/project.slice';
import {
  claimIdea,
  fetchIdeas,
  fetchMyClaimRequests,
  isClaimApprovalRequired,
  submitClaimRequest,
  type ClaimApplicationSummary,
} from '../ideasApi';
import {
  getIdeaExecutionMode,
  getIdeaExecutionRecord,
  hasIdeaExecutionStarted,
  ideaExecutionKey,
  navigateToIdeaApps,
  openIdeaInBoss,
  prepareIdeaProject,
  refreshIdeaSpecIfNeeded,
  setIdeaExecutionMode,
  startIdeaExecution,
  type IdeaExecutionInput,
  type IdeaExecutionMode,
} from '../ideaExecution';
import { IDEA_STATUS_META } from '../constants';
import type { FeedbackIdea } from '../types';
import { DrawerShell } from './DrawerShell';
import { Alert, EmptyState, SecondaryButton, Segmented, Tag } from './parts';
import { SelectionPanel, type IdeaDetailAction } from './SelectionPanel';

export function IdeasSegment({
  onSelectIdea,
  onRegisterDetailAction,
  onCountChange,
}: {
  /**
   * ⭐ v1.0.34 / plan 117 —— 点创意标题时**在右栏「内容」页签**打开这条创意
   *   （用户批注：「点击 在右侧栏的 内容浏览器 里打开吧」）。
   */
  onSelectIdea?: (idea: FeedbackIdea) => void;
  /**
   * ⭐ v1.0.41 / plan 199 —— 把「行动区」动作（我来实现 / 查看执行）登记给右栏详情，
   *   复用本列表既有的认领抽屉（单一机制，不在详情里另写一套）。
   */
  onRegisterDetailAction?: (handler: (action: IdeaDetailAction, idea: FeedbackIdea) => void) => void;
  /** ⭐ plan 202 —— 把创意条数回报给发现页页签（`创意 n`）。 */
  onCountChange?: (count: number) => void;
} = {}) {
  const dispatch = useDispatch<AppDispatch>();
  const reduxStore = useStore();
  const { loggedIn, login } = useDdnHubAccountSession();

  const [items, setItems] = useState<FeedbackIdea[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** ⭐ plan 202 —— 双栏右侧详情当前展示的创意（默认第一条）。 */
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [claiming, setClaiming] = useState<FeedbackIdea | null>(null);
  const [plan, setPlan] = useState('');
  const [claimError, setClaimError] = useState<string | null>(null);
  /** 服务端明确说「票数未达标，可提交申请」⇒ 在错误提示里给出申请按钮。 */
  const [approvalSuggested, setApprovalSuggested] = useState(false);
  const [claimPending, setClaimPending] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const [applications, setApplications] = useState<ClaimApplicationSummary[]>([]);
  const [applicationError, setApplicationError] = useState<string | null>(null);
  const [executionMode, setExecutionMode] = useState<IdeaExecutionMode>(() => getIdeaExecutionMode());
  const [executing, setExecuting] = useState(false);
  const [executionNotice, setExecutionNotice] = useState<string | null>(null);
  /** 自动执行在途 / 已尝试过的申请（失败可由下一轮轮询重试）。 */
  const autoRunInFlight = useRef(false);
  const autoRunAttempted = useRef(new Set<string>());
  const healedSpecs = useRef(new Set<string>());

  /** 单独轮询我的申请状态（失败不连坐创意列表，也不把列表打回 loading）。 */
  const pollApplications = useCallback(async () => {
    try {
      const mine = await fetchMyClaimRequests();
      setApplications(prev => (
        prev.length === mine.length && prev.every((app, i) => app.id === mine[i]?.id && app.status === mine[i]?.status)
          ? prev
          : mine
      ));
      setApplicationError(null);
      return mine;
    } catch (err) {
      setApplicationError(toUserFacingError(err));
      return null;
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [result] = await Promise.all([ fetchIdeas(), pollApplications() ]);
      setItems(result.items);
    } catch (err) {
      setError(toUserFacingError(err));
    } finally {
      setLoading(false);
    }
  }, [pollApplications]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!loggedIn) return;
    const timer = window.setInterval(() => {
      void pollApplications();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [loggedIn, pollApplications]);

  // ⭐ plan 202 —— 创意条数回报给页签计数
  useEffect(() => {
    if (!loading && !error) onCountChange?.(items.length);
  }, [error, items.length, loading, onCountChange]);

  // ⭐ plan 202 —— 双栏右侧详情：默认选中第一条；列表刷新后若选中项不在列表中则回退第一条
  useEffect(() => {
    if (items.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId(prev => (prev && items.some(item => item.id === prev) ? prev : items[0].id));
  }, [items]);

  /** 每条创意对应的「我提交的申请」（列表按创建时间倒序，取最新一条）。 */
  const applicationByPostId = useMemo(() => {
    const map = new Map<number, ClaimApplicationSummary>();
    for (const app of applications) {
      const postId = Number(app.postId);
      if (Number.isFinite(postId) && !map.has(postId)) map.set(postId, app);
    }
    return map;
  }, [applications]);

  const applicationOf = useCallback(
    (idea: FeedbackIdea) => applicationByPostId.get(Number(idea.sourceId)),
    [applicationByPostId],
  );

  const openClaim = useCallback((idea: FeedbackIdea) => {
    const app = applicationOf(idea);
    setClaiming(idea);
    setPlan(app?.plan || '');
    setClaimError(null);
    setApprovalSuggested(false);
    setExecutionNotice(null);
  }, [applicationOf]);

  const closeClaim = useCallback(() => {
    if (claimPending || requestPending) return;
    setClaiming(null);
    setClaimError(null);
    setApprovalSuggested(false);
    setExecutionNotice(null);
  }, [claimPending, requestPending]);

  /** ⭐ plan 199 —— 右栏详情「行动区」动作：统一落回本列表的认领 / 执行抽屉。 */
  useEffect(() => {
    if (!onRegisterDetailAction) return;
    onRegisterDetailAction((_action, idea) => {
      openClaim(idea);
    });
  }, [onRegisterDetailAction, openClaim]);

  /** 审批通过后的申请 ⇒ 拼出本地项目与派工所需的输入。 */
  const inputForApplication = useCallback(
    (app: ClaimApplicationSummary): IdeaExecutionInput | null => {
      const idea = items.find(item => Number(item.sourceId) === Number(app.postId));
      if (!idea || !app.projectUuid) return null;
      return {
        idea,
        application: app,
        plan: app.plan || '',
        remoteProjectUuid: app.projectUuid,
      };
    },
    [items],
  );

  /** ⭐ 自动模式：审批通过后自动建项目 + 派一个无人值守员工任务（与「反馈」托管回合同构）。 */
  useEffect(() => {
    if (executionMode !== 'auto' || loading || autoRunInFlight.current) return;
    const ready = applications.find(app =>
      (app.status === 'accepted' || app.status === 'implemented')
      && app.projectUuid
      && !hasIdeaExecutionStarted(app.postId, app.id)
      && !autoRunAttempted.current.has(ideaExecutionKey(app.postId, app.id)),
    );
    if (!ready) return;
    const input = inputForApplication(ready);
    if (!input) return;

    const key = ideaExecutionKey(ready.postId, ready.id);
    autoRunAttempted.current.add(key);
    autoRunInFlight.current = true;
    void (async () => {
      try {
        const result = await startIdeaExecution(dispatch, input);
        setExecutionNotice(`已自动创建应用「${result.projectName}」并开始执行，可在任务中心查看进度`);
        showAppToast(`已认领，应用「${result.projectName}」已创建并开始执行`, 'info');
      } catch (err) {
        autoRunAttempted.current.delete(key);
        showAppToast(`创意自动执行启动失败：${toUserFacingError(err)}`, 'error');
      } finally {
        autoRunInFlight.current = false;
      }
    })();
  }, [applications, dispatch, executionMode, inputForApplication, loading]);

  /**
   * ⭐ 自愈：历史已创建的项目里若方案文档还是旧版「详情接口未提供正文」，
   *   后台补下真实正文，避免员工继续拿错方案执行（每条申请只尝试一次）。
   */
  useEffect(() => {
    if (loading) return;
    for (const app of applications) {
      if (!isClaimApproved(app.status)) continue;
      const key = ideaExecutionKey(app.postId, app.id);
      const record = getIdeaExecutionRecord(app.postId, app.id);
      if (!record || healedSpecs.current.has(key)) continue;
      const input = inputForApplication(app);
      if (!input) continue;
      healedSpecs.current.add(key);
      void refreshIdeaSpecIfNeeded(input, record.projectPath).catch(() => {});
    }
  }, [applications, inputForApplication, loading]);

  const confirmClaim = useCallback(async () => {
    if (!claiming || claimPending || requestPending) return;
    setClaimPending(true);
    setClaimError(null);
    setApprovalSuggested(false);
    try {
      const result = await claimIdea(claiming.sourceId, plan.trim());
      const input: IdeaExecutionInput = {
        idea: claiming,
        plan: plan.trim(),
        remoteProjectUuid: result.project.uuid,
      };
      // ⭐ 自动模式直接派工；手动模式只建应用，停在「已认领」等用户指令。
      const local = executionMode === 'auto'
        ? await startIdeaExecution(dispatch, input)
        : await prepareIdeaProject(dispatch, input);
      setClaiming(null);
      setPlan('');
      setExecutionNotice(null);
      showAppToast(
        executionMode === 'auto'
          ? `已认领，本地应用「${local.projectName}」已创建并开始执行`
          : `已认领，本地应用「${local.projectName}」已创建`,
        'info',
      );
      void load();
    } catch (err) {
      // ⭐ 服务端的原文（票数未达标 / 已被他人认领 / 权限不足 …）直接展示，
      //   但**剥掉 JSON 外壳**（用户批注：不要把 json 数据甩给用户）。
      setClaimError(toUserFacingError(err));
      setApprovalSuggested(isClaimApprovalRequired(err));
    } finally {
      setClaimPending(false);
    }
  }, [claiming, claimPending, dispatch, executionMode, load, plan, requestPending]);

  /** 票数未达标 / 主动选择：提交认领申请，由平台审批（不建本地项目）。 */
  const confirmSubmitRequest = useCallback(async () => {
    if (!claiming || claimPending || requestPending) return;
    setRequestPending(true);
    setClaimError(null);
    setApprovalSuggested(false);
    try {
      await submitClaimRequest(claiming.sourceId, plan.trim());
      setClaiming(null);
      setPlan('');
      showAppToast('认领申请已提交，等待平台审批', 'info');
      void load();
    } catch (err) {
      setClaimError(toUserFacingError(err));
    } finally {
      setRequestPending(false);
    }
  }, [claiming, claimPending, load, plan, requestPending]);

  const rows = useMemo(() => items, [items]);
  const currentApp = claiming ? applicationOf(claiming) : undefined;
  const hasActiveApplication = Boolean(
    currentApp && ACTIVE_APPLICATION_STATUSES.includes(currentApp.status),
  );
  const approvedInput = useMemo(
    () => (currentApp && isClaimApproved(currentApp.status) ? inputForApplication(currentApp) : null),
    [currentApp, inputForApplication],
  );
  const approvedStarted = Boolean(
    approvedInput && hasIdeaExecutionStarted(approvedInput.idea.sourceId, approvedInput.application?.id),
  );

  const changeExecutionMode = useCallback((next: string) => {
    const mode: IdeaExecutionMode = next === 'manual' ? 'manual' : 'auto';
    setExecutionMode(mode);
    setIdeaExecutionMode(mode);
  }, []);

  /** 已认领状态下「打开应用」：跳到应用列表并激活对应项目。 */
  const handleOpenProject = useCallback(async () => {
    if (!approvedInput) return;
    try {
      const record = getIdeaExecutionRecord(approvedInput.idea.sourceId, approvedInput.application?.id);
      const projects = (reduxStore.getState() as any)?.project?.projects as Array<{ id: string; path: string }> | undefined;
      const existing = record && projects?.find(item => item.path === record.projectPath);
      if (existing) {
        // 项目已在应用列表里；若方案还是旧版缺正文，后台补齐，先激活跳过去
        void refreshIdeaSpecIfNeeded(approvedInput, record.projectPath).catch(() => false);
        dispatch(setActiveProject(existing.id));
        navigateToIdeaApps();
        return;
      }
      const local = await prepareIdeaProject(dispatch, approvedInput);
      setExecutionNotice(`应用「${local.projectName}」已创建，可在应用列表查看`);
      navigateToIdeaApps();
    } catch (err) {
      showAppToast(`打开应用失败：${toUserFacingError(err)}`, 'error');
    }
  }, [approvedInput, dispatch, reduxStore]);

  /** 「直接执行」：建项目 + 立即派一个无人值守员工任务（同自动模式）。 */
  const handleExecuteNow = useCallback(async () => {
    if (!approvedInput || executing) return;
    if (approvedStarted) {
      showAppToast('这条创意已启动执行，可在任务中心查看进度', 'info');
      return;
    }
    setExecuting(true);
    try {
      const result = await startIdeaExecution(dispatch, approvedInput);
      setExecutionNotice(`应用「${result.projectName}」已开始执行，可在任务中心查看进度`);
      showAppToast(`已开始执行「${result.projectName}」，可在任务中心查看进度`, 'info');
    } catch (err) {
      showAppToast(`启动执行失败：${toUserFacingError(err)}`, 'error');
    } finally {
      setExecuting(false);
    }
  }, [approvedInput, approvedStarted, dispatch, executing]);

  /** 「进入会话」：把创意方案带进老板页输入框，由用户下达指令开工。 */
  const handleEnterSession = useCallback(async () => {
    if (!approvedInput || executing) return;
    setExecuting(true);
    try {
      const local = getIdeaExecutionRecord(approvedInput.idea.sourceId, approvedInput.application?.id)
        ?? await prepareIdeaProject(dispatch, approvedInput);
      const result = openIdeaInBoss(approvedInput, local);
      if (result.ok) {
        showAppToast('已把创意方案带到老板页输入框，发送即可开工', 'info');
      } else {
        showAppToast(result.reason || '没能带到老板页', 'error');
      }
    } catch (err) {
      showAppToast(`进入会话失败：${toUserFacingError(err)}`, 'error');
    } finally {
      setExecuting(false);
    }
  }, [approvedInput, dispatch, executing]);

  const selectedIdea = rows.find(item => item.id === selectedId) ?? rows[0] ?? null;

  return (
    <div className="px-5 py-4 space-y-3" data-testid="ideas-segment">
      {applicationError ? (
        <Alert tone="warn" title="暂未取到我的认领申请状态">{applicationError}</Alert>
      ) : null}

      {executionNotice ? (
        <Alert tone="info" title="创意已开始执行" testId="idea-execution-notice">
          {executionNotice}
        </Alert>
      ) : null}

      {loading ? (
        <div className="rounded-xl border border-claude-border bg-claude-surface p-8 text-center text-[12px] text-claude-textSecondary">
          加载中：正在拉取创意…
        </div>
      ) : error ? (
        <Alert tone="error" title="创意列表加载失败">{error}</Alert>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-claude-border bg-claude-surface overflow-hidden">
          <EmptyState title="暂时没有创意" hint="创意来自 ddn-hub 的公开内容接口，可能还没有内容。" />
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.06fr)_minmax(380px,0.94fr)] gap-3.5 items-start">
          {/* 左列表：标题 + 分类 / 状态 / 作者 + 票数胶囊（对齐 demo） */}
          <section
            className="rounded-xl border border-claude-border bg-claude-surface overflow-hidden min-w-0"
            data-testid="idea-table"
          >
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-claude-border text-[11.5px] text-claude-textTertiary">
              <span>创意列表</span>
              <span>支持票数 / 推进状态</span>
            </div>
            {rows.map(idea => {
              const meta = IDEA_STATUS_META[idea.status || 'voting'] || { label: idea.status || '—', tone: 'gray' };
              const mine = applicationOf(idea);
              const mineMeta = mine ? APPLICATION_STATUS_TAG[mine.status] : undefined;
              const active = selectedIdea?.id === idea.id;
              return (
                <div
                  key={idea.id}
                  data-testid={`idea-row-${idea.id}`}
                  data-selected={active ? 'true' : 'false'}
                  onClick={() => {
                    setSelectedId(idea.id);
                    onSelectIdea?.(idea);
                  }}
                  className={`flex items-center gap-3 px-3.5 py-2.5 border-b border-claude-border/60 last:border-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-claude-accent/5 shadow-[inset_3px_0_0_0_var(--claude-accent)]'
                      : 'hover:bg-claude-surfaceHover'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        setSelectedId(idea.id);
                        onSelectIdea?.(idea);
                      }}
                      title={idea.title}
                      data-testid={`idea-open-${idea.id}`}
                      className="block max-w-full truncate text-left text-[13px] font-medium text-claude-text hover:text-claude-accent"
                    >
                      {idea.title}
                    </button>
                    <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px] text-claude-textTertiary">
                      <Tag tone="gray">{idea.category || '—'}</Tag>
                      <Tag tone={meta.tone}>{meta.label}</Tag>
                      <span>{idea.author || '匿名'}</span>
                      {mineMeta ? (
                        <Tag
                          tone={mineMeta.tone}
                          title={mine?.reviewRemark || undefined}
                          testId={`idea-application-${idea.id}`}
                        >
                          {mineMeta.label}
                        </Tag>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        setSelectedId(idea.id);
                        openClaim(idea);
                      }}
                      title="我来实现"
                      aria-label="我来实现"
                      data-testid={`idea-claim-${idea.id}`}
                      className="h-6 w-6 inline-flex items-center justify-center rounded-md border border-claude-border bg-claude-surface text-claude-textSecondary hover:border-claude-accent hover:text-claude-accent"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="w-3 h-3"
                        aria-hidden="true"
                      >
                        <path d="M5 12h14M13 6l6 6-6 6" />
                      </svg>
                    </button>
                    <span
                      data-testid={`idea-votes-${idea.id}`}
                      title={`${idea.votes ?? 0} 票支持`}
                      className="h-6 inline-flex items-center gap-1 px-2 rounded-md border border-claude-border bg-claude-surface text-[11.5px] text-claude-textSecondary tabular-nums"
                    >
                      <span aria-hidden="true" className="text-[10px]">▲</span>
                      <b className="font-semibold">{idea.votes ?? 0}</b>
                    </span>
                  </div>
                </div>
              );
            })}
          </section>

          {/* 右详情：常驻展示选中创意（四段详情由 SelectionPanel 统一渲染） */}
          <aside
            className="rounded-xl border border-claude-border bg-claude-surface overflow-hidden min-w-0 sticky top-2"
            data-testid="idea-detail-pane"
          >
            {selectedIdea ? (
              <SelectionPanel
                selection={{ kind: 'idea', idea: selectedIdea }}
                onIdeaAction={(_action, idea) => {
                  setSelectedId(idea.id);
                  openClaim(idea);
                }}
              />
            ) : null}
          </aside>
        </div>
      )}

      <DrawerShell
        open={Boolean(claiming)}
        onClose={closeClaim}
        title={claiming?.title || ''}
        meta={claiming ? `分类 ${claiming.category || '—'} · ${claiming.votes ?? 0} 票 · ${claiming.author || '匿名'}` : ''}
        testId="idea-claim-drawer"
        footer={
          approvedInput ? (
            <>
              <SecondaryButton onClick={() => void handleOpenProject()} testId="idea-open-project">
                打开应用
              </SecondaryButton>
              <SecondaryButton
                tone="primary"
                disabled={executing || approvedStarted}
                onClick={() => void handleExecuteNow()}
                testId="idea-execute-now"
              >
                {executing ? '启动中…' : '直接执行'}
              </SecondaryButton>
              <SecondaryButton disabled={executing} onClick={() => void handleEnterSession()} testId="idea-enter-session">
                进入会话
              </SecondaryButton>
              <SecondaryButton onClick={closeClaim}>关闭</SecondaryButton>
            </>
          ) : hasActiveApplication ? (
            <SecondaryButton disabled={claimPending || requestPending} onClick={closeClaim}>关闭</SecondaryButton>
          ) : (
            <>
              <SecondaryButton
                tone="primary"
                disabled={claimPending || requestPending || !plan.trim()}
                onClick={() => void confirmClaim()}
                testId="idea-claim-confirm"
              >
                {claimPending ? '处理中…' : '我来实现'}
              </SecondaryButton>
              <SecondaryButton
                disabled={claimPending || requestPending || !plan.trim()}
                onClick={() => void confirmSubmitRequest()}
                testId="idea-claim-request"
              >
                {requestPending ? '提交中…' : '提交认领申请'}
              </SecondaryButton>
              <SecondaryButton disabled={claimPending || requestPending} onClick={closeClaim}>取消</SecondaryButton>
            </>
          )
        }
      >
        <div className="space-y-3">
          {claiming?.summary ? (
            <div className="text-[12.5px] text-claude-textSecondary leading-relaxed">{claiming.summary}</div>
          ) : null}

          <div className="space-y-1.5">
            <label className="text-[12px] text-claude-text">实现计划（必填）</label>
            <textarea
              value={plan}
              onChange={event => setPlan(event.target.value)}
              rows={5}
              placeholder="打算怎么做、交付什么"
              data-testid="idea-claim-plan"
              className="w-full px-2 py-1.5 rounded-md border border-claude-border bg-claude-surface text-[12.5px] outline-none focus:border-claude-accent resize-y"
            />
            <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
              票数达标可直接认领：登记承诺并建一个项目，同时在本机建一个同名项目文件夹。
              票数未达标时可提交认领申请，由平台审批认领。
              认领 / 审批通过后会在本机创建应用并下载创意方案到 docs，再按执行方式派工。
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-claude-textSecondary">
            <span>执行方式</span>
            <Segmented
              testId="idea-execution-mode"
              value={executionMode}
              onChange={changeExecutionMode}
              options={[
                { value: 'auto', label: '自动执行' },
                { value: 'manual', label: '手动执行' },
              ]}
            />
            <span className="text-[11.5px] text-claude-textTertiary">
              {executionMode === 'auto' ? '认领 / 审批通过即自动派工执行' : '停在「已认领」，由你决定何时执行'}
            </span>
          </div>

          {!loggedIn ? (
            <Alert tone="warn" title="认领需要先登录">
              <button
                type="button"
                onClick={() => void login()}
                className="underline underline-offset-2"
                data-testid="idea-claim-login"
              >
                去登录
              </button>
            </Alert>
          ) : null}

          {currentApp ? (
            <Alert
              tone={currentApp.status === 'rejected' ? 'error' : 'warn'}
              title={APPLICATION_STATUS_TAG[currentApp.status]?.label || currentApp.status}
              testId="idea-application-status"
            >
              {currentApp.status === 'pending'
                ? '认领申请已提交，等待平台审批；审批通过后会自动创建应用并开始执行。'
                : isClaimApproved(currentApp.status)
                  ? approvedInput ? (
                    <div className="space-y-1.5">
                      <div>
                        平台已批准认领，本地应用「{approvedInput.idea.title}」已就绪
                        {approvedStarted ? '并已派工执行，可在任务中心查看进度。' : '，可直接执行或进入会话。'}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleOpenProject()}
                        className="underline underline-offset-2 font-medium"
                        data-testid="idea-project-link"
                      >
                        在应用列表查看 →
                      </button>
                    </div>
                  ) : (
                    '平台已批准认领，但结果里没有项目编号，请刷新后重试。'
                  )
                  : currentApp.reviewRemark || '平台审批未通过，可补充实现计划后重新提交。'}
            </Alert>
          ) : null}

          {claimError ? (
            <Alert tone="error" title="认领失败">
              {claimError}
              {approvalSuggested ? (
                <div className="mt-2">
                  <button
                    type="button"
                    disabled={requestPending || !plan.trim()}
                    onClick={() => void confirmSubmitRequest()}
                    className="underline underline-offset-2 font-medium"
                    data-testid="idea-claim-approval-fallback"
                  >
                    {requestPending ? '正在提交申请…' : '改为提交认领申请，由平台审批'}
                  </button>
                </div>
              ) : null}
            </Alert>
          ) : null}
        </div>
      </DrawerShell>
    </div>
  );
}

const APPLICATION_STATUS_TAG: Record<string, { label: string; tone: string }> = {
  pending: { label: '审批中', tone: 'gold' },
  accepted: { label: '已认领', tone: 'green' },
  implemented: { label: '已实现', tone: 'green' },
  rejected: { label: '已驳回', tone: 'red' },
  withdrawn: { label: '已撤回', tone: 'gray' },
};

/** 活跃申请期间不允许重复提交；已驳回 / 已撤回可重新申请。 */
const ACTIVE_APPLICATION_STATUSES = [ 'pending', 'accepted', 'implemented' ];

/** 平台已批准认领（服务端会同时给出 `projectUuid`）。 */
function isClaimApproved(status: string): boolean {
  return status === 'accepted' || status === 'implemented';
}
