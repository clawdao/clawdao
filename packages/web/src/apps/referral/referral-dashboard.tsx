import React, { useState } from 'react';

interface ReferralStats {
  totalReferrals: number;
  activeReferrals: number;
  totalEarnings: number;
  conversionRate: number;
}

const MOCK_STATS: ReferralStats = {
  totalReferrals: 24,
  activeReferrals: 12,
  totalEarnings: 1580,
  conversionRate: 0.35,
};

const REWARD_TIERS = [
  { name: 'Bronze', minReferrals: 0, bonus: 0, color: 'text-orange-500' },
  { name: 'Silver', minReferrals: 5, bonus: 50, color: 'text-gray-400' },
  { name: 'Gold', minReferrals: 20, bonus: 200, color: 'text-yellow-500' },
  { name: 'Partner', minReferrals: 50, bonus: 1000, color: 'text-purple-500' },
];

export const ReferralDashboard: React.FC = () => {
  const [referralCode] = useState('DAO-ABC123');
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(referralCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
      const ta = document.createElement('textarea');
      ta.value = referralCode;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const currentTier = REWARD_TIERS
    .slice()
    .reverse()
    .find((t) => MOCK_STATS.totalReferrals >= t.minReferrals);

  const nextTier = REWARD_TIERS.find(
    (t) => MOCK_STATS.totalReferrals < t.minReferrals
  );

  return (
    <div className="h-full flex flex-col bg-claude-bg overflow-y-auto">
      <div className="p-4 space-y-4">
        {/* Referral Code */}
        <div className="bg-claude-surface border border-claude-border rounded-lg p-4">
          <h2 className="text-sm font-semibold text-claude-text mb-3">推广码</h2>
          <div className="flex items-center gap-2">
            <div className="flex-1 bg-claude-surfaceInset border border-claude-border rounded px-3 py-2 text-sm font-mono text-claude-accent">
              {referralCode}
            </div>
            <button
              onClick={handleCopy}
              className="bg-claude-accent text-white rounded px-3 py-2 text-xs hover:opacity-90 transition-opacity"
            >
              {copied ? '已复制' : '复制'}
            </button>
          </div>
          <p className="text-xs text-claude-textSecondary mt-2">
            分享推广码给朋友，他们注册后你即可获得佣金
          </p>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-text">
              {MOCK_STATS.totalReferrals}
            </div>
            <div className="text-xs text-claude-textSecondary mt-1">
              总推广人数
            </div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-text">
              {MOCK_STATS.activeReferrals}
            </div>
            <div className="text-xs text-claude-textSecondary mt-1">
              活跃用户
            </div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-accent">
              ¥{MOCK_STATS.totalEarnings}
            </div>
            <div className="text-xs text-claude-textSecondary mt-1">
              总收益
            </div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-text">
              {(MOCK_STATS.conversionRate * 100).toFixed(0)}%
            </div>
            <div className="text-xs text-claude-textSecondary mt-1">
              转化率
            </div>
          </div>
        </div>

        {/* Current Tier */}
        <div className="bg-claude-surface border border-claude-border rounded-lg p-4">
          <h3 className="text-sm font-semibold text-claude-text mb-2">
            当前等级
          </h3>
          <div className="flex items-center gap-2 mb-3">
            <span className={`text-lg font-bold ${currentTier?.color || 'text-claude-text'}`}>
              {currentTier?.name || 'Unranked'}
            </span>
            {currentTier && currentTier.bonus > 0 && (
              <span className="text-xs bg-green-500/10 text-green-500 px-2 py-0.5 rounded">
                +¥{currentTier.bonus} 奖励
              </span>
            )}
          </div>
          {nextTier && (
            <div>
              <div className="text-xs text-claude-textSecondary mb-1">
                下一个等级: {nextTier.name} (还需 {nextTier.minReferrals - MOCK_STATS.totalReferrals} 人)
              </div>
              <div className="w-full bg-claude-border rounded-full h-1.5">
                <div
                  className="bg-claude-accent h-1.5 rounded-full"
                  style={{
                    width: `${Math.min(
                      100,
                      (MOCK_STATS.totalReferrals / nextTier.minReferrals) * 100
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Reward Tiers */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-claude-text">奖励等级</h3>
          {REWARD_TIERS.map((tier) => (
            <div
              key={tier.name}
              className={`bg-claude-surface border rounded-lg p-3 flex items-center justify-between ${
                currentTier?.name === tier.name
                  ? 'border-claude-accent'
                  : 'border-claude-border'
              }`}
            >
              <div>
                <span className={`text-sm font-medium ${tier.color}`}>
                  {tier.name}
                </span>
                <span className="text-xs text-claude-textSecondary ml-2">
                  ≥ {tier.minReferrals} 人推广
                </span>
              </div>
              <span className="text-sm font-semibold text-claude-text">
                {tier.bonus > 0 ? `+¥${tier.bonus}` : '-'}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
