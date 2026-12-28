/**
 * Plan 052 §1.4 — Export round-trip (W2.4).
 *
 * Tests the *data layer* of: Employee → YAML → installEmployeeTemplate's
 * input → Employee. The Tauri IPC layer is mocked; we test that the
 * YAML serialization stays lossless through a round-trip parse.
 */

import { describe, it, expect } from 'vitest';
import type { Employee } from '@clawdao/shared-types';
import { exportEmployeeToYaml } from '../publish';
import { parseEmployeeTemplate, templateToEmployeeInput } from '../install';

const fullEmployee: Employee = {
  id: 'emp-full',
  name: 'Full Stack Bot',
  title: 'Senior Engineer',
  role: 'engineer',
  department: 'R&D',
  orgId: 'org-x',
  status: 'inactive',
  avatarType: 'none',
  avatarModelUrl: undefined,
  avatarModelFilePath: undefined,
  avatarParams: { vrm: { color: '#000' } },
  capabilities: ['code-review', 'refactor', 'test', 'doc'],
  knowledgeBaseIds: ['kb-1', 'kb-2'],
  channels: [],
  bio: 'Full-stack engineering partner',
  systemPrompt: 'You are a senior engineer focused on clarity.',
  personality: 'thorough',
  modelProvider: 'anthropic',
  modelName: 'claude-3-5-sonnet',
  agentId: 'openclaw',
  tags: ['engineer', 'r&d'],
  temperature: 0.7,
  maxTokens: 4096,
  chatParams: { top_p: 0.9 },
  extensions: { foo: 'bar' },
};

describe('Export → Install round-trip', () => {
  it('preserves identity fields', () => {
    const text = exportEmployeeToYaml(fullEmployee);
    const manifest = parseEmployeeTemplate(text);
    const input = templateToEmployeeInput(manifest);
    expect(input.name).toBe(fullEmployee.name);
    expect(input.title).toBe(fullEmployee.title);
    expect(input.role).toBe(fullEmployee.role);
    expect(input.orgId).toBe(fullEmployee.orgId);
    expect(input.department).toBe(fullEmployee.department);
    expect(input.bio).toBe(fullEmployee.bio);
    expect(input.systemPrompt).toBe(fullEmployee.systemPrompt);
  });

  it('preserves capability list', () => {
    const text = exportEmployeeToYaml(fullEmployee);
    const input = templateToEmployeeInput(parseEmployeeTemplate(text));
    expect(input.capabilities).toEqual(fullEmployee.capabilities);
  });

  it('preserves model + agent binding', () => {
    const text = exportEmployeeToYaml(fullEmployee);
    const input = templateToEmployeeInput(parseEmployeeTemplate(text));
    expect(input.modelProvider).toBe(fullEmployee.modelProvider);
    expect(input.modelName).toBe(fullEmployee.modelName);
    expect(input.agentId).toBe(fullEmployee.agentId);
  });

  it('preserves chatParams + extensions (as opaque blobs)', () => {
    const text = exportEmployeeToYaml(fullEmployee);
    const input = templateToEmployeeInput(parseEmployeeTemplate(text));
    expect(input.chatParams).toEqual(fullEmployee.chatParams);
    // extensions: serialized then deserialized via YAML; YAML keys are
    // strings, value types are preserved.
    expect(input.extensions).toEqual(fullEmployee.extensions);
  });

  it('install path accepts YAML that publish produces, without manual fixups', () => {
    const text = exportEmployeeToYaml(fullEmployee);
    // Should not throw
    expect(() => parseEmployeeTemplate(text)).not.toThrow();
  });
});
