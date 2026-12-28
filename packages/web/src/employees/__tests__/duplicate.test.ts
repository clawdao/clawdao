/**
 * Plan 052 §1.4 — Employee duplicate unit tests (W2.4).
 *
 * Verifies `deriveEmployeeInput` strips id / channels / knowledgeBaseIds
 * and merges overrides. The Tauri `employee_create` IPC re-assigns id,
 * timestamps, and FK relations — those are out of scope for unit tests.
 */

import { describe, it, expect } from 'vitest';
import type { Employee } from '@clawdao/shared-types';
import { deriveEmployeeInput, serializeForTemplate } from '../duplicate';

const source: Employee = {
  id: 'emp-source',
  name: 'Sales Lead',
  title: 'Senior Sales',
  role: 'sales',
  orgId: 'org-1',
  status: 'active',
  avatarType: 'none',
  capabilities: ['outreach', 'closing'],
  knowledgeBaseIds: ['kb-product'],
  channels: [
    { channelType: 'feishu', account: 'sales-1' } as unknown as Employee['channels'][number],
  ],
  bio: 'Top performer',
  systemPrompt: 'You are a sales lead.',
  personality: 'assertive',
};

describe('deriveEmployeeInput', () => {
  it('strips id and channels/knowledgeBaseIds', () => {
    const derived = deriveEmployeeInput(source);
    expect(derived.id).toBeUndefined();
    expect(derived.channels).toEqual([]);
    expect(derived.knowledgeBaseIds).toEqual([]);
  });

  it('preserves all other Employee fields', () => {
    const derived = deriveEmployeeInput(source);
    expect(derived.name).toBe(source.name);
    expect(derived.title).toBe(source.title);
    expect(derived.role).toBe(source.role);
    expect(derived.orgId).toBe(source.orgId);
    expect(derived.status).toBe(source.status);
    expect(derived.avatarType).toBe(source.avatarType);
    expect(derived.capabilities).toEqual(source.capabilities);
    expect(derived.bio).toBe(source.bio);
    expect(derived.systemPrompt).toBe(source.systemPrompt);
  });

  it('honors overrides for name and bio', () => {
    const derived = deriveEmployeeInput(source, {
      name: 'Sales Lead v2',
      bio: 'New role',
      capabilities: ['closing', 'upsell'],
    });
    expect(derived.name).toBe('Sales Lead v2');
    expect(derived.bio).toBe('New role');
    expect(derived.capabilities).toEqual(['closing', 'upsell']);
  });

  it('overrides can restore channels if explicitly provided', () => {
    const newChannel = {
      channelType: 'feishu',
      account: 'sales-2',
    } as unknown as Employee['channels'][number];
    const derived = deriveEmployeeInput(source, {
      channels: [newChannel],
    });
    expect(derived.channels).toEqual([newChannel]);
  });
});

describe('serializeForTemplate', () => {
  it('produces valid YAML payload', () => {
    const text = serializeForTemplate(source, { name: 'Renamed' });
    expect(text).toContain('name: Renamed');
    expect(text).toContain('role: sales');
    // Should NOT leak id or original name
    expect(text).not.toContain('id: emp-source');
    expect(text).not.toContain('name: Sales Lead');
  });
});
