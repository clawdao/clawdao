/**
 * src/runtimeRegistry.ts — Plan 33 (v1.0.26) Bun + Python Runtime Bundling
 *
 * Single source of truth for "what runtimes are bundled, where they
 * live, and what version is installed". Reads `manifest.json` from the
 * sidecar's cwd (the Rust launcher spawns us with cwd =
 * `<resource>/embedded/agent-server/`, so `process.cwd()` here IS the
 * agent-server dir).
 *
 * Exposed to the renderer via `GET /api/runtimes` (see launcher.ts).
 * Settings UI uses this to render the "内置运行时" card; the Apps UI
 * uses it to look up the path to spawn user projects against.
 */
import { existsSync, readFileSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { spawnSync } from 'child_process';

/** Host platform key (mirrors manifest.runtimes[].bin keys). */
const HOST: 'darwin' | 'linux' | 'win32' = (() => {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';
  return 'linux';
})();

export type RuntimeSource = 'bundled' | 'user';

export interface RuntimeInfo {
  name: string;
  version: string;
  /** Absolute path to the runtime binary; empty when no mapping for this host. */
  path: string;
  /** Whether the binary exists on disk (regardless of version). */
  exists: boolean;
  /** Whether the binary exists AND `--version` matches the wanted version. */
  ready: boolean;
  /** Detected `--version` output, or null when probe failed. */
  detectedVersion: string | null;
  source: RuntimeSource;
  arch: string;
}

interface ManifestRuntimeEntry {
  name: string;
  version: string;
  bin: Partial<Record<'darwin' | 'linux' | 'win32', string>>;
}

interface AgentServerManifest {
  runtimes?: ManifestRuntimeEntry[];
}

/** Cached manifest read. */
let _cachedManifest: AgentServerManifest | null = null;

/** Clear the in-memory cache. Test-only helper. */
export function _resetManifestCache(): void {
  _cachedManifest = null;
}

/** Read & parse manifest.json from process.cwd(). */
export function loadManifest(): AgentServerManifest {
  if (_cachedManifest) return _cachedManifest;
  const path = resolvePath(process.cwd(), 'manifest.json');
  if (!existsSync(path)) {
    throw new Error(
      `manifest.json not found at ${path}; the sidecar's cwd is ` +
        `${process.cwd()} which suggests the Rust launcher didn't set ` +
        `current_dir to the resource dir.`,
    );
  }
  _cachedManifest = JSON.parse(readFileSync(path, 'utf8')) as AgentServerManifest;
  return _cachedManifest;
}

/** Probe a runtime binary for `--version` output. Returns ok=false when
 *  the binary is missing or doesn't execute (wrong arch, missing
 *  libpython, etc.). */
export function probeVersion(binPath: string): { ok: boolean; detected: string | null } {
  if (!existsSync(binPath)) return { ok: false, detected: null };
  try {
    const out = spawnSync(binPath, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    if (out.error || out.status !== 0) return { ok: false, detected: null };
    const text = (out.stdout || out.stderr || '').trim();
    return { ok: true, detected: text };
  } catch {
    return { ok: false, detected: null };
  }
}

/** Decide whether the probed `--version` matches the manifest's wanted
 *  version. Each runtime has slightly different output formatting:
 *    - Bun: exactly "1.4.2"
 *    - Python: "Python 3.12.7" (PBS install_only tarball) */
export function versionMatches(name: string, detected: string, wanted: string): boolean {
  if (name === 'bun') return detected === wanted;
  if (name === 'python') return detected.startsWith(`Python ${wanted}`);
  return false;
}

/** List every runtime declared in manifest.runtimes[]. Order is the
 *  manifest's order; the FE is free to sort. */
export function listRuntimes(): RuntimeInfo[] {
  const manifest = loadManifest();
  const runtimes = manifest.runtimes ?? [];
  return runtimes.map((rt) => {
    const rel = rt.bin[HOST];
    if (!rel) {
      // No binary mapping for this host (e.g. running linux-aarch64
      // against a manifest that only declared darwin). Surface the
      // runtime anyway so the UI knows it exists.
      return {
        name: rt.name,
        version: rt.version,
        path: '',
        exists: false,
        ready: false,
        detectedVersion: null,
        source: 'bundled' as RuntimeSource,
        arch: process.arch,
      };
    }
    const absPath = resolvePath(process.cwd(), rel);
    const probe = probeVersion(absPath);
    const matches = probe.detected ? versionMatches(rt.name, probe.detected, rt.version) : false;
    return {
      name: rt.name,
      version: rt.version,
      path: absPath,
      exists: probe.ok,
      ready: probe.ok && matches,
      detectedVersion: probe.detected,
      source: 'bundled' as RuntimeSource,
      arch: process.arch,
    };
  });
}

/** Lookup helper used by the Apps UI when spawning a project. Returns
 *  the absolute path of the runtime binary, or null if not ready
 *  (binary missing or version mismatch). Callers should surface a
 *  user-facing error in that case. Falls back to the global PATH
 *  install when the bundled runtime is unavailable. */
export function getRuntimePath(name: string): string | null {
  const rt = listRuntimes().find((r) => r.name === name);
  if (rt?.ready) return rt.path;
  // Fallback: try globally installed runtime on PATH.
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const proc = spawnSync(whichCmd, [name], { encoding: 'utf8', timeout: 3000 });
    if (proc.status === 0 && proc.stdout?.trim()) {
      const globalPath = proc.stdout.trim().split(/\r?\n/)[0];
      const probe = spawnSync(globalPath, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (probe.status === 0) return globalPath;
    }
  } catch {
    /* global runtime not available on PATH */
  }
  return null;
}

/** Diagnostic for the Apps UI status indicator. Counts runtimes that
 *  are bundled AND ready on this host. */
export function readyCount(): number {
  return listRuntimes().filter((r) => r.ready).length;
}
