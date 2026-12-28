/**
 * **用户技能**（`~/.clawdao/skills`）相关命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * | 命令 | Rust 权威实现 | 说明 |
 * |---|---|---|
 * | `load_user_skills` | `commands/skills.rs:94` | 列出目录下的全部技能（两种布局） |
 * | `ensure_user_skills_dir` | `commands/skills.rs:163` | 建目录并返回绝对路径 |
 * | `read_user_skill` | `commands/skills.rs:219` | 读单个技能 |
 * | `install_user_skill` | `commands/skills.rs:257` | 写单个技能（`<id>/SKILL.md`） |
 * | `install_user_skill_files` | `commands/skills.rs:376` | 写多文件技能（SKILL.md + 附属文件） |
 * | `update_user_skill` | `commands/skills.rs:458` | `install_user_skill` 的别名 |
 * | `delete_user_skill` | `commands/skills.rs:471` | 删技能（两种布局都删） |
 *
 * ## ⭐ 为什么是**新建本模块**而不是塞进 `src/tauri-fallback.ts`
 *
 * 迁移前 `tauri-fallback.ts` 里只有 `load_user_skills` / `ensure_user_skills_dir`
 * 两条 —— 而那两条**并不是**「sidecar 自己的语义」（当时的注释就是这么写的，
 * **但那是错的**）：Rust 侧 `commands/skills.rs` **有**同名命令，
 * 而且**语义不一样**：
 *
 * | | 旧 fallback（已删） | Rust（本模块的权威） |
 * |---|---|---|
 * | 根目录 | `~/ClawDao/skills`（**用户数据根**） | `~/.clawdao/skills`（**系统配置根**） |
 * | 布局 | 只扫扁平的 `<id>.md` | 扫 `<id>/SKILL.md`（新）+ `<id>.md`（旧） |
 *
 * ⇒ 旧 fallback 的 `load_user_skills` 在浏览器形态下**读的是另一个目录**
 *   ⇒ 装进去的技能列表**永远是空的**。
 * ⇒ 而「同一族命令两套实现并存」正是 coding-standards §10 禁止的形态
 *   （两套语义 ⇒ 迟早有人调错那一份）⇒ 把 7 条**一起**搬到这个模块，
 *   旧的 fallback 副本随之删除。
 *
 * ## ⭐ 三处语义要逐字照搬（别「顺手优化」）
 *
 * 1. ⭐ **id 校验是安全边界**：`[a-z0-9_-]`、长度 1..=64、不能以 `-` 开头
 *    ⇒ 否则 `<id>` 能逃出技能目录（`../../.ssh/authorized_keys`）。
 * 2. ⭐ **附属文件的相对路径要再校验一次**（`validate_skill_rel_path`）：
 *    非绝对、无 `.` / `..` / 空段、长度 ≤ 512 —— 前端校验过**不算**安全属性。
 * 3. ⭐ **多文件安装是非原子的**：逐个文件收集失败，成功的照样算成功
 *    （回滚会连带删掉本来没问题的文件）。
 *
 * ⚠️ 目录根：Rust 是 `core::paths::clawdao_config_home()`（**固定** `~/.clawdao`）；
 *   sidecar 的 `getClawdaoConfigHome()` 额外支持 `CLAWDAO_CONFIG_HOME` 环境变量
 *   （**仅 sidecar 侧**，给测试用）⇒ 默认值与 Rust **逐字一致**。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import { expandHomeDir, getClawdaoConfigHome } from '../paths';

/** Rust `SkillFile`（**snake_case** —— 该 struct 没有 `rename_all`）。 */
export interface SkillFile {
  id: string;
  path: string;
  /** ISO 8601（本地时区，带偏移量）—— 与 Rust 的 `%Y-%m-%dT%H:%M:%S%.3f%:z` 同形。 */
  modified_at: string;
  size: number;
  content: string;
}

