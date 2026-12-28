import { invoke } from '../services/tauri';

/**
 * Workspace env mapping per agent type.
 * target paths are relative to workspace root.
 */
const WORKSPACE_ENV_MAP: Record<string, Array<{ name: string; target: string }>> = {
  opencode: [
    { name: 'XDG_DATA_HOME', target: 'agents/opencode/data/' },
    { name: 'XDG_CONFIG_HOME', target: 'agents/opencode/config/' },
    { name: 'XDG_STATE_HOME', target: 'agents/opencode/state/' },
  ],
};

/**
 * Build workspace environment variables for the given agent.
 * Ensures target directories exist before returning.
 *
 * @param agentId - Agent type identifier (e.g. 'opencode')
 * @param rootPath - Workspace root path (e.g. '/Users/me/.clawdao/workspace')
 * @returns A map of environment variable name → absolute path
 */
export async function buildWorkspaceEnv(
  agentId: string,
  rootPath: string
): Promise<Record<string, string>> {
  const envDefs = WORKSPACE_ENV_MAP[agentId];
  if (!envDefs) {
    return {};
  }

  const result: Record<string, string> = {};

  for (const def of envDefs) {
    const absPath = `${rootPath}/${def.target}`;
    // Ensure the target directory exists (idempotent)
    try {
      await invoke<void>('create_directory', { root: rootPath, path: def.target });
    } catch {
      // Directory may already exist or path is invalid — log and continue
      console.warn(`[workspaceEnv] Failed to create directory: ${absPath}`);
    }
    result[def.name] = absPath;
  }

  return result;
}
