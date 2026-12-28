/**
 * v1.0.24 — BossPage（前 CEO chat 改名 + A4 升级）
 *
 * The existing CEO chat page (v1.0.13) is preserved unchanged. We wrap it in
 * a BossPage that adds two A4 (employee self-evolution) review surfaces:
 *
 *   - "A4 审核" tab — pending promotion records awaiting user action
 *   - "历史" tab — last 20 promotion records (any state)
 *   - "录播" tab — v1.0.26 C3 recordings via clawdao-live-studio (ADR-028)
 *
 * Why a rename: per the plan (§2.8 ADR-020) the brand shifts from "CEO chat"
 * to "老板页" so the user mental model matches the new self-evolution
 * capability. The internal component id stays `CeoChatPage` so we don't
 * churn 50+ import sites.
 */

import React, { useState } from 'react';
import { useAppSelector } from '../../store/hooks';
import { CeoChat } from '../../stage/components/ceo-chat';
import { AttemptReview } from './AttemptReview';
import { PromotionList } from './PromotionList';
import { RecordingsTab } from '../RecordingsTab';
import { GoalManagerTab } from './GoalManagerTab';
import { OrchestrationPanel } from '../OrchestrationPanel';

type SubTab = 'chat' | 'goal' | 'orchestration' | 'review' | 'history' | 'recordings';

export const BossPage: React.FC = () => {
  const [active, setActive] = useState<SubTab>('chat');
  const activeEmployeeId = useAppSelector((s: any) => s.employee?.activeEmployeeId ?? 'boss');
  // Reviewer id is the user's stable handle; we fall back to "boss" when no
  // auth context is available (local-only session).
  const reviewerId = useAppSelector(
    (s: any) => s.settings?.userHandle ?? s.settings?.userId ?? 'boss',
  );

  return (
    <div className="h-full flex flex-col">
      <div className="flex border-b border-claude-border bg-claude-surface px-4">
        <SubTabButton id="chat" active={active} onClick={setActive} label="对话" />
        <SubTabButton id="goal" active={active} onClick={setActive} label="目标" />
        <SubTabButton id="orchestration" active={active} onClick={setActive} label="编排" />
        <SubTabButton id="review" active={active} onClick={setActive} label="A4 审核" />
        <SubTabButton id="history" active={active} onClick={setActive} label="历史" />
        <SubTabButton id="recordings" active={active} onClick={setActive} label="录播" />
        <div className="ml-auto text-xs text-claude-textSecondary self-center">
          当前员工：<span className="font-mono">{String(activeEmployeeId).slice(0, 8)}</span>
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        {active === 'chat' && <CeoChat />}
        {active === 'goal' && <GoalManagerTab />}
        {active === 'orchestration' && <OrchestrationPanel />}
        {active === 'review' && <AttemptReview reviewerId={reviewerId} />}
        {active === 'history' && <PromotionList />}
        {active === 'recordings' && <RecordingsTab />}
      </div>
    </div>
  );
};

interface SubTabButtonProps {
  id: SubTab;
  active: SubTab;
  onClick: (id: SubTab) => void;
  label: string;
}

const SubTabButton: React.FC<SubTabButtonProps> = ({ id, active, onClick, label }) => {
  const isActive = id === active;
  return (
    <button
      onClick={() => onClick(id)}
      className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 ${
        isActive
          ? 'text-claude-accent border-claude-accent'
          : 'text-claude-textSecondary border-transparent hover:text-claude-text'
      }`}
    >
      {label}
    </button>
  );
};
