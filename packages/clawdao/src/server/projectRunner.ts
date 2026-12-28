/**
 * src/projectRunner.ts — Plan 33 (v1.0.26) user-project runner
 *
 * Spawns a user project (Bun or Python) under one of the bundled
 * runtimes. The "project" is just a directory under
 * `<getClawdaoHome>/projects/<name>/` with either `package.json` (Bun)
 * or `pyproject.toml` / `*.py` (Python).
 *
 * Used by:
 *   - Settings UI's "内置运行时" card (Phase 3) — listing only.
 *   - Apps UI "打开 → 运行" flow (Phase 6) — list + run + stop.
 *
 * Security: every `projectDir` arg is normalized and verified to live
 * under `<getClawdaoHome>/projects/` before any spawn happens. This
 * blocks the canonical `path /etc / some-bad-actor` injection class.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { spawnSync } from 'child_process';
import {
  resolve as resolvePath,
  normalize as normalizePath,
} from 'path';
import { getClawdaoHome, getClawdaoArchiveRoot } from './paths';
import { getRuntimePath } from './runtimeRegistry';
// ⭐ v1.0.38 / plan 168 W2/W3 —— 进程退出时的产物卫生（先归档、后清理）。
import { runWorkspaceHygiene, formatHygieneSummary } from './workspace-hygiene';

/** Runtime names accepted by runProject(). */
export type ProjectRuntime = 'bun' | 'python';

export interface ProjectMeta {
  name: string;
  path: string;
  /** Detected runtime (`bun` / `python`), or null when no manifest files match. */
  runtime: ProjectRuntime | null;
  description: string | null;
  icon: string | null;
  /** README from manifest.json `readme` field, or the literal README.md file. */
  readme: string | null;
  /** ISO timestamp of the project's directory mtime. Empty when unreadable. */
  modified: string;
  /** Optional manifest protocol block (e.g. `.clawdao/project.json` CPP). */
  protocol: Record<string, unknown> | null;
  /** First port declared in `manifest.ports`. Null when none. */
  port: number | null;
  /** Whether the manifest declares an HTTP-style lifecycle (project has a web UI). */
  isHttp: boolean;
}

export interface RunProjectOptions {
  projectDir: string;
  runtime: ProjectRuntime;
  /** Override the default `bun run dev` / `python main.py`. */
  command?: string[];
}

export interface RunProjectResult {
  success: boolean;
  pid?: number;
  runtime?: ProjectRuntime;
  command?: string[];
  isHttp?: boolean;
  port?: number | null;
  error?: string;
}

/** Where user projects live. */
const PROJECTS_ROOT = resolvePath(getClawdaoHome(), 'projects');

/** Normalize a project directory argument. */
function normalizeProjectDir(dir: string): string {
  return normalizePath(resolvePath(dir));
}

/** Detect the project's default runtime by inspecting the directory.
 *  package.json → bun; pyproject.toml / requirements.txt → python;
 *  fallback to scanning for *.py. */
export function detectRuntime(projectDir: string): ProjectRuntime | null {
  if (existsSync(resolvePath(projectDir, 'package.json'))) return 'bun';
  if (
    existsSync(resolvePath(projectDir, 'pyproject.toml')) ||
    existsSync(resolvePath(projectDir, 'requirements.txt'))
  ) {
    return 'python';
  }
  try {
    const top = readdirSync(projectDir);
    if (top.some((f) => f.endsWith('.py'))) return 'python';
  } catch {
    /* unreadable — leave as null */
  }
  return null;
}

/** Load `<project>/manifest.json` if present. Returns null when missing
 *  or malformed. Looks at manifest.json / .clawdao/project.json / package.json. */
