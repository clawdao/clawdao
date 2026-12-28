/**
 * services/memory/autoSync.ts — Phase 3 M3.1 + M3.2 + M3.3
 *
 * Proactive memory population from organization data. Callers fire these
 * functions when domain events happen (employee created, org changed,
 * session opened); each function writes one or more memories so the
 * memory system reflects org reality without anyone having to "talk to"
 * the AI first.
 *
 * Designed in 2026-06-13-001 (Flow 1: Auto-Sync) + 2026-06-13-002 (Scope
 * Decision Matrix).
 *
 * ## Scope decisions
 *
 *   Employee created    → ORG fact (global) + PERSONA memory (agent-scope)
 *   Employee updated    → updateMemory by subject+predicate (manager dedup)
 *   Org structure       → ORG facts (global) — one per department
 *   Session start       → delegated to sessionHooks.onSessionStart
 *
 * All operations are idempotent (manager.add dedups by subject+predicate).
 * Safe to call from React effects / Redux middleware on every mount.
 */

import { memoryManager } from './manager';
import type { Employee } from '@clawdao/shared-types';

// ── M3.1: Employee ──────────────────────────────────────────────────────────

/**
 * Sync an employee's identity + role into the memory store.
 *
 *   - One ORG memory (global): "Alice is 前台" — visible to everyone
 *   - One PERSONA memory (agent-scope): personality / style notes for
 *     just this employee's sessions
 *
 * Call after creating OR updating an employee. The manager's
 * subject+predicate dedup ensures repeat calls converge on the latest
 * content instead of accumulating duplicates.
 */
export async function syncEmployee(employee: Employee): Promise<void> {
  if (!employee?.id || !employee?.name) return;
  await memoryManager.init();

  const role = employee.roleTitle ?? employee.title ?? '员工';
  const dept = employee.department ?? null;

  // ── ORG fact (global) — who this person is, for the whole org ──────
  try {
    const orgContent = dept
      ? `${employee.name} 是${dept}的${role}`
      : `${employee.name} 是${role}`;
    await memoryManager.add({
      type: 'org',
      content: orgContent,
      scope: 'global',
      subject: employee.name,
      predicate: 'role',
      tags: ['auto-sync', 'employee'],
      source: 'auto_sync',
      priority: 'permanent',
      confidence: 1.0,
      importanceScore: 0.7,
    });
  } catch (err) {
    console.warn('[autoSync.syncEmployee] ORG memory failed:', err);
  }

  // ── PERSONA memory (agent-scope) — only the employee's sessions see this ──
  const personaParts: string[] = [];
  if (employee.personality?.trim()) personaParts.push(`性格: ${employee.personality.trim()}`);
  if (employee.bio?.trim()) personaParts.push(`背景: ${employee.bio.trim()}`);
  if (employee.roleGoal?.trim()) personaParts.push(`目标: ${employee.roleGoal.trim()}`);
  if (personaParts.length > 0) {
    try {
      await memoryManager.add({
        type: 'persona',
        content: personaParts.join(' | '),
        scope: 'agent',
        scopeOwner: employee.id,
        subject: employee.name,
        predicate: 'persona',
        tags: ['auto-sync', 'persona'],
        source: 'auto_sync',
        priority: 'permanent',
        confidence: 1.0,
        importanceScore: 0.6,
      });
    } catch (err) {
      console.warn('[autoSync.syncEmployee] PERSONA memory failed:', err);
    }
  }

  // ── Capabilities → SKILL memories (agent-scope, one per capability) ──
  const caps: string[] = Array.isArray(employee.capabilities) ? employee.capabilities : [];
  for (const cap of caps) {
    if (typeof cap !== 'string' || cap.trim().length === 0) continue;
    try {
      await memoryManager.add({
        type: 'skill',
        content: `${employee.name} 具备能力: ${cap}`,
        scope: 'agent',
        scopeOwner: employee.id,
        subject: employee.name,
        predicate: `capability:${cap}`,
        tags: ['auto-sync', 'capability', cap],
        source: 'auto_sync',
        priority: 'long_term',
        confidence: 0.9,
        importanceScore: 0.5,
      });
    } catch (err) {
      console.warn('[autoSync.syncEmployee] SKILL memory failed:', err);
    }
  }
}

