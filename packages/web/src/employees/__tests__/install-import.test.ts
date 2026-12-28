/**
 * Plan 052 §1.4 — Install path tests (W2.4).
 *
 * Covers:
 *  - Happy path: parseEmployeeTemplate + templateToEmployeeInput on a
 *    well-formed template
 *  - Schema failure: missing tag, missing kind, missing _employee payload
 *  - Override semantics: name / orgId / capabilities
 */

import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { parseEmployeeTemplate, templateToEmployeeInput } from '../install';

const goodYaml = `
apiVersion: agent.ddn.net/v1
kind: Agent
employee_template_kind: employee_v2
metadata:
  name: emp-good
  displayName: Good Bot
  description: A well-formed template
  version: "1.0.0"
  author: test
  tags: [engineer]
spec:
  type: employee
  detect: {}
  runtime:
    startCommand: echo x
_employee:
  id: emp-good
  name: Good Bot
  role: engineer
  orgId: org-test
  status: inactive
  avatarType: none
  capabilities: [review, lint]
  knowledgeBaseIds: []
  channels: []
  bio: does good work
  systemPrompt: be helpful
`;

describe('parseEmployeeTemplate — happy path', () => {
  it('accepts a well-formed employee template', () => {
    const manifest = parseEmployeeTemplate(goodYaml);
    expect(manifest.employee_template_kind).toBe('employee_v2');
    expect(manifest.kind).toBe('Agent');
    const input = templateToEmployeeInput(manifest);
    expect(input.name).toBe('Good Bot');
    expect(input.role).toBe('engineer');
    expect(input.orgId).toBe('org-test');
    expect(input.capabilities).toEqual(['review', 'lint']);
  });
});

describe('parseEmployeeTemplate — schema failures', () => {
  it('rejects empty document', () => {
    expect(() => parseEmployeeTemplate('')).toThrow();
  });

  it('rejects yaml that lacks employee_template_kind', () => {
    const bad = yaml.dump({ apiVersion: 'x', kind: 'Agent', metadata: { name: 'x' }, spec: {} });
    expect(() => parseEmployeeTemplate(bad)).toThrow(/not an employee template/);
  });

  it('rejects wrong kind', () => {
    const bad = yaml.dump({
      apiVersion: 'x',
      kind: 'Project',
      employee_template_kind: 'employee_v2',
      metadata: { name: 'x' },
      spec: {},
    });
    expect(() => parseEmployeeTemplate(bad)).toThrow(/unexpected kind/);
  });

  it('rejects template missing _employee payload', () => {
    const bad = yaml.dump({
      apiVersion: 'x',
      kind: 'Agent',
      employee_template_kind: 'employee_v2',
      metadata: {
        name: 'x',
        displayName: 'x',
        description: '',
        version: '1',
        author: '',
        tags: [],
      },
      spec: { type: 'employee', detect: {}, runtime: { startCommand: 'echo' } },
    });
    const manifest = parseEmployeeTemplate(bad);
    expect(() => templateToEmployeeInput(manifest)).toThrow(/missing _employee payload/);
  });
});

describe('templateToEmployeeInput — overrides', () => {
  it('honors overrides for name / orgId / capabilities', () => {
    const manifest = parseEmployeeTemplate(goodYaml);
    const input = templateToEmployeeInput(manifest, {
      name: 'Renamed Bot',
      orgId: 'new-org',
      capabilities: ['review', 'lint', 'refactor'],
    });
    expect(input.name).toBe('Renamed Bot');
    expect(input.orgId).toBe('new-org');
    expect(input.capabilities).toEqual(['review', 'lint', 'refactor']);
  });

  it('fallbacks work when _employee omits optional fields', () => {
    const sparse = `
apiVersion: x
kind: Agent
employee_template_kind: employee_v2
metadata:
  name: sparse
  displayName: Sparse
  description: minimal
  version: "1"
  author: ""
  tags: []
spec: { type: employee, detect: {}, runtime: { startCommand: echo } }
_employee:
  id: sparse
  name: Sparse
  role: member
  orgId: org-sparse
  status: inactive
  avatarType: none
  capabilities: []
  knowledgeBaseIds: []
  channels: []
`;
    const manifest = parseEmployeeTemplate(sparse);
    const input = templateToEmployeeInput(manifest);
    expect(input.bio).toBeUndefined();
    expect(input.systemPrompt).toBeUndefined();
    expect(input.capabilities).toEqual([]);
  });
});
