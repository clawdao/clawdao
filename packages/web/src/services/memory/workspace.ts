/**
 * services/memory/workspace — U8
 *
 * Employee workspace file management. Each employee has a sandbox at
 * `~/.clawdao/employees/<employeeId>/` containing:
 *
 *   - MEMORY.md   Persistent facts, preferences, and decisions
 *   - SOUL.md     Personality, tone, behavioral rules
 *   - USER.md     User preferences and traits
 *
 * All file operations use Tauri invoke (read_text_file, write_text_file,
 * ensure_user_skills_dir). In Web mode they are proxied via the Pi Gateway.
 */
import { invoke } from '../tauri';
import { getConfigRoot } from '../storage';
import { getWorkspaceTemplates } from './workspaceTemplates';

/**
 * Get the absolute path to `~/.clawdao` (creating it if missing).
 * Now routes through `storage.ts#getConfigRoot()` so the dot-folder
 * convention lives in exactly one place — see `core::paths::clawdao_
 * config_home()` on the Rust side.
 */
async function getClawdaoRoot(): Promise<string> {
  return await getConfigRoot();
}

/**
 * Ensure the employee workspace directory exists at
 * `~/.clawdao/employees/<employeeId>/`. Creates the directory tree
 * if missing. Returns the absolute path to the directory.
 */
export async function ensureEmployeeWorkspace(employeeId: string): Promise<string> {
  return invoke<string>('ensure_user_skills_dir', {
    dir: `~/.clawdao/employees/${employeeId}`,
  });
}

/**
 * Create (or overwrite) the three workspace files for an employee
 * with their default templates:
 *
 *   - MEMORY.md
 *   - SOUL.md
 *   - USER.md
 *
 * The employee workspace directory is created on demand if it does not
 * already exist. Individual write failures are logged and swallowed
 * so a transient error on one file does not block the other two.
 */
export async function initWorkspaceFiles(employeeId: string): Promise<void> {
  await ensureEmployeeWorkspace(employeeId);

  const root = await getClawdaoRoot();
  const pathPrefix = `employees/${employeeId}`;
  const templates = getWorkspaceTemplates();

  for (const [filename, content] of Object.entries(templates)) {
    try {
      await invoke('write_text_file', {
        root,
        path: `${pathPrefix}/${filename}`,
        content,
      });
    } catch (err) {
      console.warn(
        `[workspace] Failed to write ${filename} for employee ${employeeId}:`,
        err,
      );
    }
  }
}

/**
 * Normalize a configured root to its `workspace` subdir (idempotent).
 * `~/.clawdao` → `~/.clawdao/workspace`; `.../workspace` (or with a trailing
 * slash) stays as-is. Keeps the no-project cwd a clean workspace even when the
 * knowledge-base root points at `~/.clawdao` (which also holds employees/…).
 */
export function workspaceSubdir(root: string): string {
  const trimmed = root.replace(/\/+$/, '');
  // ponytail: 'ClawDao' is the new user-data workspace root
  // (post-2026-07-22 rename from 'workspace'). It's already a workspace
  // — don't append a stray /workspace.
  if (/(^|\/)ClawDao$/.test(trimmed)) return trimmed;
  return /(^|\/)workspace$/.test(trimmed) ? trimmed : `${trimmed}/workspace`;
}

/**
 * Return the default project workspace path.
 *
 * Used when no project is selected in the UI — the coding agent's cwd falls
 * back here instead of using an unpredictable sidecar launch cwd.
 *
 * ⭐ plan 166 W0-8 —— 空间根的**真值在 sidecar**（`space_settings`），这里不再读
 * Tauri `settings.json` 的 `workspaceRoot`（那是迁移来源，读它等于第二份真值）。
 * 行为保持不变：
 * - 用户**没**配置过（`source === 'default'`）⇒ `~/ClawDao`（与旧行为逐字一致）；
 * - 用户配置过 ⇒ `workspaceSubdir(root)`（把根归一化到它的 `workspace` 子目录）。
 */
export async function getDefaultWorkspace(): Promise<string> {
  let dir = '~/ClawDao';
  try {
    const { getSpaceRoot } = await import('../space/spaceRoot');
    const info = await getSpaceRoot();
    if (info.source === 'db') {
      dir = workspaceSubdir(info.rootPath);
    }
  } catch { /* sidecar 不可用 — use default */ }
  return invoke<string>('ensure_user_skills_dir', { dir });
}

/**
 * Read the content of a workspace file. Returns `null` when the file
 * does not exist or cannot be read (permissions, I/O error, etc.).
 *
 * @param employeeId - The employee whose workspace to read from.
 * @param filename   - One of `MEMORY.md`, `SOUL.md`, or `USER.md`.
 */
export async function getWorkspaceFile(
  employeeId: string,
  filename: string,
): Promise<string | null> {
  try {
    const root = await getClawdaoRoot();
    const path = `employees/${employeeId}/${filename}`;
    return await invoke<string>('read_text_file', { root, path });
  } catch {
    return null;
  }
}
