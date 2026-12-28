/**
 * services/memory/__tests__/autoSync.test.ts — Layer 2.
 *
 * Locks employee auto-sync (1 ORG + 1 PERSONA + N SKILLs per capability)
 * and org-shape sync (name + count + departments).
 *
 * Mocks only the memoryManager — autoSync calls it directly.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager } = vi.hoisted(() => ({
  mockManager: {
    init: vi.fn(async () => {}),
    add: vi.fn(async (input: { type: string; content: string; subject?: string; predicate?: string }) => ({
      id: 'mem-' + Math.random().toString(36).slice(2, 8),
      type: input.type,
      content: input.content,
      subject: input.subject,
      predicate: input.predicate,
    })),
  },
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));

import { syncEmployee, syncEmployeeRemoved, syncOrg, summarizeOrg } from '../autoSync';
import type { Employee } from '@clawdao/shared-types';

beforeEach(() => {
  for (const fn of Object.values(mockManager)) {
    if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
  }
});

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-1',
    name: 'Alice',
    title: 'Senior Engineer',
    roleTitle: 'Engineer',
    role: 'engineer',
    status: 'created',
    department: 'R&D',
    personality: 'curious',
    bio: 'loves React',
    roleGoal: 'ship features',
    capabilities: ['TypeScript', 'React'],
    ...overrides,
  } as Employee;
}

describe('syncEmployee — per-employee memory writes', () => {
  it('writes exactly 1 ORG + 1 PERSONA + N capability SKILLs', async () => {
    await syncEmployee(makeEmployee({ capabilities: ['TypeScript', 'React', 'Node.js'] }));
    const addCalls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls;
    // ORG + PERSONA + 3 SKILLs = 5
    expect(addCalls).toHaveLength(5);
    const types = addCalls.map((c) => c[0].type);
    expect(types.filter((t) => t === 'org')).toHaveLength(1);
    expect(types.filter((t) => t === 'persona')).toHaveLength(1);
    expect(types.filter((t) => t === 'skill')).toHaveLength(3);
  });

  it('ORG memory uses subject=name + predicate=role, scope=global, priority=permanent', async () => {
    await syncEmployee(makeEmployee({ name: 'Alice', roleTitle: 'Frontend Lead' }));
    // Sanity: how many adds?
    expect(mockManager.add).toHaveBeenCalled();
    // Find the ORG add
    const all = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    const orgCall = all.find((c) => c.type === 'org');
    expect(orgCall).toBeDefined();
    expect(orgCall!.subject).toBe('Alice');
    expect(orgCall!.predicate).toBe('role');
    expect(orgCall!.scope).toBe('global');
    expect(orgCall!.priority).toBe('permanent');
    expect(orgCall!.content).toContain('Alice');
    expect(orgCall!.content).toContain('Frontend Lead');
  });

  it('PERSONA memory uses scope=agent + scopeOwner=employeeId', async () => {
    await syncEmployee(makeEmployee({ id: 'alice-007', personality: 'quiet', bio: 'night owl' }));
    const all = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    const personaCall = all.find((c) => c.type === 'persona');
    expect(personaCall).toBeDefined();
    expect(personaCall!.scope).toBe('agent');
    expect(personaCall!.scopeOwner).toBe('alice-007');
  });

  it('SKILL memories use predicate=capability:<name>', async () => {
    await syncEmployee(makeEmployee({ name: 'Bob', capabilities: ['Rust', 'WASM'] }));
    const skillCalls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => c[0].type === 'skill')
      .map((c) => c[0]);
    expect(skillCalls).toHaveLength(2);
    expect(skillCalls.map((s) => s.predicate).sort()).toEqual(['capability:Rust', 'capability:WASM']);
  });

  it('skips a SKILL write when capability is empty/whitespace', async () => {
    await syncEmployee(makeEmployee({ capabilities: ['TypeScript', '   ', '', 'React'] }));
    const skillCalls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => c[0].type === 'skill');
    expect(skillCalls).toHaveLength(2); // only TypeScript + React
  });

  it('writes nothing if employee is missing name (defensive)', async () => {
    await syncEmployee({ id: 'x' } as Employee);
    expect(mockManager.add).not.toHaveBeenCalled();
  });

  it('skips PERSONA write when no personality/bio/roleGoal provided', async () => {
    await syncEmployee(makeEmployee({ personality: undefined, bio: undefined, roleGoal: undefined, capabilities: ['TS'] }));
    const types = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].type);
    expect(types).not.toContain('persona');
    expect(types.filter((t) => t === 'skill')).toHaveLength(1);
  });
});

describe('syncEmployeeRemoved', () => {
  it('writes a single ORG memory with predicate=org-status', async () => {
    await syncEmployeeRemoved('emp-x', 'Alice');
    const addCalls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls;
    expect(addCalls).toHaveLength(1);
    expect(addCalls[0][0].type).toBe('org');
    expect(addCalls[0][0].subject).toBe('Alice');
    expect(addCalls[0][0].predicate).toBe('org-status');
    expect(addCalls[0][0].content).toContain('已离开组织');
  });

  it('skips when name is empty', async () => {
    await syncEmployeeRemoved('emp-x', '');
    expect(mockManager.add).not.toHaveBeenCalled();
  });
});

describe('summarizeOrg + syncOrg', () => {
  it('summarizeOrg counts unique departments', () => {
    const summary = summarizeOrg([
      makeEmployee({ id: 'a', department: 'R&D' }),
      makeEmployee({ id: 'b', department: 'Sales' }),
      makeEmployee({ id: 'c', department: 'R&D' }),
    ]);
    expect(summary.employeeCount).toBe(3);
    expect(summary.departments.sort()).toEqual(['R&D', 'Sales']);
  });

  it('summarizeOrg ignores blank departments', () => {
    const summary = summarizeOrg([
      makeEmployee({ id: 'a', department: 'R&D' }),
      makeEmployee({ id: 'b', department: '   ' }),
      makeEmployee({ id: 'c', department: '' }),
    ]);
    expect(summary.departments).toEqual(['R&D']);
  });

  it('syncOrg writes name + count + departments (when present)', async () => {
    await syncOrg({
      orgName: 'ClawDao',
      employeeCount: 5,
      departments: ['R&D', 'Sales'],
    });
    const calls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls;
    const subjects = calls.map((c) => c[0].subject);
    expect(subjects).toEqual(expect.arrayContaining(['organization']));
    // 3 writes total: 1 name, 1 count, 1 departments
    expect(calls).toHaveLength(3);
  });

  it('syncOrg omits departments write when departments array is empty', async () => {
    await syncOrg({ orgName: 'X', employeeCount: 0, departments: [] });
    const calls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls;
    // name + count only
    expect(calls).toHaveLength(2);
  });

  it('syncOrg omits name write when orgName is empty', async () => {
    await syncOrg({ orgName: '', employeeCount: 0, departments: [] });
    const calls = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls;
    // count only
    expect(calls).toHaveLength(1);
  });
});
