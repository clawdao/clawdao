export type FallbackMode = 'backup' | 'delegate' | 'direct';

export interface FallbackPlan {
  mode: FallbackMode;
  originalDirectorId: string;
  backupDirectorId?: string;
  delegateEmployeeId?: string;
  reason: string;
}

/**
 * DirectorFallback handles scenarios where the primary Director (CEO)
 * is unavailable or over capacity. It provides three fallback modes:
 *
 * - backup: Route to a backup Director (e.g., another org's CEO)
 * - delegate: Delegate decision-making to a senior manager
 * - direct: User takes direct control of the employee
 */
export class DirectorFallback {
  /**
   * Resolve a fallback plan when the primary director is unavailable.
   */
  resolve(originalDirectorId: string): FallbackPlan {
    // Mode 1: Try backup (simulated - would check for other directors)
    const reason = 'Primary director is currently busy or unavailable.';

    // By default, suggest delegate mode as the safest fallback
    return {
      mode: 'delegate',
      originalDirectorId,
      reason,
    };
  }

  /**
   * Check if a director is available.
   */
  static isAvailable(directorStatus: string): boolean {
    return directorStatus === 'ready' || directorStatus === 'idle';
  }

  /**
   * Get all available fallback modes for a given situation.
   */
  static getAvailableModes(
    hasBackupDirector: boolean,
    hasSeniorManager: boolean
  ): FallbackMode[] {
    const modes: FallbackMode[] = ['direct'];
    if (hasBackupDirector) modes.push('backup');
    if (hasSeniorManager) modes.push('delegate');
    return modes;
  }
}
