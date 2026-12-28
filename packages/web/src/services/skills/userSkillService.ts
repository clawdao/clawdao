/**
 * userSkillService.ts — User-installed skill lifecycle
 *
 * Thin wrapper over the `*_user_skill` commands. Owns the user skills
 * directory at `~/.clawdao/skills/`. The renderer never touches the
 * filesystem directly — all I/O goes through this service so the §7
 * "no ad-hoc paths" invariant holds.
 *
 * ## ⭐ 走的是**路由版** `invoke`（`@/services/tauri`）
 *
 * `invoke` 会按「sidecar 是否已实现」决定问谁：
 * - sidecar 已实现 ⇒ 走 gateway（HTTP）⇒ **浏览器形态可用**；
 * - 还没实现 ⇒ 走 Tauri 原生 IPC（Rust 那边还在）。
 *
 * 这 7 条（`load_user_skills` / `ensure_user_skills_dir` / `read_user_skill` /
 * `install_user_skill` / `install_user_skill_files` / `update_user_skill` /
 * `delete_user_skill`）现在**都由 sidecar 实现**（plan 076 W3，
 * 契约逐字对齐 Rust `commands/skills.rs`）⇒ 桌面端与浏览器端是**同一条代码路径**。
 *
 * ⚠️ 命令名**必须以字面量出现在本文件里** —— 功能对账脚本
 *   （`scripts/audit/feature-reconciliation.mjs`）靠「Rust 命令名在前端源码里
 *   以字符串出现」来统计**动态调用点**（本模块的命令名在映射表里，
 *   静态扫描看不见 `invoke('x')`）⇒ 改成常量拼接会让这批命令从统计里消失。
 */

import { invoke } from '@/services/tauri';

export interface UserSkillFile {
  id: string;
  path: string;
  /**
   * ⭐ 线上格式是 **`modified_at`**（Rust 的 `SkillFile` 没有
   *   `rename_all = "camelCase"`）—— 这里做一次字段名适配，
   *   免得下游 `Date.parse(file.modifiedAt)` 静默拿到 `undefined`。
   */
  modifiedAt: string;
  size: number;
  content: string;
}

/** One extra file inside a skill (scripts/ references/ …). */
export interface SkillExtraFileInput {
  /** Relative to `<skillsDir>/<id>/`. No absolute path, no `..`. */
  path: string;
  content: string;
}

/** Mirrors Rust `SkillInstallReport`. */
export interface SkillInstallReport {
  id: string;
  root: string;
  /** Relative paths actually written, in write order. */
  written: string[];
  /** Per-file failures — the rest were still written (non-atomic by design). */
  failed: Array<{ path: string; error: string }>;
}

export interface UserSkillOptions {
  /** Override the user skills directory (test seam). Default: Tauri default (`~/.clawdao/skills`). */
  dir?: string;
}

const TauriCommands = {
  load: 'load_user_skills',
  read: 'read_user_skill',
  install: 'install_user_skill',
  installFiles: 'install_user_skill_files',
  update: 'update_user_skill',
  delete: 'delete_user_skill',
  ensureDir: 'ensure_user_skills_dir',
} as const;

/**
 * ⭐ 后端 → 前端的**字段名适配**（只此一处）。
 *
 * Rust 的 `SkillFile` **没有** `#[serde(rename_all = "camelCase")]` ⇒
 * JSON 字段是 **`modified_at`**（snake_case）；而本模块对外暴露的是
 * `modifiedAt` ⇒ 这里统一转换，避免下游读不到（静默 `undefined`）。
 *
 * ⚠️ 兼容旧形状（`modifiedAt`）—— 老缓存 / 老 mock 仍可能是驼峰。
 */
function toUserSkillFile(raw: unknown): UserSkillFile {
  const r = (raw ?? {}) as Record<string, unknown>;
  const modified = typeof r.modified_at === 'string' ? r.modified_at : r.modifiedAt;
  return {
    id: typeof r.id === 'string' ? r.id : '',
    path: typeof r.path === 'string' ? r.path : '',
    modifiedAt: typeof modified === 'string' ? modified : '',
    size: typeof r.size === 'number' ? r.size : Number(r.size ?? 0),
    content: typeof r.content === 'string' ? r.content : '',
  };
}

export const userSkillService = {
  /**
   * List every SKILL.md under the user's skills directory.
   * Missing directory → returns `[]` (not an error) so the UI can
   * cold-start gracefully.
   */
  async listAll(options: UserSkillOptions = {}): Promise<UserSkillFile[]> {
    const result = await invoke<unknown>(TauriCommands.load, { dir: options.dir ?? null });
    if (!Array.isArray(result)) return [];
    return result.map(toUserSkillFile);
  },

  /** Read a single skill by id. Returns `null` if the file does not exist. */
  async read(id: string, options: UserSkillOptions = {}): Promise<UserSkillFile | null> {
    const result = await invoke<unknown>(TauriCommands.read, {
      id,
      dir: options.dir ?? null,
    });
    if (result == null) return null;
    return toUserSkillFile(result);
  },

  /**
   * Install (create or overwrite) a skill. The renderer is expected
   * to have produced well-formed SKILL.md content (YAML frontmatter
   * + body). The sidecar enforces id validation and creates the
   * parent directory on demand.
   */
  async install(id: string, content: string, options: UserSkillOptions = {}): Promise<UserSkillFile> {
    const result = await invoke<unknown>(TauriCommands.install, {
      id,
      content,
      dir: options.dir ?? null,
    });
    return toUserSkillFile(result);
  },

  /**
   * Install a **multi-file** skill: SKILL.md plus scripts/ references/ …
   *
   * ⚠️ Why this exists: a skill that ships scripts cannot run with only
   *   SKILL.md on disk. The previous renderer-side workaround wrote
   *   SKILL.md and told the user the rest was skipped — the skill then
   *   looked installed but broke the moment the model called it.
   *
   *   Path safety is enforced on the sidecar side (trusted boundary) *and*
   *   here; see `validate_skill_rel_path`.
   */
  async installFiles(
    id: string,
    content: string,
    files: Array<{ path: string; content: string }>,
    options: UserSkillOptions = {},
  ): Promise<SkillInstallReport> {
    return invoke<SkillInstallReport>(TauriCommands.installFiles, {
      id,
      content,
      files,
      dir: options.dir ?? null,
    });
  },

  /** Update is an alias of install — explicit verb for the "modify" intent. */
  async update(id: string, content: string, options: UserSkillOptions = {}): Promise<UserSkillFile> {
    const result = await invoke<unknown>(TauriCommands.update, {
      id,
      content,
      dir: options.dir ?? null,
    });
    return toUserSkillFile(result);
  },

  /**
   * Delete a skill by id. Returns `true` if the file was removed,
   * `false` if it did not exist (not an error).
   */
  async remove(id: string, options: UserSkillOptions = {}): Promise<boolean> {
    return invoke<boolean>(TauriCommands.delete, { id, dir: options.dir ?? null });
  },

  /**
   * Ensure the user skills directory exists. Returns the absolute path.
   * Safe to call on every app start.
   */
  async ensureDir(options: UserSkillOptions = {}): Promise<string> {
    return invoke<string>(TauriCommands.ensureDir, { dir: options.dir ?? null });
  },
};
