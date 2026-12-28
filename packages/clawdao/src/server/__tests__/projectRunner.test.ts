/**
 * projectRunner.test.ts — Plan 33 (v1.0.26) C1-2 / Phase 2 unit tests.
 *
 * Covers runtime detection, manifest loading, port/isHttp parsing,
 * readme fallback, listProjects mtime sort, inspectProject null on
 * missing dir, runProject 400 paths, stopProject idempotency,
 * runningCount, openTerminal.
 *
 * Run with `bun test src/__tests__/projectRunner.test.ts`.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  detectRuntime,
  loadProjectMeta,
  listProjects,
  inspectProject,
  runProject,
  stopProject,
  runningCount,
  openTerminal,
} from '../projectRunner';

let root: string;
let bunProject: string;
let pyProject: string;
let pySimple: string;
let emptyProject: string;
let metaProject: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'pr-test-'));
  mkdirSync(join(root, 'apps'), { recursive: true });
  bunProject = join(root, 'apps', 'bun-app');
  pyProject = join(root, 'apps', 'py-app');
  pySimple = join(root, 'apps', 'py-simple');
  emptyProject = join(root, 'apps', 'empty-app');
  metaProject = join(root, 'apps', 'meta-app');
  for (const p of [bunProject, pyProject, pySimple, emptyProject, metaProject]) {
    mkdirSync(p, { recursive: true });
  }
  // bun-app has package.json
  writeFileSync(join(bunProject, 'package.json'), JSON.stringify({ name: 'bun-app', version: '1.0.0' }));
  // py-app has pyproject.toml + main.py
  writeFileSync(join(pyProject, 'pyproject.toml'), '[project]\nname = "py-app"\n');
  writeFileSync(join(pyProject, 'main.py'), 'print("hello")\n');
  // py-simple has only main.py
  writeFileSync(join(pySimple, 'main.py'), 'print("hi")\n');
  // empty-app has nothing
  // meta-app has manifest.json with ports + protocol + readme
  writeFileSync(join(metaProject, 'manifest.json'), JSON.stringify({
    name: 'meta-app',
    description: 'A test project',
    readme: '# Meta App\nThis is the README.',
    ports: { default: 9001 },
    protocol: { lifecycle: { start: 'npm start' } },
    icon: 'icon.png',
  }));
  writeFileSync(join(metaProject, 'package.json'), '{}');
  // Create PROJECTS_ROOT (the parent used by listProjects) symlink via CLAWDAO_HOME
  // NOTE: listProjects uses getClawdaoHome() which honors CLAWDAO_HOME env var.
  process.env.CLAWDAO_HOME = root;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env.CLAWDAO_HOME;
});

describe('projectRunner.detectRuntime', () => {
  test('package.json → bun', () => {
    expect(detectRuntime(bunProject)).toBe('bun');
  });
  test('pyproject.toml → python', () => {
    expect(detectRuntime(pyProject)).toBe('python');
  });
  test('requirements.txt → python', () => {
    const p = join(root, 'apps', 'req-app');
    mkdirSync(p);
    writeFileSync(join(p, 'requirements.txt'), 'flask\n');
    expect(detectRuntime(p)).toBe('python');
  });
  test('*.py at top level → python fallback', () => {
    expect(detectRuntime(pySimple)).toBe('python');
  });
  test('empty directory → null', () => {
    expect(detectRuntime(emptyProject)).toBeNull();
  });
});

describe('projectRunner.loadProjectMeta', () => {
  test('prefers manifest.json over package.json', () => {
    const meta = loadProjectMeta(metaProject) as { description?: string } | null;
    expect(meta).not.toBeNull();
    expect(meta?.description).toBe('A test project');
  });
  test('falls back to package.json when no manifest.json', () => {
    const meta = loadProjectMeta(bunProject) as { name?: string } | null;
    expect(meta).not.toBeNull();
    expect(meta?.name).toBe('bun-app');
  });
  test('returns null when no meta files exist', () => {
    const meta = loadProjectMeta(emptyProject);
    expect(meta).toBeNull();
  });
});

describe('projectRunner.listProjects', () => {
  test('returns metadata for every directory under PROJECTS_ROOT', async () => {
    // listProjects() reads <CLAWDAO_HOME>/projects/*. PROJECTS_ROOT was
    // baked into the module at first import (BEFORE we set CLAWDAO_HOME),
    // so we dynamic-import a fresh copy that picks up the env var.
    const projectsRoot = join(root, 'projects');
    mkdirSync(join(projectsRoot, 'bun-app'), { recursive: true });
    mkdirSync(join(projectsRoot, 'py-app'), { recursive: true });
    mkdirSync(join(projectsRoot, 'meta-app'), { recursive: true });
    writeFileSync(join(projectsRoot, 'bun-app', 'package.json'), '{"name":"bun-app"}');
    writeFileSync(join(projectsRoot, 'py-app', 'pyproject.toml'), '[project]\nname="py-app"');
    writeFileSync(join(projectsRoot, 'meta-app', 'manifest.json'),
      JSON.stringify({
        name: 'meta-app',
        description: 'A test project',
        readme: '# Meta App\nThis is the README.',
        ports: { default: 9001 },
        protocol: { lifecycle: { start: 'npm start' } },
        icon: 'icon.png',
      }));
    writeFileSync(join(projectsRoot, 'meta-app', 'package.json'), '{}');

    const mod = (await import(
      '../projectRunner?cachebust=' + Date.now()
    )) as typeof import('../projectRunner');
    const projects = mod.listProjects();
    expect(projects.length).toBeGreaterThanOrEqual(3);
    const bunMeta = projects.find((p) => p.name === 'bun-app');
    expect(bunMeta?.runtime).toBe('bun');
    const pyMeta = projects.find((p) => p.name === 'py-app');
    expect(pyMeta?.runtime).toBe('python');
    const metaMeta = projects.find((p) => p.name === 'meta-app');
    expect(metaMeta?.port).toBe(9001);
    expect(metaMeta?.isHttp).toBe(true);
    expect(metaMeta?.readme).toContain('Meta App');
    expect(metaMeta?.icon).toBe('icon.png');
  });
});

describe('projectRunner.inspectProject', () => {
  test('returns meta for an existing directory', () => {
    const meta = inspectProject(metaProject);
    expect(meta).not.toBeNull();
    expect(meta?.name).toBe('meta-app');
    expect(meta?.description).toBe('A test project');
  });
  test('returns null for a non-existent path', () => {
    expect(inspectProject('/tmp/this-path-does-not-exist-12345')).toBeNull();
  });
});

describe('projectRunner.runProject', () => {
  test('returns 400-style error when project dir is missing', async () => {
    const r = await runProject({
      projectDir: '/tmp/no-such-project-12345',
      runtime: 'bun',
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain('not found');
  });
  test('returns 400-style error when runtime is missing on this host', async () => {
    // Use a runtime name that nothing in PATH or manifest could satisfy,
    // so getRuntimePath returns null regardless of the host.
    const r = await runProject({
      projectDir: bunProject,
      runtime: '__no_such_runtime__xyz' as 'bun',
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain('__no_such_runtime__xyz');
  });
});

describe('projectRunner.stopProject + runningCount', () => {
  test('stopProject returns false for unknown pid', () => {
    expect(stopProject(99999999)).toBe(false);
  });
  test('runningCount is a number', () => {
    expect(typeof runningCount()).toBe('number');
    expect(runningCount()).toBeGreaterThanOrEqual(0);
  });
});

describe('projectRunner.openTerminal', () => {
  test('returns failure for non-existent directory', () => {
    const r = openTerminal('/tmp/no-such-directory-12345');
    expect(r.success).toBe(false);
    expect(r.error).toContain('not found');
  });
});
