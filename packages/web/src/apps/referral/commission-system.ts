export interface CommissionTierConfig {
  direct: number;
  team: number;
}

interface CommissionTransaction {
  id: string;
  amount: number;
  type: 'earned' | 'withdrawn';
  source?: string;
  timestamp: string;
  status: 'pending' | 'completed' | 'failed';
}

/**
 * Commission system with multi-tier commission structure.
 * - tier1: 50% direct, 0% team
 * - tier2: 55% direct, 5% team
 * - partner: 60% direct, 10% team
 */
export class CommissionSystem {
  static readonly TIERS: Record<string, CommissionTierConfig> = {
    tier1: { direct: 0.5, team: 0 },
    tier2: { direct: 0.55, team: 0.05 },
    partner: { direct: 0.6, team: 0.1 },
  };

  private balance: number = 0;
  private transactions: CommissionTransaction[] = [];

  /**
   * Get the current balance.
   */
  getBalance(): number {
    return this.balance;
  }

  /**
   * Record a commission earning.
   */
  recordCommission(amount: number, source: string): CommissionTransaction {
    const tx: CommissionTransaction = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      amount,
      type: 'earned',
      source,
      timestamp: new Date().toISOString(),
      status: 'completed',
    };

    this.balance += amount;
    this.transactions.push(tx);
    return tx;
  }

  /**
   * Withdraw funds.
   */
  withdraw(amount: number): CommissionTransaction {
    if (amount > this.balance) {
      throw new Error('Insufficient balance');
    }

    const tx: CommissionTransaction = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      amount: -amount,
      type: 'withdrawn',
      timestamp: new Date().toISOString(),
      status: 'pending',
    };

    this.balance -= amount;
    this.transactions.push(tx);
    return tx;
  }

  /**
   * Get transaction history.
   */
  getTransactions(): CommissionTransaction[] {
    return [...this.transactions];
  }

  /**
   * Calculate commission for a sale.
   */
  static calculateCommission(
    amount: number,
    tier: string,
    isTeamSale: boolean = false
  ): number {
    const config = CommissionSystem.TIERS[tier] || CommissionSystem.TIERS.tier1;
    const rate = isTeamSale ? config.team : config.direct;
    return amount * rate;
  }

  /**
   * Get the commission tier for a given total sales amount.
   */
  static getTierForVolume(totalSales: number): string {
    if (totalSales >= 100000) return 'partner';
    if (totalSales >= 50000) return 'tier2';
    return 'tier1';
  }
}
