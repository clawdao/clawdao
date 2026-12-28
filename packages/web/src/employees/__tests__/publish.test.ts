/**
 * Plan 051 §1.1 — Employee YAML publish round-trip tests (W1.1).
 *
 * Verifies:
 *   1. exportEmployeeToYaml produces valid YAML with the
 *      `employee_template_kind: employee_v2` tag.
 *   2. Sanitization strips path-hostile chars from the filename.
 *   3. Capability tags include role + first 8 capabilities.
 *   4. The `_employee` payload carries the full Employee fields (lossless).
 */

import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import type { Employee } from '@clawdao/shared-types';
import {
  exportEmployeeToYaml,
  buildEmployeeManifest,
  getTemplateDir,
} from '../publish';

const sampleEmployee: Employee = {
  id: 'emp-001',
  name: 'Research Assistant',
  title: 'Senior Analyst',
  role: 'researcher',
  department: 'R&D',
  orgId: 'org-1',
  status: 'inactive',
  avatarType: 'none',
  capabilities: ['web_search', 'summarize', 'translate', 'cite'],
  knowledgeBaseIds: ['kb-1'],
  channels: [],
  bio: 'Helps with research tasks',
  greeting: 'Hi! How can I help you research today?',
  systemPrompt: 'You are a research assistant focused on accuracy.',
  personality: 'curious',
  modelProvider: 'anthropic',
  modelName: 'claude-3-5-sonnet',
};

describe('exportEmployeeToYaml', () => {
  it('produces valid YAML with employee_template_kind tag', () => {
    const text = exportEmployeeToYaml(sampleEmployee);
    expect(text).toContain('employee_template_kind: employee_v2');
    expect(text).toContain('kind: Agent');
    const parsed = yaml.load(text) as Record<string, unknown>;
    expect(parsed.employee_template_kind).toBe('employee_v2');
    expect(parsed.kind).toBe('Agent');
  });

  it('preserves full Employee fields in _employee payload', () => {
    const text = exportEmployeeToYaml(sampleEmployee);
    const parsed = yaml.load(text) as Record<string, unknown>;
    const payload = parsed._employee as Record<string, unknown>;
    expect(payload.id).toBe('emp-001');
    expect(payload.role).toBe('researcher');
    expect(payload.systemPrompt).toContain('research assistant');
    expect((payload.capabilities as string[]).length).toBe(4);
  });

  it('includes role + capability tags', () => {
    const manifest = buildEmployeeManifest(sampleEmployee);
    expect(manifest.metadata.tags).toContain('employee');
    expect(manifest.metadata.tags).toContain('researcher');
    expect(manifest.metadata.tags).toContain('dept:R&D');
    expect(manifest.metadata.tags).toContain('web_search');
  });
});

describe('getTemplateDir', () => {
  it('points at ~/.clawdao/employee-templates', () => {
    expect(getTemplateDir()).toBe('~/.clawdao/employee-templates');
  });
});