/** Rust `SkillExtraFile`（**snake_case** —— 该 struct 没有 `rename_all`）。 */
export interface SkillExtraFile {
  /** 相对 `<dir>/<id>/` 的路径（如 `scripts/fetch.py`）。 */
  path: string;
  content: string;
}

/** Rust `SkillFileFailure`（**snake_case** —— 该 struct 没有 `rename_all`）。 */
export interface SkillFileFailure {
  path: string;
  error: string;
}

/** Rust `SkillInstallReport`（**snake_case** —— 该 struct 没有 `rename_all`）。 */
export interface SkillInstallReport {
  id: string;
  root: string;
  /** 实际写入的相对路径（按写入顺序）。 */
  written: string[];
  /** 失败的文件（其余照样写成功 —— 非原子是**故意的**）。 */
  failed: SkillFileFailure[];
}

/** 技能目录名（Rust `default_skills_dir` = 配置根下的 `skills`）。 */
const SKILLS_SUBDIR = 'skills';

/** 规范布局里的主文件名（Rust 写死的 `SKILL.md`）。 */
const MAIN_SKILL_FILE = 'SKILL.md';

/** 技能目录（`~/.clawdao/skills`）。 */
function defaultSkillsDir(): string {
  return join(getClawdaoConfigHome(), SKILLS_SUBDIR);
}

/**
 * ⭐ Rust `format_time` 的镜像。
 *
 * Rust：`chrono::DateTime<Local>` ⇒ `%Y-%m-%dT%H:%M:%S%.3f%:z`
 *   ⇒ 形如 `2026-10-22T09:41:12.345+08:00`（**本地时区 + 毫秒 + 偏移量**）。
 */
