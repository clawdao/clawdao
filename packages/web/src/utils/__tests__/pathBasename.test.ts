import { describe, it, expect } from 'vitest';
import { pathBasename, displayProjectName, looksLikeAbsolutePath } from '../pathBasename';

describe('pathBasename', () => {
  it('returns the last segment of a POSIX path', () => {
    expect(pathBasename('/usr/local/bin/node')).toBe('node');
    expect(pathBasename('/home/user/project')).toBe('project');
  });

  it('returns the last segment of a Windows backslash path (the Windows bug case)', () => {
    expect(pathBasename('C:\\Users\\devuser\\projects\\MyApp')).toBe('MyApp');
    expect(pathBasename('D:\\work\\apps\\clawdao-tcmc-system')).toBe('clawdao-tcmc-system');
  });

  it('returns the last segment of a Windows forward-slash path', () => {
    expect(pathBasename('C:/Users/devuser/projects/MyApp')).toBe('MyApp');
  });

  it('handles mixed separators', () => {
    expect(pathBasename('mixed/separators\\here')).toBe('here');
    expect(pathBasename('C:\\foo/bar\\baz')).toBe('baz');
  });

  it('strips trailing slashes before taking the basename', () => {
    expect(pathBasename('foo/bar/')).toBe('bar');
    expect(pathBasename('C:\\Users\\devuser\\')).toBe('devuser');
  });

  it('handles CJK / unicode folder names without mangling', () => {
    expect(pathBasename('C:\\Mac\\Home\\Documents\\projects\\Agents\\中医医案管理系统')).toBe('中医医案管理系统');
    expect(pathBasename('/Users/小张/项目/agent-alpha')).toBe('agent-alpha');
  });

  it('returns empty string for falsy input', () => {
    expect(pathBasename('')).toBe('');
    expect(pathBasename(undefined)).toBe('');
    expect(pathBasename(null)).toBe('');
  });

  it('returns empty string for POSIX root-only paths', () => {
    expect(pathBasename('/')).toBe('');
    expect(pathBasename('///')).toBe('');
  });

  it('returns the drive letter for a Windows root-only path (degenerate but non-empty)', () => {
    // After `C:\\` → `C:/` → split → `['C:', '']` → filter → `['C:']`,
    // pop yields `C:`. Callers should never pass a root-only path;
    // this is a documented degraded case, not a bug. (We don't
    // special-case drive letters because that would also break the
    // legit use case of a folder literally named `C:`.)
    expect(pathBasename('C:\\')).toBe('C:');
  });

  it('returns the input itself for a bare leaf with no separator', () => {
    expect(pathBasename('MyApp')).toBe('MyApp');
    expect(pathBasename('agent-x')).toBe('agent-x');
  });
});

describe('looksLikeAbsolutePath', () => {
  it('recognizes POSIX absolute paths', () => {
    expect(looksLikeAbsolutePath('/foo')).toBe(true);
    expect(looksLikeAbsolutePath('/')).toBe(true);
  });

  it('recognizes Windows drive-letter paths', () => {
    expect(looksLikeAbsolutePath('C:\\foo')).toBe(true);
    expect(looksLikeAbsolutePath('C:/foo')).toBe(true);
    expect(looksLikeAbsolutePath('d:\\bar')).toBe(true);
  });

  it('recognizes UNC paths', () => {
    expect(looksLikeAbsolutePath('\\\\server\\share')).toBe(true);
  });

  it('rejects plain names and relative paths', () => {
    expect(looksLikeAbsolutePath('MyApp')).toBe(false);
    expect(looksLikeAbsolutePath('foo/bar')).toBe(false);
    expect(looksLikeAbsolutePath('')).toBe(false);
    expect(looksLikeAbsolutePath('C:foo')).toBe(false); // drive-relative, not absolute
  });
});

describe('displayProjectName', () => {
  it('returns name when name is a real string and differs from path', () => {
    expect(
      displayProjectName({ name: 'MyApp', path: 'C:\\work\\MyApp' }),
    ).toBe('MyApp');
  });

  it('falls back to pathBasename when name equals the full path (Windows migration bug)', () => {
    // This is exactly what the user is seeing on Windows right now:
    // useProjectSync persisted the full path as the name.
    const project = {
      name: 'C:\\Mac\\Home\\Documents\\projects\\Agents\\中医医案管理系统',
      path: 'C:\\Mac\\Home\\Documents\\projects\\Agents\\中医医案管理系统',
    };
    expect(displayProjectName(project)).toBe('中医医案管理系统');
  });

  it('falls back to pathBasename when name looks like an absolute path', () => {
    expect(displayProjectName({ name: '/home/user/project', path: '/home/user/project' })).toBe('project');
    expect(displayProjectName({ name: 'C:\\a\\b\\c', path: 'C:\\a\\b\\c' })).toBe('c');
  });

  it('falls back to pathBasename when name is empty', () => {
    expect(displayProjectName({ name: '', path: '/work/MyApp' })).toBe('MyApp');
    expect(displayProjectName({ name: '   ', path: 'C:\\work\\MyApp' })).toBe('MyApp');
  });

  it('returns empty string when project is null/undefined or has no usable fields', () => {
    expect(displayProjectName(null)).toBe('');
    expect(displayProjectName(undefined)).toBe('');
    expect(displayProjectName({})).toBe('');
    expect(displayProjectName({ name: '', path: '' })).toBe('');
  });

  it('preserves a real name even if it happens to contain a slash (e.g. legacy product name)', () => {
    // A folder name with `/` in it is unusual but legal; the rule
    // is "name === path" → fallback, not "name contains slash".
    expect(
      displayProjectName({ name: 'agent/alpha', path: 'C:\\work\\agent-alpha' }),
    ).toBe('agent/alpha');
  });
});