export function loadProjectMeta(projectDir: string): Record<string, unknown> | null {
  const candidates = [
    resolvePath(projectDir, 'manifest.json'),
    resolvePath(projectDir, '.clawdao', 'project.json'),
    resolvePath(projectDir, 'package.json'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function detectPort(meta: Record<string, unknown> | null): number | null {
  if (!meta) return null;
  const ports = (meta as { ports?: Record<string, number> }).ports;
  if (ports && typeof ports === 'object') {
    const vals = Object.values(ports).filter((v): v is number => typeof v === 'number');
    if (vals.length > 0) return vals[0];
  }
  return null;
}

function hasHttpProtocol(meta: Record<string, unknown> | null): boolean {
  const proto = (meta as { protocol?: { lifecycle?: unknown } } | null)?.protocol;
  return !!(proto && typeof proto === 'object' && proto.lifecycle && typeof proto.lifecycle === 'object');
}

function readReadmeFile(projectDir: string): string | null {
  for (const name of ['README.md', 'README', 'readme.md']) {
    const p = resolvePath(projectDir, name);
    if (existsSync(p)) {
      try {
        return readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Public: enumerate every directory under PROJECTS_ROOT. */
export function listProjects(): ProjectMeta[] {
  if (!existsSync(PROJECTS_ROOT)) return [];
  const out: ProjectMeta[] = [];
  for (const entry of readdirSync(PROJECTS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = resolvePath(PROJECTS_ROOT, entry.name);
    const meta = loadProjectMeta(dir);
    let mtime = '';
    try {
      mtime = statSync(dir).mtime.toISOString();
    } catch {
      /* unreadable — leave mtime blank */
    }
    out.push({
      name: entry.name,
      path: dir,
      runtime: detectRuntime(dir),
      description: (meta?.description as string | undefined) ?? (meta?.intro as string | undefined) ?? null,
      icon: (meta?.icon as string | null | undefined) ?? null,
      readme: ((meta?.readme as string | null | undefined) ?? null) ?? readReadmeFile(dir),
      modified: mtime,
      protocol: (meta?.protocol as Record<string, unknown> | null | undefined) ?? null,
      port: detectPort(meta),
      isHttp: hasHttpProtocol(meta),
    });
  }
  // Sort by mtime desc — most recent first.
  out.sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
  return out;
}

/** Public: build ProjectMeta for a single arbitrary directory. Returns
 *  null when the dir doesn't exist or isn't a directory. */
export function inspectProject(dir: string): ProjectMeta | null {
  const abs = normalizeProjectDir(dir);
  try {
    if (!statSync(abs).isDirectory()) return null;
  } catch {
    return null;
  }
  const meta = loadProjectMeta(abs);
  let mtime = '';
  try {
    mtime = statSync(abs).mtime.toISOString();
  } catch {
    /* unreadable — leave mtime blank */
  }
  return {
    name:
      (meta?.name as string | undefined) ??
      (abs.split(/[\\/]/).filter(Boolean).pop() ?? abs),
    path: abs,
    runtime: detectRuntime(abs),
    description: (meta?.description as string | undefined) ?? (meta?.intro as string | undefined) ?? null,
    icon: (meta?.icon as string | null | undefined) ?? null,
    readme: ((meta?.readme as string | null | undefined) ?? null) ?? readReadmeFile(abs),
    modified: mtime,
    protocol: (meta?.protocol as Record<string, unknown> | null | undefined) ?? null,
    port: detectPort(meta),
    isHttp: hasHttpProtocol(meta),
  };
}

const _runningProcs = new Map<number, { kill: () => void }>();

/** Spawn a user project with the named runtime. `command` overrides
 *  the default `bun run dev` / `python main.py`. */
export async function runProject(opts: RunProjectOptions): Promise<RunProjectResult> {
  const projectDir = normalizeProjectDir(opts.projectDir);
  if (!existsSync(projectDir)) {
    return { success: false, error: `Project dir not found: ${projectDir}` };
  }
  const binPath = getRuntimePath(opts.runtime);
  if (!binPath) {
    return {
      success: false,
      error: `未找到 "${opts.runtime}" 运行时。请确保已安装（全局安装或在 设置 → 软件配置 中下载内置运行时）`,
    };
  }
  // Default commands per plan §3.6.
  const startScriptPath = resolvePath(projectDir, 'scripts', 'start-all.ts');
  const command =
    opts.command ??
    (opts.runtime === 'bun'
      ? existsSync(startScriptPath)
        ? ['run', 'scripts/start-all.ts']
        : ['run', 'dev']
      : ['main.py']);

  try {
    // ⭐ v1.0.38 / plan 168 —— 本轮起点（清理只删这之后新建的中间产物）。
    const startedAt = Date.now();
    // Bun.spawn lives on the global Bun namespace at runtime; use a typed
    // lookup so this file still compiles under plain Node tooling (CI,
    // unit tests that don't pre-load Bun).
    const bunNs = (globalThis as { Bun?: { spawn: (s: unknown) => unknown } }).Bun;
    if (!bunNs) {
      return { success: false, error: 'Bun.spawn unavailable; agent-server must run under Bun.' };
    }
    const proc = bunNs.spawn({
      cmd: [binPath, ...command],
      cwd: projectDir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        // Force unbuffered Python output so the UI sees lines as they arrive.
        PYTHONUNBUFFERED: '1',
      },
    }) as {
      pid: number;
      kill: () => void;
      exited: Promise<unknown>;
    };
    _runningProcs.set(proc.pid, { kill: proc.kill });
    proc.exited
      .then(() => {
        _runningProcs.delete(proc.pid);
        // ⭐ plan 168：**进程退出 = 应用 Project 的「运行结束」**。
        //   `stopProject()` 的 kill 也走同一条 `exited` ⇒ 停掉即清理 + 归档。
        //   ⚠️ 绝不抛：卫生动作不该影响进程收尾。
        try {
          const meta = loadProjectMeta(projectDir);
          const result = runWorkspaceHygiene({
            root: projectDir,
            since: startedAt,
            // ⭐ v1.0.39 / plan 184 D2：归档锚点搬出空间（`<clawdaoHome>/.archive`）。
            archiveRoot: getClawdaoArchiveRoot(),
            projectName: (meta?.name as string | undefined) ?? undefined,
          });
          console.log(
            `[workspace-hygiene] 项目进程退出 ${formatHygieneSummary(projectDir, result)}`,
          );
          for (const e of result.errors) {
            console.warn('[workspace-hygiene] 项目卫生有吞掉的错误：', e);
          }
        } catch (err) {
          console.warn('[workspace-hygiene] 项目进程退出卫生失败（不影响收尾）：', err);
        }
      })
      .catch(() => _runningProcs.delete(proc.pid));

    const meta = loadProjectMeta(projectDir);
    return {
      success: true,
      pid: proc.pid,
      runtime: opts.runtime,
      command: [binPath, ...command],
      isHttp: hasHttpProtocol(meta),
      port: detectPort(meta),
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Stop a running project by pid. Idempotent — re-stopping a dead pid
 *  is a no-op. */
export function stopProject(pid: number): boolean {
  const proc = _runningProcs.get(pid);
  if (!proc) return false;
  try {
    proc.kill();
    _runningProcs.delete(pid);
    return true;
  } catch {
    return false;
  }
}

/** Diagnostic: how many projects are currently spawned. */
export function runningCount(): number {
  return _runningProcs.size;
}

/** Open a system terminal at the given project directory. Best-effort:
 *  macOS opens Terminal.app, Windows opens Windows Terminal, Linux
 *  tries the user's default x-terminal-emulator. */
export function openTerminal(dir: string): { success: boolean; error?: string } {
  const abs = normalizeProjectDir(dir);
  if (!existsSync(abs)) {
    return { success: false, error: `Directory not found: ${abs}` };
  }
  try {
    if (process.platform === 'darwin') {
      spawnSync('open', ['-a', 'Terminal', abs], { timeout: 5000 });
    } else if (process.platform === 'win32') {
      spawnSync('start', ['wt', abs], { timeout: 5000, shell: true });
    } else {
      spawnSync('x-terminal-emulator', [], { cwd: abs, timeout: 5000, shell: true });
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
