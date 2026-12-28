/**
 * autoDispatcher — pick the best employee for a sub-task and dispatch.
 *
 * v1.0.13 — 数字员工 CEO 主动规划。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.13。
 *
 * Algorithm:
 *  1. Filter employees by `requiredSkills` intersection (≥ 1 match)
 *  2. Rank by online + idle + historical success rate
 *  3. Pick the best, or fall back to active employee, or first available
 *  4. Return the chosen employee ID (caller dispatches)
 */
import { store } from '../../store';
import type { SubTask } from './taskDecomposer';

interface EmployeeLite {
  id: string;
  name: string;
  role?: string;
  title?: string;
  capabilities?: string[];
  status?: string;
  successRate?: number;
}

export interface DispatcherDecision {
  employeeId: string;
  reason: 'skills-match' | 'fallback-active' | 'fallback-first' | 'fallback-dummy';
  /** Score 0~1; higher = better match. */
  score: number;
  /** Total candidates considered. */
  candidateCount: number;
}

const DUMMY_EMPLOYEE = 'ceo-director';

/**
 * Pick the best employee for a sub-task.
 *
 * Priority:
 *  1. Skills match + online + high success rate
 *  2. Active employee (fallback)
 *  3. First available employee (fallback)
 *  4. DUMMY_EMPLOYEE (last resort)
 */
export function pickEmployee(subTask: SubTask): DispatcherDecision {
  const state = store.getState() as { employee: { items: EmployeeLite[]; activeEmployeeId: string | null } };
  const all = state.employee.items || [];
  const activeId = state.employee.activeEmployeeId;
  if (all.length === 0) {
    return { employeeId: DUMMY_EMPLOYEE, reason: 'fallback-dummy', score: 0, candidateCount: 0 };
  }

  // Score each candidate
  const candidates = all.map((emp) => scoreCandidate(emp, subTask, activeId));
  candidates.sort((a, b) => b.score - a.score);

  if (candidates.length > 0 && candidates[0].score > 0) {
    return {
      employeeId: candidates[0].employee.id,
      reason: 'skills-match',
      score: candidates[0].score,
      candidateCount: candidates.length,
    };
  }
  if (activeId && all.some((e) => e.id === activeId)) {
    return { employeeId: activeId, reason: 'fallback-active', score: 0.3, candidateCount: candidates.length };
  }
  return { employeeId: all[0].id, reason: 'fallback-first', score: 0.1, candidateCount: candidates.length };
}

function scoreCandidate(emp: EmployeeLite, subTask: SubTask, activeId: string | null): { employee: EmployeeLite; score: number } {
  let score = 0;
  // Skills match
  if (subTask.requiredSkills.length > 0) {
    const empSkills = new Set(emp.capabilities || []);
    const matched = subTask.requiredSkills.filter((s) => empSkills.has(s));
    if (matched.length === 0) return { employee: emp, score: 0 }; // no match → reject
    score += (matched.length / subTask.requiredSkills.length) * 0.5;
  } else {
    score += 0.1;
  }
  // Role match (suggestedEmployeeType vs role)
  if (subTask.suggestedEmployeeType && emp.role?.toLowerCase().includes(subTask.suggestedEmployeeType.toLowerCase())) {
    score += 0.2;
  }
  // Online bonus
  if (emp.status === 'online' || emp.status === 'ready') {
    score += 0.15;
  }
  // Active employee bonus
  if (emp.id === activeId) {
    score += 0.05;
  }
  // Historical success rate
  if (typeof emp.successRate === 'number') {
    score += emp.successRate * 0.1;
  }
  return { employee: emp, score };
}
