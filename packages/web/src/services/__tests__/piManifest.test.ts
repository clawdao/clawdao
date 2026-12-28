/**
 * Tests for pi.yml + registry loader integration (Sub-Plan A)
 *
 * Verifies that:
 *   - pi.yml parses as a valid AgentManifest
 *   - validateManifest() accepts it
 *   - The manifest is exposed via the public/registry directory
 *   - index.json lists pi.yml
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseManifest, validateManifest } from '../registryLoader';

const PI_YML = path.resolve(__dirname, '../../../public/registry/agents/pi.yml');
const INDEX_JSON = path.resolve(__dirname, '../../../public/registry/agents/index.json');

describe('pi.yml manifest', () => {
  it('exists in the public registry directory', () => {
    expect(fs.existsSync(PI_YML)).toBe(true);
  });

  it('parses as a valid AgentManifest', () => {
    const text = fs.readFileSync(PI_YML, 'utf8');
    const manifest = parseManifest(text);
    expect(manifest).not.toBeNull();
    expect(manifest?.apiVersion).toBe('v1');
    expect(manifest?.kind).toBe('Agent');
    expect(manifest?.metadata.name).toBe('pi');
    expect(manifest?.metadata.displayName).toBe('Pi Agent');
    expect(manifest?.spec.type).toBe('pi');
    expect(manifest?.metadata.tags).toContain('pi');
  });

  it('passes validateManifest', () => {
    const text = fs.readFileSync(PI_YML, 'utf8');
    const manifest = parseManifest(text);
    const result = validateManifest(manifest);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

describe('index.json', () => {
  it('lists the public agents (opencode) and exposes pi.yml as internal', () => {
    // pi.yml is intentionally in the `internal` array (not the public `agents`
    // array) because Pi is the built-in runtime, not a user-installable agent.
    // See docs/architecture/ground-truth.md for the rationale.
    // openclaw.yml was dropped in 256e24fe (openclaw codepath removed).
    const index = JSON.parse(fs.readFileSync(INDEX_JSON, 'utf8')) as {
      agents: string[];
      internal?: string[];
    };
    expect(index.agents).toContain('opencode.yml');
    expect(index.internal ?? []).toContain('pi.yml');
  });
});