function formatTime(date: Date): string {
  const p = (n: number, width = 2): string => String(n).padStart(width, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offset = `${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
    `T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}` +
    `.${p(date.getMilliseconds(), 3)}${offset}`
  );
}

/** ⭐ Rust `expand_home_dir` 的镜像（`~/` 与 `$HOME/` 前缀展开）。 */
function expandHome(path: string): string {
  return expandHomeDir(path);
}

/**
 * ⭐ Rust `skill_base_dir` 的镜像：空串 ⇒ 默认目录。
 */
function skillBaseDir(dir?: string | null): string {
  return dir ? expandHome(dir) : defaultSkillsDir();
}

/**
 * ⭐ Rust `validate_skill_id` 的镜像 —— **安全边界**。
 *
 * 规则：长度 1..=64；字符只能是 `[a-z0-9_-]`；不能以 `.` 或 `-` 开头。
 */
function validateSkillId(id: string): string {
  if (id.length === 0 || id.length > 64) {
    throw new Error(`Skill id length must be 1..=64, got ${id.length}`);
  }
  if (!/^[a-z0-9_-]+$/.test(id)) {
    throw new Error(`Skill id '${id}' may only contain [a-z0-9_-]`);
  }
  if (id.startsWith('.') || id.startsWith('-')) {
    throw new Error(`Skill id '${id}' must not start with '.' or '-'`);
  }
  return id;
}

/** 规范（新）布局路径：`<dir>/<id>/SKILL.md`。 */
function skillSubdirPath(dir: string, id: string): string {
  return join(dir, validateSkillId(id), MAIN_SKILL_FILE);
}

/** 旧（扁平）布局路径：`<dir>/<id>.md`。 */
function skillFlatPath(dir: string, id: string): string {
  return join(dir, `${validateSkillId(id)}.md`);
}

/**
 * ⭐ Rust `validate_skill_rel_path` 的镜像 —— **安全边界**（第二道）。
 *
 * 规则：非空 · 长度 ≤ 512 · 非绝对（含 Windows 盘符前缀）·
 *       无 `.` / `..` / 空段。
 * ⚠️ `~/evil` 是**合法**的（拼出来是 `<root>/~/evil`，仍在技能目录内）——
 *   `expand_home_dir` 只作用于 `dir` 参数，不作用于文件相对路径。
 *
 * @returns **归一化后**的路径（分隔符统一成 `/`）—— 与 Rust 一致。
 */
function validateSkillRelPath(rel: string): string {
  const trimmed = rel.trim();
  if (trimmed.length === 0) {
    throw new Error('Skill file path is empty');
  }
  if (trimmed.length > 512) {
    throw new Error(`Skill file path too long (${trimmed.length} > 512)`);
  }
  const norm = trimmed.replace(/\\/g, '/');
  if (norm.startsWith('/')) {
    throw new Error(`Skill file path must be relative: ${rel}`);
  }
  // Windows 盘符前缀（`C:/…`）—— 只判 `startsWith('/')` 会漏掉它。
  if (norm.length >= 2 && norm[1] === ':' && /[A-Za-z]/.test(norm[0])) {
    throw new Error(`Skill file path must be relative: ${rel}`);
  }
  for (const seg of norm.split('/')) {
    if (seg.length === 0) {
      throw new Error(`Skill file path has an empty segment: ${rel}`);
    }
    if (seg === '.' || seg === '..') {
      throw new Error(`Skill file path must not contain '.' or '..' segments: ${rel}`);
    }
  }
  return norm;
}

/** 读一个技能文件 ⇒ `SkillFile`；读不动就返回 `null`（Rust：`load_skill_file`）。 */
function loadSkillFile(id: string, path: string): SkillFile | null {
  try {
    const metadata = statSync(path);
    const content = readFileSync(path, 'utf-8');
    return {
      id,
      path,
      modified_at: formatTime(metadata.mtime),
      size: metadata.size,
      content,
    };
  } catch {
    return null; // Rust：`.ok()?` ⇒ 读不动就跳过
  }
}

/**
 * ⭐ 取 `args` 里的**可选目录**参数。
 *
 * ⚠️ 这里**必须**写成 `args.dir`（点号）而不是 `args[key]` ——
 *   命令参数契约守卫（`__tests__/command-arg-contract.test.ts`）靠
 *   `\bargs\.([a-zA-Z0-9_]+)` 这个模式识别「sidecar 读了哪个键」；
 *   写成计算属性 ⇒ 守卫看不见 ⇒ 会误报「前端传了 dir，sidecar 没读」。
 */
function optDir(args: Record<string, unknown>): string | null {
  const v = args.dir;
  return v === undefined || v === null ? null : String(v);
}

/** ⭐ 取 `args` 里的 `id`（Rust 侧是 `String` ⇒ 缺了就是空串）。 */
function argId(args: Record<string, unknown>): string {
  const v = args.id;
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

/** ⭐ 取 `args` 里的 `content`（Rust 侧是 `String` ⇒ 缺了就是空串）。 */
function argContent(args: Record<string, unknown>): string {
  const v = args.content;
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

/**
 * `load_user_skills` —— 列出技能目录下的全部技能。
 *
 * 两种布局都扫：`<dir>/<id>/SKILL.md`（规范）与 `<dir>/<id>.md`（旧）。
 * 同名时**子目录版胜出**（Rust 用 `by_id.insert` 覆盖 ⇒ 与遍历顺序无关）。
 * 目录不存在 ⇒ 返回 `[]`（不是错误）；存在但不是目录 ⇒ 报错。
 */
export function loadUserSkills(args: Record<string, unknown>): SkillFile[] {
  const dir = skillBaseDir(optDir(args));
  if (!existsSync(dir)) return [];
  if (!statSync(dir).isDirectory()) {
    throw new Error(`Skills path is not a directory: ${dir}`);
  }

  const byId = new Map<string, SkillFile>();
  // ⭐ 两趟：先把子目录布局全部收进来（它优先），再收扁平的
  //   —— Rust 靠 `by_id.insert` 的覆盖语义达到同样效果，这里写得更直白。
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = join(dir, entry.name, MAIN_SKILL_FILE);
    if (!existsSync(skillFile) || !statSync(skillFile).isFile()) continue;
    const skill = loadSkillFile(entry.name, skillFile);
    if (skill) byId.set(entry.name, skill);
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    const id = entry.name.slice(0, entry.name.length - 3); // 去掉 `.md`
    if (byId.has(id)) continue; // 子目录版优先
    const skill = loadSkillFile(id, join(dir, entry.name));
    if (skill) byId.set(id, skill);
  }

  // 稳定顺序：按 id 升序（Rust：`out.sort_by(|a, b| a.id.cmp(&b.id))`）。
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** `ensure_user_skills_dir` —— 建目录（不存在时）并返回绝对路径。 */
export function ensureUserSkillsDir(args: Record<string, unknown>): string {
  const dir = skillBaseDir(optDir(args));
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error(`Failed to create skills dir '${dir}': ${err instanceof Error ? err.message : String(err)}`);
  }
  return dir;
}

/**
 * `read_user_skill` —— 按 id 读一个技能；不存在返回 `null`。
 *
 * 查找顺序：`<dir>/<id>/SKILL.md` → `<dir>/<id>.md`。
 */
export function readUserSkill(args: Record<string, unknown>): SkillFile | null {
  const id = argId(args);
  const dir = skillBaseDir(optDir(args));
  const subdir = skillSubdirPath(dir, id);
  let path: string;
  if (existsSync(subdir)) {
    path = subdir;
  } else {
    const flat = skillFlatPath(dir, id);
    if (!existsSync(flat)) return null;
    path = flat;
  }
  let metadata;
  try {
    metadata = statSync(path);
  } catch (err) {
    throw new Error(`Failed to stat '${path}': ${err instanceof Error ? err.message : String(err)}`);
  }
  let content: string;
  try {
    content = readFileSync(path, 'utf-8');
  } catch (err) {
    throw new Error(`Failed to read '${path}': ${err instanceof Error ? err.message : String(err)}`);
  }
  return {
    id,
    path,
    modified_at: formatTime(metadata.mtime),
    size: metadata.size,
    content,
  };
}

/**
 * `install_user_skill` —— 写一个技能（覆盖写），返回文件元信息。
 *
 * 写的是**规范布局** `<dir>/<id>/SKILL.md`（Pi SDK 的技能发现扫的就是它）。
 */
export function installUserSkill(args: Record<string, unknown>): SkillFile {
  const id = argId(args);
  const content = argContent(args);
  if (content.length === 0) {
    throw new Error('Skill content is empty');
  }
  const dir = skillBaseDir(optDir(args));
  // ⭐ `skillSubdirPath` 内部会校验 id（非法 id ⇒ 直接报错，与 Rust 一致）。
  const path = skillSubdirPath(dir, id);
  const parent = dirname(path);
  try {
    mkdirSync(parent, { recursive: true });
  } catch (err) {
    throw new Error(`Failed to create parent dir '${parent}': ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    writeFileSync(path, content, 'utf-8');
  } catch (err) {
    throw new Error(`Failed to write '${path}': ${err instanceof Error ? err.message : String(err)}`);
  }
  let metadata;
  try {
    metadata = statSync(path);
  } catch (err) {
    throw new Error(`Failed to stat '${path}': ${err instanceof Error ? err.message : String(err)}`);
  }
  return {
    id,
    path,
    modified_at: formatTime(metadata.mtime),
    size: metadata.size,
    content,
  };
}

