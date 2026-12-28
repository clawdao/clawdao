import { describe, it, expect } from 'vitest';
import { parseManifest, validateManifest, manifestToConfig } from './registryLoader';
import type { AgentManifest } from './registryLoader';

describe('registryLoader', () => {
  const validManifest: AgentManifest = {
    apiVersion: 'v1',
    kind: 'Agent',
    metadata: {
      name: 'test-agent',
      displayName: 'Test Agent',
      description: 'A test agent',
      version: '1.0.0',
      author: 'Test',
      tags: ['test'],
    },
    spec: {
      type: 'test',
      detect: {
        commands: ['test', '--version'],
      },
      runtime: {
        startCommand: 'test serve',
      },
    },
  };

  describe('parseManifest', () => {
    it('should parse valid YAML', () => {
      const yaml = `
apiVersion: v1
kind: Agent
metadata:
  name: test-agent
  displayName: Test Agent
  description: A test agent
  version: 1.0.0
  author: Test
  tags: [test]
spec:
  type: test
`;
      const result = parseManifest(yaml);
      expect(result).not.toBeNull();
      expect(result?.metadata.name).toBe('test-agent');
    });

    it('should return null for invalid YAML', () => {
      const result = parseManifest('not: valid: yaml: [');
      expect(result).toBeNull();
    });
  });

  describe('validateManifest', () => {
    it('should validate a correct manifest', () => {
      const result = validateManifest(validManifest);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should detect missing fields', () => {
      const result = validateManifest({});
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Missing apiVersion');
      expect(result.errors).toContain('Missing metadata.name');
    });
  });

  describe('manifestToConfig', () => {
    it('should convert manifest to AgentConfig', () => {
      const config = manifestToConfig(validManifest);
      expect(config.id).toBe('test-agent');
      expect(config.displayName).toBe('Test Agent');
      expect(config.tags).toEqual(['test']);
    });
  });
});