/** Convenience: sync many employees in a single pass (e.g. on app boot). */
export async function syncEmployees(employees: Employee[]): Promise<void> {
  for (const e of employees) {
    await syncEmployee(e);
  }
}

/**
 * Mark an employee as removed. We don't actually delete the org memory —
 * historical references stay valid — but we record that they left.
 */
export async function syncEmployeeRemoved(employeeId: string, employeeName: string): Promise<void> {
  if (!employeeId || !employeeName) return;
  await memoryManager.init();
  try {
    await memoryManager.add({
      type: 'org',
      content: `${employeeName} 已离开组织`,
      scope: 'global',
      subject: employeeName,
      predicate: 'org-status',
      tags: ['auto-sync', 'employee', 'departure'],
      source: 'auto_sync',
      priority: 'long_term',
      confidence: 1.0,
      importanceScore: 0.4,
    });
  } catch (err) {
    console.warn('[autoSync.syncEmployeeRemoved] failed:', err);
  }
}

// ── M3.2: Org structure ─────────────────────────────────────────────────────

export interface OrgSyncInput {
  /** Total employee count. */
  employeeCount: number;
  /** Unique department names. */
  departments: string[];
  /** Org name (if any). */
  orgName?: string;
}

/**
 * Sync the high-level org shape — useful for CEO grounding ("how many
 * departments do we have", "what's the org name", etc.).
 *
 * One memory per fact so the LLM can pull just the fact it needs without
 * loading a JSON blob.
 */
export async function syncOrg(input: OrgSyncInput): Promise<void> {
  await memoryManager.init();

  if (input.orgName) {
    try {
      await memoryManager.add({
        type: 'org',
        content: `组织名称: ${input.orgName}`,
        scope: 'global',
        subject: 'organization',
        predicate: 'name',
        tags: ['auto-sync', 'org'],
        source: 'auto_sync',
        priority: 'permanent',
        confidence: 1.0,
        importanceScore: 0.65,
      });
    } catch (err) {
      console.warn('[autoSync.syncOrg] name failed:', err);
    }
  }

  try {
    await memoryManager.add({
      type: 'org',
      content: `组织当前共有 ${input.employeeCount} 名员工`,
      scope: 'global',
      subject: 'organization',
      predicate: 'employee-count',
      tags: ['auto-sync', 'org'],
      source: 'auto_sync',
      priority: 'short_term', // changes often — let TTL evict stale numbers
      confidence: 1.0,
      importanceScore: 0.5,
    });
  } catch (err) {
    console.warn('[autoSync.syncOrg] count failed:', err);
  }

  if (input.departments.length > 0) {
    try {
      await memoryManager.add({
        type: 'org',
        content: `部门: ${input.departments.join(', ')}`,
        scope: 'global',
        subject: 'organization',
        predicate: 'departments',
        tags: ['auto-sync', 'org', 'departments'],
        source: 'auto_sync',
        priority: 'long_term',
        confidence: 1.0,
        importanceScore: 0.55,
      });
    } catch (err) {
      console.warn('[autoSync.syncOrg] departments failed:', err);
    }
  }
}

/**
 * Derive the OrgSyncInput from an employee list — convenient when the
 * caller already has the array loaded (e.g. EmployeeTab).
 */
export function summarizeOrg(employees: Employee[], orgName?: string): OrgSyncInput {
  const departments = Array.from(
    new Set(
      employees
        .map((e) => e.department?.trim())
        .filter((d): d is string => !!d && d.length > 0),
    ),
  );
  return {
    employeeCount: employees.length,
    departments,
    orgName,
  };
}

// ── M3.3: Session start/end — handled by sessionHooks ──────────────────────
//
// Session lifecycle is implemented in sessionHooks.ts (Phase 1 M1.6). Import
// `onSessionStart`, `onTopicChange`, and `onSessionEnd` from there directly.
// Review fix #34: re-exports removed — two import paths for the same symbols
// caused confusion. Callers should `import { onSessionStart } from './sessionHooks'`.
