export type RewardTier = 'bronze' | 'silver' | 'gold' | 'partner';

export interface RewardTierInfo {
  name: string;
  minReferrals: number;
  bonusAmount: number;
  commissionMultiplier: number;
}

/**
 * Referral system with 4 reward tiers.
 * Manages referral code generation, stats, and tier progression.
 */
export class ReferralSystem {
  private static readonly TIERS: RewardTierInfo[] = [
    { name: 'bronze', minReferrals: 0, bonusAmount: 0, commissionMultiplier: 1.0 },
    { name: 'silver', minReferrals: 5, bonusAmount: 50, commissionMultiplier: 1.1 },
    { name: 'gold', minReferrals: 20, bonusAmount: 200, commissionMultiplier: 1.2 },
    { name: 'partner', minReferrals: 50, bonusAmount: 1000, commissionMultiplier: 1.5 },
  ];

  /**
   * Generate a unique referral code.
   */
  static generateCode(prefix: string = 'DAO'): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `${prefix}-${code}`;
  }

  /**
   * Get mock referral stats.
   */
  static async getStats(_userId: string): Promise<{
    totalReferrals: number;
    activeReferrals: number;
    totalEarnings: number;
    currentTier: RewardTier;
  }> {
    // Mock implementation
    return {
      totalReferrals: 24,
      activeReferrals: 12,
      totalEarnings: 1580,
      currentTier: 'silver',
    };
  }

  /**
   * Get reward tier information.
   */
  static getRewardTiers(): RewardTierInfo[] {
    return [...ReferralSystem.TIERS];
  }

  /**
   * Get the tier for a given number of referrals.
   */
  static getTierForReferrals(count: number): RewardTierInfo {
    return [...ReferralSystem.TIERS]
      .reverse()
      .find((t) => count >= t.minReferrals) || ReferralSystem.TIERS[0];
  }

  /**
   * Calculate commission with tier multiplier.
   */
  static calculateCommission(
    amount: number,
    tier: RewardTierInfo
  ): number {
    return amount * tier.commissionMultiplier;
  }

  /**
   * Get next tier information.
   */
  static getNextTier(currentTier: RewardTier): RewardTierInfo | null {
    const currentIdx = ReferralSystem.TIERS.findIndex(
      (t) => t.name === currentTier
    );
    if (currentIdx < ReferralSystem.TIERS.length - 1) {
      return ReferralSystem.TIERS[currentIdx + 1];
    }
    return null;
  }
}
