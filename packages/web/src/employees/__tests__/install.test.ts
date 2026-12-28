/**
 * Plan 051 §1.1 — Employee YAML install round-trip tests (W1.1).
 *
 * Verifies:
 *   1. parseEmployeeTemplate rejects non-employee YAML.
 *   2. templateToEmployeeInput honors overrides.
 *   3. Round-trip publish → install preserves Employee fields.
 */

import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import type { Employee } from '@clawdao/shared-types';
import { exportEmployeeToYaml } from '../publish';
import {
  parseEmployeeTemplate,
  templateToEmployeeInput,
} from '../install';

const sampleEmployee: Employee = {
  id: 'emp-002',
  name: 'Code Reviewer',
  title: 'Engineer',
  role: 'engineer',
  orgId: 'org-2',
  status: 'inactive',
  avatarType: 'none',
  capabilities: ['review', 'lint'],
  knowledgeBaseIds: [],
  channels: [],
  bio: 'Reviews pull requests',
  systemPrompt: 'You review code carefully.',
};

describe('parseEmployeeTemplate', () => {
  it('parses a valid employee template', () => {
    const text = exportEmployeeToYaml(sampleEmployee);
    const manifest = parseEmployeeTemplate(text);
    expect(manifest.employee_template_kind).toBe('employee_v2');
    expect(manifest.kind).toBe('Agent');
  });

  it('rejects empty YAML', () => {
    expect(() => parseEmployeeTemplate('')).toThrow(/empty or invalid/);
  });

  it('rejects non-employee YAML (missing tag)', () => {
    const fake = yaml.dump({ apiVersion: 'x', kind: 'Agent', metadata: { name: 'x' }, spec: {} });
    expect(() => parseEmployeeTemplate(fake)).toThrow(/not an employee template/);
  });

  it('rejects wrong kind', () => {
    const fake = yaml.dump({
      apiVersion: 'x',
      kind: 'Project',
      employee_template_kind: 'employee_v2',
      metadata: { name: 'x' },
      spec: {},
    });
    expect(() => parseEmployeeTemplate(fake)).toThrow(/unexpected kind/);
  });
});

describe('templateToEmployeeInput', () => {
  it('reads Employee fields from _employee payload', () => {
    const manifest = parseEmployeeTemplate(exportEmployeeToYaml(sampleEmployee));
    const input = templateToEmployeeInput(manifest);
    expect(input.id).toBeUndefined();
    expect(input.name).toBe('Code Reviewer');
    expect(input.role).toBe('engineer');
    expect(input.orgId).toBe('org-2');
    expect(input.systemPrompt).toContain('review code carefully');
    expect(input.capabilities).toEqual(['review', 'lint']);
  });

  it('honors overrides for name and orgId', () => {
    const manifest = parseEmployeeTemplate(exportEmployeeToYaml(sampleEmployee));
    const input = templateToEmployeeInput(manifest, {
      name: 'Renamed',
      orgId: 'new-org',
      capabilities: ['review', 'lint', 'test'],
    });
    expect(input.name).toBe('Renamed');
    expect(input.orgId).toBe('new-org');
    expect(input.capabilities).toEqual(['review', 'lint', 'test']);
  });

  it('throws when _employee payload is missing', () => {
    const fake = {
      apiVersion: 'x',
      kind: 'Agent',
      employee_template_kind: 'employee_v2',
      metadata: { name: 'x', displayName: 'x', description: '', version: '1', author: '', tags: [] },
      spec: { type: 'employee', detect: {}, runtime: { startCommand: 'echo x' } },
    } as const;
    expect(() => templateToEmployeeInput(fake)).toThrow(/missing _employee payload/);
  });
});

describe('round-trip publish → install', () => {
  it('preserves all scalar fields', () => {
    const text = exportEmployeeToYaml(sampleEmployee);
    const manifest = parseEmployeeTemplate(text);
    const input = templateToEmployeeInput(manifest);
    expect(input.name).toBe(sampleEmployee.name);
    expect(input.title).toBe(sampleEmployee.title);
    expect(input.role).toBe(sampleEmployee.role);
    expect(input.orgId).toBe(sampleEmployee.orgId);
    expect(input.systemPrompt).toBe(sampleEmployee.systemPrompt);
    expect(input.bio).toBe(sampleEmployee.bio);
    expect(input.capabilities).toEqual(sampleEmployee.capabilities);
  });
});
