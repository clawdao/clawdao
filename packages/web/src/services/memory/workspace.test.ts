import { describe, it, expect } from 'vitest';
import { workspaceSubdir } from './workspace';

describe('workspaceSubdir', () => {
  it('appends /workspace to a bare root', () => {
    expect(workspaceSubdir('~/.clawdao')).toBe('~/.clawdao/workspace');
    expect(workspaceSubdir('/Users/devuser/projects/foo')).toBe('/Users/devuser/projects/foo/workspace');
  });

  it('is idempotent when root already ends in workspace', () => {
    expect(workspaceSubdir('~/.clawdao/workspace')).toBe('~/.clawdao/workspace');
    expect(workspaceSubdir('/Users/devuser/.clawdao/workspace/')).toBe('/Users/devuser/.clawdao/workspace');
  });

  it('does not match a partial "workspace" suffix', () => {
    expect(workspaceSubdir('/foo/myworkspace')).toBe('/foo/myworkspace/workspace');
  });
});
