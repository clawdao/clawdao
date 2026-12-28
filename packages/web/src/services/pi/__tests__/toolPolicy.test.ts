/**
 * Tests for toolPolicy (Sub-Plan D U1 / U2)
 *
 * Coverage:
 *   - happy: write_skill path resolves to `<skillsDir>/<name>.md`
 *   - happy: dispatch_to_employee returns the matched employee
 *   - edge:  skill name with path separator → refused
 *   - edge:  skill name with `..` traversal → refused
 *   - edge:  skill name with non-md extension → refused
 *   - edge:  dispatch to unknown employee → refused
 *   - edge:  dispatch to CEO itself (clawdao:ceo) → refused
 *   - edge:  dispatch to offline/frozen employee → refused
 *   - edge:  empty / non-string skill name → refused
 *   - util:  detectDispatchLoop finds cycles
 *   - util:  resolveSkillsDir expands `~/` correctly
 */
import { describe, it, expect } from 'vitest';
import {
  checkWriteSkillPath,
  checkDispatchTarget,
  detectDispatchLoop,
  resolveSkillsDir,
  expandHomeDir,
  type EmployeeRegistryLike,
} from '../toolPolicy';
import { CEO_SESSION_KEY, LEGACY_CEO_SESSION_KEY } from '../ceoSessionKey';

function makeRegistry(known: Record<string, { id: string; status?: string }>): EmployeeRegistryLike {
  return { getById: (id) => known[id] };
}

describe('resolveSkillsDir', () => {
  it('returns <home>/.clawdao/skills', () => {
    expect(resolveSkillsDir('/home/alice')).toBe('/home/alice/.clawdao/skills');
  });

  it('uses $HOME when no argument given', () => {
    process.env.HOME = '/Users/test';
    expect(resolveSkillsDir()).toBe('/Users/test/.clawdao/skills');
  });
});

describe('expandHomeDir', () => {
  it('expands a leading ~/', () => {
    process.env.HOME = '/Users/test';
    expect(expandHomeDir('~/projects')).toBe('/Users/test/projects');
  });
  it('expands a bare ~', () => {
    process.env.HOME = '/Users/test';
    expect(expandHomeDir('~')).toBe('/Users/test');
  });
  it('returns non-tilde paths unchanged', () => {
    expect(expandHomeDir('/etc/hosts')).toBe('/etc/hosts');
    expect(expandHomeDir('relative/path')).toBe('relative/path');
  });
});

describe('checkWriteSkillPath', () => {
  const dir = '/home/alice/.clawdao/skills';

  it('resolves a normal name to <dir>/<name>.md', () => {
    const result = checkWriteSkillPath('my-skill.md', dir);
    expect(result.allowed).toBe(true);
    if (result.allowed) {
      expect(result.resolvedPath).toBe('/home/alice/.clawdao/skills/my-skill.md');
    }
  });

  it('rejects empty / non-string name', () => {
    expect(checkWriteSkillPath('', dir).allowed).toBe(false);
    expect(checkWriteSkillPath(undefined as unknown as string, dir).allowed).toBe(false);
  });

  it('rejects name with `/`', () => {
    expect(checkWriteSkillPath('foo/bar.md', dir).allowed).toBe(false);
  });

  it('rejects name with `..` traversal', () => {
    const result = checkWriteSkillPath('../../etc/passwd.md', dir);
    expect(result.allowed).toBe(false);
  });

  it('rejects name with non-md extension', () => {
    const result = checkWriteSkillPath('hack.sh', dir);
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/extension/);
    }
  });

  it('allows .markdown extension', () => {
    const result = checkWriteSkillPath('note.markdown', dir);
    expect(result.allowed).toBe(true);
  });

  it('rejects illegal characters', () => {
    expect(checkWriteSkillPath('foo bar.md', dir).allowed).toBe(false);
    expect(checkWriteSkillPath('foo;rm.md', dir).allowed).toBe(false);
  });
});

describe('checkDispatchTarget', () => {
  it('returns the matched employee', () => {
    const reg = makeRegistry({ 'emp-1': { id: 'emp-1', status: 'ready' } });
    const result = checkDispatchTarget('emp-1', reg);
    expect(result.allowed).toBe(true);
    if (result.allowed) {
      expect(result.employee?.id).toBe('emp-1');
    }
  });

  it('rejects empty employeeId', () => {
    expect(checkDispatchTarget('', makeRegistry({})).allowed).toBe(false);
  });

  it('rejects dispatch to canonical CEO key (self-loop)', () => {
    const result = checkDispatchTarget(CEO_SESSION_KEY, makeRegistry({}));
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/loop/i);
    }
  });

  it('rejects dispatch to legacy CEO key (self-loop, backward-compat)', () => {
    // The legacy key (see `LEGACY_CEO_SESSION_KEY` above) still exists
    // in the wild — saved chat UI, dispatch chain seeds in persisted
    // JSONL, pre-Plan-053 export bundles. The policy must refuse it
    // just like the canonical form, otherwise we'd open a dispatch
    // loop via the legacy key.
    const result = checkDispatchTarget(LEGACY_CEO_SESSION_KEY, makeRegistry({}));
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/loop/i);
    }
  });

  it('rejects unknown employee', () => {
    const result = checkDispatchTarget('missing', makeRegistry({ 'emp-1': { id: 'emp-1' } }));
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/Unknown employeeId/);
    }
  });

  it('rejects offline employee', () => {
    const reg = makeRegistry({ 'emp-1': { id: 'emp-1', status: 'offline' } });
    const result = checkDispatchTarget('emp-1', reg);
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/offline/);
    }
  });

  it('rejects frozen employee', () => {
    const reg = makeRegistry({ 'emp-1': { id: 'emp-1', status: 'frozen' } });
    expect(checkDispatchTarget('emp-1', reg).allowed).toBe(false);
  });

  it('rejects when registry is undefined', () => {
    const result = checkDispatchTarget('emp-1', undefined);
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.reason).toMatch(/No employee registry/);
    }
  });
});

describe('detectDispatchLoop', () => {
  it('detects CEO→A→CEO chain', () => {
    expect(detectDispatchLoop([CEO_SESSION_KEY, 'emp-A'], CEO_SESSION_KEY)).toBe(true);
  });
  it('returns false for non-cyclic chain', () => {
    expect(detectDispatchLoop([CEO_SESSION_KEY, 'emp-A'], 'emp-B')).toBe(false);
  });
  it('handles empty chain', () => {
    expect(detectDispatchLoop([], 'emp-A')).toBe(false);
  });
});
