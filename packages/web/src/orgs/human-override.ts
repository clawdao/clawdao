export type HumanOverrideMode = 'observer' | 'talk' | 'takeover' | 'director';

export interface HumanOverrideState {
  mode: HumanOverrideMode;
  targetEmployeeId: string | null;
  observers: string[];
}

/**
 * HumanOverride manages the different modes of human intervention
 * in the AI agent system. It allows users to:
 *
 * - observer: Watch what an employee is doing without interfering
 * - talk: Chat directly with an employee
 * - takeover: Take full control of an employee (manual mode)
 * - director: Act as the Director, giving commands to employees
 */
export class HumanOverride {
  private state: HumanOverrideState = {
    mode: 'observer',
    targetEmployeeId: null,
    observers: [],
  };

  /**
   * Take over control of a specific employee in the given mode.
   */
  takeover(employeeId: string, mode: HumanOverrideMode): void {
    this.state.targetEmployeeId = employeeId;
    this.state.mode = mode;
    console.log(
      `[HumanOverride] ${mode} mode activated for employee ${employeeId}`
    );
  }

  /**
   * Release control and return to normal AI operation.
   */
  release(): void {
    console.log(
      `[HumanOverride] Released ${this.state.mode} mode from employee ${this.state.targetEmployeeId}`
    );
    this.state.mode = 'observer';
    this.state.targetEmployeeId = null;
  }

  /**
   * Interrupt the current speech/action of the target employee.
   */
  interrupt(): void {
    if (this.state.targetEmployeeId) {
      console.log(
        `[HumanOverride] Interrupted employee ${this.state.targetEmployeeId}`
      );
    }
  }

  /**
   * Add an observer to watch an employee.
   */
  addObserver(employeeId: string): void {
    if (!this.state.observers.includes(employeeId)) {
      this.state.observers.push(employeeId);
    }
  }

  /**
   * Remove an observer.
   */
  removeObserver(employeeId: string): void {
    this.state.observers = this.state.observers.filter(
      (id) => id !== employeeId
    );
  }

  /**
   * Get the current override state.
   */
  getState(): HumanOverrideState {
    return { ...this.state };
  }

  /**
   * Check if a specific mode is active.
   */
  isMode(mode: HumanOverrideMode): boolean {
    return this.state.mode === mode;
  }

  /**
   * Check if there is an active override.
   */
  isActive(): boolean {
    return this.state.mode !== 'observer' && this.state.targetEmployeeId !== null;
  }
}