/**
 * `install_user_skill_files` —— 写**多文件**技能（`SKILL.md` + 附属文件）。
 *
 * ⭐ 非原子是**故意的**：部分安装好过完全不装，回滚反而会删掉本来没问题的文件。
 *   失败逐个收集后返回，让调用方精确上报。
 */
export function installUserSkillFiles(args: Record<string, unknown>): SkillInstallReport {
  const id = argId(args);
  const content = argContent(args);
  if (content.length === 0) {
    throw new Error('Skill content is empty');
  }
  const dir = skillBaseDir(optDir(args));
  // ⭐ 先校验 id（也就校验了根目录）再碰文件系统。
  const root = join(dir, validateSkillId(id));

  const written: string[] = [];
  const failed: SkillFileFailure[] = [];

  const rawFiles = Array.isArray(args.files) ? (args.files as unknown[]) : [];
  // ⭐ **先把每个路径都校验一遍**：先写 SKILL.md、之后才发现列表里有
  //   `../../evil` ⇒ 会留下一个半装好的技能。
  const validated: Array<{ rel: string; body: string }> = [];
  for (const raw of rawFiles) {
    const f = (raw ?? {}) as { path?: unknown; content?: unknown };
    const rawPath = typeof f.path === 'string' ? f.path : '';
    const body = typeof f.content === 'string' ? f.content : '';
    try {
      validated.push({ rel: validateSkillRelPath(rawPath), body });
    } catch (err) {
      failed.push({ path: rawPath, error: err instanceof Error ? err.message : String(err) });
    }
  }
  // `SKILL.md` 由 `content` 提供 ⇒ 列表里再出现一个会**悄悄覆盖**它。
  if (validated.some((f) => f.rel === MAIN_SKILL_FILE)) {
    failed.push({
      path: MAIN_SKILL_FILE,
      error: 'SKILL.md is supplied via `content`; remove it from `files`',
    });
  }

  try {
    mkdirSync(root, { recursive: true });
  } catch (err) {
    throw new Error(`Failed to create '${root}': ${err instanceof Error ? err.message : String(err)}`);
  }

  // ⭐ 先写 SKILL.md —— 它才是让技能**可被发现**的那个文件。
  const main = join(root, MAIN_SKILL_FILE);
  try {
    writeFileSync(main, content, 'utf-8');
  } catch (err) {
    throw new Error(`Failed to write '${main}': ${err instanceof Error ? err.message : String(err)}`);
  }
  written.push(MAIN_SKILL_FILE);

  for (const f of validated) {
    if (f.rel === MAIN_SKILL_FILE) continue; // 已在上面报过
    const target = join(root, f.rel);
    const parent = dirname(target);
    try {
      mkdirSync(parent, { recursive: true });
    } catch (err) {
      failed.push({ path: f.rel, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    try {
      writeFileSync(target, f.body, 'utf-8');
      written.push(f.rel);
    } catch (err) {
      failed.push({ path: f.rel, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { id, root, written, failed };
}

/** `update_user_skill` —— `install_user_skill` 的别名（保留「修改」这个动词）。 */
export function updateUserSkill(args: Record<string, unknown>): SkillFile {
  return installUserSkill(args);
}

/**
 * `delete_user_skill` —— 删一个技能（两种布局都删）。
 *
 * 文件不存在**不是错误** ⇒ 返回「有没有删掉东西」。
 */
export function deleteUserSkill(args: Record<string, unknown>): boolean {
  const id = argId(args);
  const dir = skillBaseDir(optDir(args));
  let deleted = false;
  const subdir = join(dir, validateSkillId(id));
  if (existsSync(subdir) && statSync(subdir).isDirectory()) {
    try {
      rmSync(subdir, { recursive: true, force: true });
    } catch (err) {
      throw new Error(`Failed to delete '${subdir}': ${err instanceof Error ? err.message : String(err)}`);
    }
    deleted = true;
  }
  const flat = skillFlatPath(dir, id);
  if (existsSync(flat)) {
    try {
      rmSync(flat, { force: true });
    } catch (err) {
      throw new Error(`Failed to delete '${flat}': ${err instanceof Error ? err.message : String(err)}`);
    }
    deleted = true;
  }
  return deleted;
}
