/**
 * features/feedback/components/MyIssuesSegment.tsx —— 「我的」视角（plan 121 · W2）
 *
 * ## 为什么搬到这里
 *
 * 用户 2026-11-14 图3 批注：「把 **当前用户的反馈** 列表 mv 到「发现」-「反馈」页面
 * 或者给用户一个独立的个人中心，把所有属于个人的内容都显示出来，你来合理设计」。
 *
 * ⇒ 选了**搬进「发现 › 反馈」页**（页内二级分段「队列 / 我的」），不新建个人中心：
 *   - 反馈的个人视角与队列**同源** ⇒ 同一个页里两个视角，不用来回跳；
 *   - 个人内容目前只有「我的问题」+「我的贡献」两项 ⇒ 撑不起一个顶级页面；
 *   - 「隐私与遥测」留在设置页（那是**设置**，不是反馈）。
 *
 * ## 顺带回答「如何提高等级」
 *
 * 用户图4 批注：「平台管理，没有对用户等级进行监管处置的地方，也没有说明，如何提高等级？」
 * ⇒ 这里把**等级阶梯**用人话写清楚（等级 = 平台审核过的贡献者资格，不是客户端能自选的）。
 *
 * @module features/feedback/components/MyIssuesSegment
 */
import React, { useCallback, useEffect, useState } from 'react';

import { toUserFacingError } from '../../../services/gatewayError';
import {
  getMyContributorProfile,
  IssueAuthRequiredError,
  listMyIssues,
  type ContributorProfile,
  type IssueSummary,
} from '../../../services/issues/issueClient';
import { Alert, EmptyState, SectionTitle, Tag } from './parts';

const OFFICIAL_ISSUES_URL = 'https://limschain.com/issues';

/**
 * ⭐ 等级阶梯（人话）。
 *
 * ⚠️ 这是**说明**，不是判据 —— 能不能认领仍**只**由服务端给出
 * （plan 113 硬边界 #2：客户端不复制「status + type」判据）。
 */
const LEVEL_LADDER = [
  { level: 'L1 / L2', text: '登录即可浏览全部反馈队列；还不能认领。' },
  { level: 'L3', text: '可认领 P2 / P3 反馈（需平台审核后开通）。' },
  { level: 'L3 + 5 单 + 4.5 分', text: '额外可认领 P1 反馈。' },
  { level: 'L4 / 平台管理员', text: '可认领 P0 反馈；管理员不受等级限制。' },
];

export function MyIssuesSegment() {
  const [profile, setProfile] = useState<ContributorProfile | null>(null);
  const [issues, setIssues] = useState<IssueSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [result, nextProfile] = await Promise.all([
        listMyIssues(),
        getMyContributorProfile().catch(() => null),
      ]);
      setIssues(result.items);
      setProfile(nextProfile);
      setNeedLogin(false);
    } catch (err) {
      if (err instanceof IssueAuthRequiredError) setNeedLogin(true);
      else setError(toUserFacingError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="px-4 py-6 text-center text-[12px] text-claude-textSecondary" data-testid="my-issues-loading">
        正在加载你的反馈与贡献…
      </div>
    );
  }

  if (needLogin) {
    return (
      <div className="px-4 py-6" data-testid="my-issues-need-login">
        <Alert tone="info" title="登录后查看">
          登录亿检链账号后，这里会显示你提交的问题、修复进展与贡献等级。
        </Alert>
      </div>
    );
  }

  return (
    <div className="px-4 py-3 space-y-3" data-testid="my-issues-segment">
      {error ? (
        <Alert tone="error" title="加载失败">{error}</Alert>
      ) : null}

      {/* 我的贡献 */}
      <section className="rounded-lg border border-claude-border bg-claude-surface">
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-[14px] font-semibold text-claude-text">我的贡献</h2>
            <p className="mt-1 text-[12px] text-claude-textSecondary">
              修复公开反馈会累计完成数与评分；等级决定你能认领哪一档反馈。
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {profile?.isAdmin ? <Tag tone="gold" title="平台管理员：不受等级限制">管理员</Tag> : null}
            <span
              data-testid="my-contributor-level"
              className="rounded-full bg-claude-accent/10 px-2.5 py-1 text-xs font-semibold text-claude-accent"
            >
              {profile?.level ?? '—'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 px-4 py-3 text-xs">
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2">
            <div className="text-[11px] text-claude-textSecondary">已完成</div>
            <div className="mt-0.5 text-base font-semibold text-claude-text">{profile?.completedCount ?? 0}</div>
          </div>
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2">
            <div className="text-[11px] text-claude-textSecondary">评分</div>
            <div className="mt-0.5 text-base font-semibold text-claude-text">
              {profile?.ratingAvg || '—'}
              <span className="ml-1 text-[10px] font-normal text-claude-textSecondary">
                ({profile?.ratingCount ?? 0})
              </span>
            </div>
          </div>
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2">
            <div className="text-[11px] text-claude-textSecondary">状态</div>
            <div className="mt-0.5 text-base font-semibold text-claude-text">{profile?.status ?? '—'}</div>
          </div>
        </div>

        {/* ⭐ 等级阶梯：回答「如何提高等级」 */}
        <div className="px-4 pb-3">
          <SectionTitle>等级怎么算、怎么提高</SectionTitle>
          <ul className="space-y-1.5 text-[12px] leading-relaxed">
            {LEVEL_LADDER.map(item => (
              <li key={item.level} className="flex gap-2">
                <span className="shrink-0 w-[132px] text-claude-textTertiary">{item.level}</span>
                <span className="text-claude-textSecondary">{item.text}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] leading-5 text-claude-textTertiary">
            说明：等级由平台审核后调整（不是客户端能自选的）；浏览反馈**不受等级限制**，只有「认领」才需要等级。
          </p>
        </div>
      </section>

      {/* 我提交的问题 */}
      <section className="rounded-lg border border-claude-border bg-claude-surface">
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-[14px] font-semibold text-claude-text">我提交的问题</h2>
            <p className="mt-1 text-[12px] text-claude-textSecondary">
              你提交的反馈、崩溃与修复进展都集中在这里；公开讨论在官方问题页。
            </p>
          </div>
          <a
            href={OFFICIAL_ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-claude-accent hover:underline shrink-0"
          >
            打开公开问题页 ↗
          </a>
        </div>

        {issues.length === 0 ? (
          <EmptyState
            icon="📝"
            title="还没有提交过问题"
            hint="崩溃时右上角通知条可以「提交并跟踪」；也可以到公开问题页提交反馈。"
          />
        ) : (
          <div className="divide-y divide-claude-border/60">
            {issues.map(issue => (
              <a
                key={issue.publicNo}
                href={`${OFFICIAL_ISSUES_URL}/${issue.publicNo}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-claude-surfaceHover"
              >
                <span className="font-mono text-[11px] text-claude-textSecondary">{issue.publicNo}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-claude-text">{issue.title}</span>
                <span className="rounded-full bg-claude-surfaceInset px-2 py-0.5 text-[10px] text-claude-textSecondary">
                  {issue.status}
                </span>
              </a>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default MyIssuesSegment;
