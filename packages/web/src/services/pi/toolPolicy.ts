/**
 * toolPolicy — Sub-Plan D (U1 / U2)
 *
 * Centralized policy checks for the CEO's two self-evolution tools:
 *
 * - `write_skill`: may only write Markdown files into
 *   `~/.clawdao/skills/`. Rejects path traversal, absolute paths
 *   outside the allowlist, and non-`.md` extensions.
 *
 * - `dispatch_to_employee`: may only target an Employee id that is
 *   currently registered in the clawdao org (looked up via the
 *   `EmployeeRegistry` interface, implemented by Sub-Plan D U4
 *   to read from Redux `employeeSlice`).
 *
 * ## Why a policy module?
 * Sub-Plan D risk table: "CEO self-evolution 写出危险代码" — the
 * easiest mitigation is structural: refuse to write outside the
 * skills directory. The actual SKILL.md content is plain Markdown
 * (not executable code), but a wrong path could still clobber user
 * data outside the clawdao home, so the path check is the load-bearing
 * guard.
 */

import { CEO_SESSION_KEY, LEGACY_CEO_SESSION_KEY } from './ceoSessionKey';

/** Default clawdao home dir (~/.clawdao). Pure-string manipulation so
 *  this module works in the renderer (no Node `path` / `os` deps).
 *
 *  The `homeDir` argument is the *resolved* clawdao home (no `~`).
 *  To compute it from `~/`, use `expandHomeDir` first (and pass the
 *  result in). This avoids the ambiguity of "is `~/foo` a relative
 *  path with a `~` prefix, or a tilde-shortcut?". */
export function resolveSkillsDir(homeDir: string = defaultHomeDir()): string {
  const home = homeDir || defaultHomeDir();
  return joinPath(home, '.clawdao', 'skills');
}

/** Replace a leading `~/` (or lone `~`) with the value of `$HOME`. */
export function expandHomeDir(p: string): string {
  if (typeof p !== 'string' || p.length === 0) return p;
  if (p === '~') return defaultHomeDir();
  if (p.startsWith('~/')) return joinPath(defaultHomeDir(), p.slice(2));
  return p;
}

function defaultHomeDir(): string {
  if (typeof process !== 'undefined' && process.env?.HOME) return process.env.HOME;
  return '';
}

function joinPath(...parts: string[]): string {
  return parts
    .filter((p) => p.length > 0)
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
}

export type PolicyDecision =
  | { allowed: true; resolvedPath: string }
  | { allowed: false; reason: string };

/**
 * Validate a skill name and the desired target path. The caller passes
 * the path it WOULD write to (typically `path.join(skillsDir, name + '.md')`)
 * and the policy either resolves a normalized path or returns a
 * structured reason for refusal.
 *
 * Rules enforced (each one has a test in `__tests__/toolPolicy.test.ts`):
 *  1. Name must not be empty and must contain only `[a-zA-Z0-9_-]`.
 *  2. Name must not contain path separators (`/` or `\`).
 *  3. Name must not be `.` or `..`.
 *  4. Resolved path must be inside `skillsDir` (no `../` escape).
 *  5. File must have a `.md` extension.
 */
export function checkWriteSkillPath(
  skillName: string,
  targetDir: string = resolveSkillsDir(),
): PolicyDecision {
  if (typeof skillName !== 'string' || skillName.length === 0) {
    return { allowed: false, reason: 'Skill name must be a non-empty string' };
  }
  if (skillName.includes('/') || skillName.includes('\\')) {
    return { allowed: false, reason: 'Skill name may not contain path separators' };
  }
  if (skillName === '.' || skillName === '..') {
    return { allowed: false, reason: 'Skill name may not be "." or ".."' };
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(skillName)) {
    return {
      allowed: false,
      reason: 'Skill name may only contain letters, digits, "_" and "-"',
    };
  }
  if (!skillName.endsWith('.md') && !skillName.endsWith('.markdown')) {
    return { allowed: false, reason: 'Skill file must have a .md or .markdown extension' };
  }
  const resolved = normalizePath(joinPath(targetDir, skillName));
  const normalizedTarget = normalizePath(targetDir);
  if (!isInside(resolved, normalizedTarget)) {
    return { allowed: false, reason: `Resolved path ${resolved} is outside skills dir ${normalizedTarget}` };
  }
  return { allowed: true, resolvedPath: resolved };
}

/** Validate that an employee id may be dispatched to. */
export interface EmployeeRegistryLike {
  /** Return the Employee with this id, or undefined. */
  getById(id: string): { id: string; status?: string } | undefined;
}

export function checkDispatchTarget(
  employeeId: string,
  registry: EmployeeRegistryLike | undefined,
): PolicyDecision & { employee?: { id: string; status?: string } } {
  if (typeof employeeId !== 'string' || employeeId.length === 0) {
    return { allowed: false, reason: 'employeeId must be a non-empty string' };
  }
  if (employeeId === CEO_SESSION_KEY || employeeId === LEGACY_CEO_SESSION_KEY) {
    return { allowed: false, reason: 'CEO cannot dispatch to itself (would create a dispatch loop)' };
  }
  if (!registry) {
    return { allowed: false, reason: 'No employee registry available — cannot verify target' };
  }
  const employee = registry.getById(employeeId);
  if (!employee) {
    return { allowed: false, reason: `Unknown employeeId: ${employeeId}` };
  }
  if (employee.status === 'offline' || employee.status === 'frozen') {
    return { allowed: false, reason: `Employee ${employeeId} is ${employee.status}` };
  }
  return { allowed: true, resolvedPath: employeeId, employee };
}

/**
 * Loop-detection: CEO → A → B → CEO. Track a chain of currently
 * dispatching-from ids and refuse any dispatch whose target is
 * already in the chain.
 */
export function detectDispatchLoop(
  chain: ReadonlyArray<string>,
  nextTarget: string,
): boolean {
  return chain.includes(nextTarget);
}

// ── internal path helpers (renderer-safe) ────────────────────────────

/** Strip leading `./` and collapse `..` segments where possible.
 *  Doesn't touch the filesystem — pure string ops. */
function normalizePath(p: string): string {
  // ⭐ v1.0.39 跨平台口径（§13）：Windows 上 `targetDir` 是 `C:\...`，
  //   只认 `/` 会把盘符路径当成相对路径 ⇒ `isInside()` 的越界判据失真。
  //   两种分隔符都归一成 `/`，盘符前缀单独保留。
  const normalized = p.replace(/\\/g, '/');
  const drive = /^([A-Za-z]:)/.exec(normalized)?.[1] ?? '';
  const isAbs = normalized.startsWith('/') || Boolean(drive);
  const parts = normalized.slice(drive.length).split('/').filter((s) => s.length > 0 && s !== '.');
  const out: string[] = [];
  for (const seg of parts) {
    if (seg === '..') {
      // Don't pop past a parent boundary — leave the `..` in place
      // so isInside() can flag the escape.
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else {
        out.push('..');
      }
    } else {
      out.push(seg);
    }
  }
  const prefix = drive ? `${drive}/` : isAbs ? '/' : '';
  return prefix + out.join('/');
}

function isInside(child: string, parent: string): boolean {
  if (child === parent) return true;
  if (!child.startsWith(parent + '/')) return false;
  // If the relative tail starts with `..` it's an escape.
  const tail = child.slice(parent.length + 1);
  if (tail.startsWith('..')) return false;
  return true;
}
