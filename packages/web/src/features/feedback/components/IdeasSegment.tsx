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
 *   3. 本地**自动建一个项目文件夹**并绑定远端 uuid ⇒ 认领完就能开工。
 *
 * ⇒ 「下沉为反馈」这条链路**整个取消**：同一份诉求不该在两张表各有一份状态。
 *
 * @module features/feedback/components/IdeasSegment
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';

import { showAppToast } from '../../../services/toast';
import { toUserFacingError } from '../../../services/gatewayError';
import { useDdnHubAccountSession } from '../../../hooks/useDdnHubAccountSession';
import { createProject, setActiveProject } from '../../../store/slices/project.slice';
import { claimIdea, fetchIdeas } from '../ideasApi';
import { createIdeaProject } from '../ideaProject';
import { IDEA_STATUS_META } from '../constants';
import type { FeedbackIdea } from '../types';
import { DrawerShell } from './DrawerShell';
import { Alert, EmptyState, SecondaryButton, Tag } from './parts';

export function IdeasSegment({
  onSelectIdea,
}: {
  /**
   * ⭐ v1.0.34 / plan 117 —— 点创意标题时**在右栏「内容」页签**打开这条创意
   *   （用户批注：「点击 在右侧栏的 内容浏览器 里打开吧」）。
   */
  onSelectIdea?: (idea: FeedbackIdea) => void;
} = {}) {
  const dispatch = useDispatch();
  const { loggedIn, login } = useDdnHubAccountSession();

  const [items, setItems] = useState<FeedbackIdea[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [claiming, setClaiming] = useState<FeedbackIdea | null>(null);
  const [plan, setPlan] = useState('');
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimPending, setClaimPending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchIdeas();
      setItems(result.items);
    } catch (err) {
      setError(toUserFacingError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const voting = items.filter(item => item.status === 'voting').length;
  const hit = items.filter(item => item.status === 'hit').length;

  const openClaim = useCallback((idea: FeedbackIdea) => {
    setClaiming(idea);
    setPlan('');
    setClaimError(null);
  }, []);

  const closeClaim = useCallback(() => {
    if (claimPending) return;
    setClaiming(null);
    setClaimError(null);
  }, [claimPending]);

  const confirmClaim = useCallback(async () => {
    if (!claiming || claimPending) return;
    setClaimPending(true);
    setClaimError(null);
    try {
      const result = await claimIdea(claiming.sourceId, plan.trim());
      // ⭐ 远端建好项目 ⇒ 本地自动建一个工作区（文件夹），并绑定远端 uuid。
      const local = await createIdeaProject({
        title: claiming.title,
        plan: plan.trim(),
        ideaId: claiming.id,
        remoteProjectUuid: result.project.uuid,
        summary: claiming.summary,
        author: claiming.author,
        votes: claiming.votes,
      });
      const action = dispatch(
        createProject({
          name: local.name,
          description: claiming.summary || `认领的创意：${claiming.title}`,
          path: local.path,
          sourceType: 'local',
          tags: claiming.category ? [ claiming.category ] : [],
          author: claiming.author,
        }),
      );
      dispatch(setActiveProject(action.payload.id));

      setClaiming(null);
      setPlan('');
      showAppToast(`已认领，本地项目「${local.name}」已创建`, 'info');
      void load();
    } catch (err) {
      // ⭐ 服务端的原文（票数未达标 / 已被他人认领 / 权限不足 …）直接展示，
      //   但**剥掉 JSON 外壳**（用户批注：不要把 json 数据甩给用户）。
      setClaimError(toUserFacingError(err));
    } finally {
      setClaimPending(false);
    }
  }, [claiming, claimPending, dispatch, load, plan]);

  const rows = useMemo(() => items, [items]);

  return (
    <div className="p-4 space-y-3" data-testid="ideas-segment">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[17px] font-semibold text-claude-text">创意</h1>
          <p className="text-[12px] text-claude-textSecondary mt-1 max-w-[96ch]">
            大家提的想法。认领一条就会为你建一个项目，认领完就能开工。
          </p>
        </div>
        <SecondaryButton onClick={load} testId="ideas-refresh">刷新</SecondaryButton>
      </div>

      <div className="flex gap-2.5 flex-wrap">
        <Metric value={items.length} label="创意总数" />
        <Metric value={voting} label="投票中" />
        <Metric value={hit} label="已达标" />
      </div>

      <section className="rounded-lg border border-claude-border bg-claude-surface overflow-hidden">
        <div className="px-3 py-2 border-b border-claude-border">
          <h2 className="text-[13px] font-semibold text-claude-text">创意列表</h2>
        </div>

        {loading ? (
          <div className="p-6 text-center text-[12px] text-claude-textSecondary">加载中：正在拉取创意…</div>
        ) : error ? (
          <div className="p-4">
            <Alert tone="error" title="创意列表加载失败">{error}</Alert>
          </div>
        ) : rows.length === 0 ? (
          <EmptyState title="暂时没有创意" hint="创意来自 ddn-hub 的公开内容接口，可能还没有内容。" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] border-collapse" data-testid="idea-table">
              <thead>
                <tr className="bg-claude-surfaceInset/60 text-claude-textTertiary text-[11.5px]">
                  <th className="text-left font-medium px-3 py-2 min-w-[240px]">标题</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">分类</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">支持票数</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">推进状态</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">作者</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(idea => {
                  const meta = IDEA_STATUS_META[idea.status || 'voting'] || { label: idea.status || '—', tone: 'gray' };
                  return (
                    <tr key={idea.id} className="border-t border-claude-border/60 hover:bg-claude-surfaceHover">
                      <td className="px-3 py-2">
                        {onSelectIdea ? (
                          <button
                            type="button"
                            onClick={() => onSelectIdea(idea)}
                            title={idea.title}
                            data-testid={`idea-open-${idea.id}`}
                            className="block text-left max-w-[380px] truncate font-medium text-claude-text hover:text-claude-accent"
                          >
                            {idea.title}
                          </button>
                        ) : (
                          <span className="block max-w-[380px] truncate font-medium text-claude-text" title={idea.title}>
                            {idea.title}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Tag tone="gray">{idea.category || '—'}</Tag>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11.5px] text-claude-textSecondary whitespace-nowrap">
                        {idea.votes ?? 0} ▲
                      </td>
                      <td className="px-3 py-2">
                        <Tag tone={meta.tone}>{meta.label}</Tag>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11.5px] text-claude-textSecondary whitespace-nowrap">
                        {idea.author || '—'}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex gap-1.5 justify-end">
                          <SecondaryButton onClick={() => openClaim(idea)} testId={`idea-claim-${idea.id}`}>
                            我来实现
                          </SecondaryButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <DrawerShell
        open={Boolean(claiming)}
        onClose={closeClaim}
        title={claiming?.title || ''}
        meta={claiming ? `分类 ${claiming.category || '—'} · ${claiming.votes ?? 0} 票 · ${claiming.author || '匿名'}` : ''}
        testId="idea-claim-drawer"
        footer={
          <>
            <SecondaryButton tone="primary" disabled={claimPending || !plan.trim()} onClick={() => void confirmClaim()} testId="idea-claim-confirm">
              {claimPending ? '处理中…' : '我来实现'}
            </SecondaryButton>
            <SecondaryButton disabled={claimPending} onClick={closeClaim}>取消</SecondaryButton>
          </>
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
              认领会在 ddn-hub 上登记你的承诺并建一个项目，同时在本机建一个同名项目文件夹。
            </div>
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

          {claimError ? (
            <Alert tone="error" title="认领失败">{claimError}</Alert>
          ) : null}
        </div>
      </DrawerShell>
    </div>
  );
}

function Metric({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-lg border border-claude-border bg-claude-surface px-3.5 py-2 shadow-subtle">
      <div className="text-[17px] font-semibold text-claude-text tabular-nums">{value}</div>
      <div className="text-[11px] text-claude-textSecondary mt-0.5">{label}</div>
    </div>
  );
}
