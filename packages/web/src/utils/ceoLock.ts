/**
 * CEO Chat Lock - Unified guard against concurrent CEO chat processing
 *
 * Solves the dual-guard problem:
 * - App.tsx: processingRef (overlay voice input)
 * - agentRouter.ts: processingCeoChat (IM messages)
 *
 * Both guards were independent, causing potential race conditions.
 * This singleton ensures only one CEO chat processing happens at a time.
 */

import { generateId } from '@clawdao/shared-utils';

export interface CeoLockInfo {
  lockId: string;
  source: 'overlay' | 'im' | 'unknown';
  acquiredAt: number;
}

class CeoLockManager {
  private locked = false;
  private lockInfo: CeoLockInfo | null = null;
  private waitQueue: Array<() => void> = [];

  /**
   * Try to acquire the CEO lock.
   * Returns the lock ID if successful, null if already locked.
   */
  tryAcquire(source: 'overlay' | 'im' | 'unknown' = 'unknown'): string | null {
    if (this.locked) {
      console.log(`[CeoLock] Denied: ${source} tried to acquire, already held by ${this.lockInfo?.source}`);
      return null;
    }

    const lockId = generateId();
    this.locked = true;
    this.lockInfo = {
      lockId,
      source,
      acquiredAt: Date.now(),
    };

    console.log(`[CeoLock] Acquired by ${source}, lockId: ${lockId}`);
    return lockId;
  }

  /**
   * Release the CEO lock.
   * Only releases if the lockId matches (prevents accidental release).
   */
  release(lockId: string): boolean {
    if (!this.lockInfo || this.lockInfo.lockId !== lockId) {
      console.warn(`[CeoLock] Release denied: lockId mismatch or no lock held`);
      return false;
    }

    const source = this.lockInfo.source;
    this.locked = false;
    this.lockInfo = null;

    console.log(`[CeoLock] Released by ${source}, lockId: ${lockId}`);

    // Process next waiter
    const next = this.waitQueue.shift();
    if (next) {
      setTimeout(next, 0);
    }

    return true;
  }

  /**
   * Check if lock is currently held
   */
  isLocked(): boolean {
    return this.locked;
  }

  /**
   * Get current lock info
   */
  getLockInfo(): CeoLockInfo | null {
    return this.lockInfo;
  }

  /**
   * Force release (use with caution)
   */
  forceRelease(): void {
    if (this.locked) {
      console.warn(`[CeoLock] Force release by ${this.lockInfo?.source}`);
      this.locked = false;
      this.lockInfo = null;
    }
  }
}

// Singleton instance
export const ceoLock = new CeoLockManager();

// Convenience hooks for React components
export function useCeoLock() {
  return {
    tryAcquire: (source: 'overlay' | 'im' | 'unknown' = 'unknown') => ceoLock.tryAcquire(source),
    release: (lockId: string) => ceoLock.release(lockId),
    isLocked: () => ceoLock.isLocked(),
    getLockInfo: () => ceoLock.getLockInfo(),
  };
}