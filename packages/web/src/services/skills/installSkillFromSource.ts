/**
 * installSkillFromSource.ts —— 「安装技能」的**编排层**（三类来源 → 一份落盘）。
 *
 * ## 三类来源，一个落盘出口
 *
 * | 来源 | 怎么拿到文件 | 落盘 |
 * |---|---|---|
 * | 本地文件夹 | `list_directory` + `read_text_file`（gateway 托管命令，浏览器形态同样可用） | ↓ |
 * | `.zip` 技能包 | `read_file_binary` 读字节 → 渲染层解压（`skillZipReader`） | ↓ |
 * | Git 仓库 / 直链 URL | **复用** `install_remote_app`（sidecar 已实现 git clone + 源码包下载 + 解压）下载到临时目录 → 读文件 → 删临时目录 | ↓ |
 * | | | `installSkillAsset()`（`services/marketplace/`，fix-47 收拢的**唯一**一份「写盘 + 刷新注册表」） |
 *
 * ⭐ **单一机制**（coding-standards §10）：
 *   · 写盘与刷新注册表**只有** `installSkillAsset`（它内部走
 *     `userSkillService.installFiles` + `skillService.refreshUserSkills`）。
 *     本文件**不**自己调 `write_text_file`，也**不**自己发明刷新逻辑。
 *   · 「Git / URL 下载」**只有** `install_remote_app`（Rust `marketplace_install.rs`
 *     与 sidecar 同契约的那一份）。agent 侧还有一个工具 `install_skill`
 *     （系统技能 `install-skill`），但它是**给模型**用的 tool，渲染层没有
 *     任何通道能调它（sidecar 的 registry 里没有对应命令）⇒ 这里不造第二条
 *     「下载仓库」的链路，直接复用现有的下载命令。
 *
 * ## 为什么 URL 要「先下到临时目录再读再删」
 *
 * `install_remote_app` 只接受「目标目录」（拒绝非空目录），且它下载出来的
 * 是**仓库原样**（可能带 `.git`、可能与技能根差一层外壳目录）。
 * ⇒ 先落在 `<用户技能目录>/.skill-install-tmp-*`（与目标同级 ⇒ 同一块盘，
 *   不跨设备）、把文件读进内存、定位技能根，再走同一个 `installSkillAsset`
 *   落到最终 `<id>/`，最后 `remove_directory` 清掉临时目录。
 *   这样「装了半个仓库」不会残留在技能目录里被当成一个技能。
 */

import { invoke } from '../tauri';
import { joinDirectoryPath } from '../fs/pathUtils';
import { installSkillAsset, type InstallSkillResult } from '../marketplace/installSkillAsset';
import { userSkillService } from './userSkillService';
import { readFileBytes, readSkillFilesFromFolder } from './skillSourceReader';
import { readZipTextFiles, type InflateRaw } from './skillZipReader';
import {
  SKILL_MAIN_FILE,
  hasMainSkillFile,
  looksLikeTextFile,
  normalizeSkillId,
  pickSkillRoot,
  readSkillMeta,
  relativeToRoot,
  sanitizeSkillFiles,
  type SkillInstallPrepared,
  type SkillSourceFile,
} from './skillInstallPlan';

/** 三类来源（UI 的 Tab 与它一一对应）。 */
export type SkillInstallSourceKind = 'folder' | 'zip' | 'url';

/** `install_remote_app` 的返回形状（Rust / sidecar 都是 camelCase）。 */
export interface InstallRemoteResult {
  ok: boolean;
  path?: string;
  method?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  manualDownloadUrl?: string | null;
}

/** 可注入的依赖（全部有生产默认值 —— 测试只覆盖需要覆盖的那几条）。 */
export interface SkillInstallDeps {
  readFolder?: typeof readSkillFilesFromFolder;
  readBytes?: typeof readFileBytes;
  readZip?: typeof readZipTextFiles;
  invoke?: typeof invoke;
  ensureSkillsDir?: () => Promise<string>;
  listInstalledIds?: () => Promise<string[]>;
  installAsset?: typeof installSkillAsset;
  inflate?: InflateRaw;
}

/** 取路径的最后一段（`C:\a\b.zip` → `b.zip`）。 */
export function baseNameOf(path: string): string {
  const trimmed = (path ?? '').replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/** 去掉扩展名（`b.zip` → `b`）。 */
export function stripExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(0, idx) : name;
}

/**
 * 把「相对来源根的文件清单」收敛成一份可安装的技能。
 *
 * 这一步是**所有来源的公共收敛点** —— 技能根定位 / 路径归一 / frontmatter 读取
 * 都在这里，所以三条来源的行为必然一致（不会出现「zip 能装、文件夹装不了」）。
 */
export function buildPrepared(
  files: SkillSourceFile[],
  skipped: string[],
  fallbackName: string,
): SkillInstallPrepared {
  const root = pickSkillRoot(files.map((f) => f.path));
  if (root === null) {
    throw new Error('里面找不到 SKILL.md —— 这不是一个技能文件夹 / 技能包');
  }

  const underRoot: SkillSourceFile[] = [];
  for (const file of files) {
    const rel = relativeToRoot(file.path, root);
    if (rel) underRoot.push({ path: rel, content: file.content });
  }

  const sanitized = sanitizeSkillFiles(underRoot);
  if (!hasMainSkillFile(sanitized.files)) {
    throw new Error('SKILL.md 是空的（技能正文不能为空）');
  }

  const main = sanitized.files.find((f) => f.path === SKILL_MAIN_FILE)!;
  const meta = readSkillMeta(main.content, fallbackName || 'skill');
  const suggestedId = normalizeSkillId(meta.name || fallbackName || 'skill', fallbackName || 'skill');

  return {
    files: sanitized.files,
    name: meta.name,
    description: meta.description,
    suggestedId,
    skipped: [
      ...skipped,
      ...sanitized.rejected.map((p) => `${p}（路径不合法，已跳过）`),
    ],
    rootHint: root,
  };
}

/** ① 本地文件夹 → 技能。 */
export async function prepareSkillFromFolder(
  folderPath: string,
  deps: SkillInstallDeps = {},
  fallbackName?: string,
): Promise<SkillInstallPrepared> {
  const readFolder = deps.readFolder ?? readSkillFilesFromFolder;
  if (!folderPath) throw new Error('请先选择一个文件夹');
  const { files, skipped } = await readFolder(folderPath);
  return buildPrepared(files, skipped, fallbackName || baseNameOf(folderPath) || 'skill');
}

/** ② `.zip` 技能包 → 技能。 */
export async function prepareSkillFromZip(
  zipPath: string,
  deps: SkillInstallDeps = {},
): Promise<SkillInstallPrepared> {
  const readBytes = deps.readBytes ?? readFileBytes;
  const readZip = deps.readZip ?? readZipTextFiles;
  if (!zipPath) throw new Error('请先选择一个 .zip 技能包');
  if (!/\.zip$/i.test(zipPath)) throw new Error('只支持 .zip 技能包');

  const bytes = await readBytes(zipPath);
  const { files, skipped } = await readZip(bytes, {
    inflate: deps.inflate,
    filter: (entry) => looksLikeTextFile(entry.name),
  });
  if (files.length === 0) throw new Error('压缩包里没有可用的文本文件（是不是加密包？）');
  return buildPrepared(files, skipped, stripExtension(baseNameOf(zipPath)) || 'skill');
}

/**
 * ③ Git 仓库 / 直链 URL → 技能（复用 `install_remote_app` 的下载能力）。
 *
 * ⚠️ 临时目录落在**用户技能目录之下**（名字以 `.` 开头）：
 *   · 与最终目标同盘（避免跨设备复制失败）；
 *   · `.` 前缀 + 成功/失败都删（`finally`）⇒ 不会在技能列表里露出来；
 *   · 万一是 git clone 失败留下的空目录，也在 `finally` 里被删掉。
 */
export async function prepareSkillFromUrl(
  url: string,
  deps: SkillInstallDeps = {},
): Promise<SkillInstallPrepared> {
  const call = deps.invoke ?? invoke;
  const ensureSkillsDir = deps.ensureSkillsDir ?? (() => userSkillService.ensureDir());
  const trimmed = (url ?? '').trim();
  if (!trimmed) throw new Error('请先填写 Git 仓库或 SKILL.md 的地址');
  if (!/^https?:\/\//i.test(trimmed)) throw new Error('地址必须以 http:// 或 https:// 开头');

  const skillsRoot = await ensureSkillsDir();
  const tmpName = `.skill-install-tmp-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  const tmpDir = joinDirectoryPath(skillsRoot, tmpName);

  // ⚠️ try 从**调用下载命令**就开始了（不是在拿到 ok 之后）——
  //   git clone / 解压都是“可能写一半就失败”的操作，失败时目录里可能
  //   已经躺着半个仓库 ⇒ 必须同样进 `finally` 清掉。
  try {
    const result = await call<InstallRemoteResult>('install_remote_app', {
      args: { url: trimmed, targetDir: tmpDir },
    });

    if (!result || result.ok !== true) {
      const detail = result?.errorMessage || '下载失败（没有拿到地址内容）';
      const manual = result?.manualDownloadUrl;
      throw new Error(manual && manual !== trimmed ? `${detail}（可手动下载：${manual}）` : detail);
    }

    const remoteName = stripExtension(baseNameOf(trimmed.replace(/[\\/]+$/, ''))).replace(
      /\.git$/i,
      '',
    );
    return await prepareSkillFromFolder(tmpDir, deps, remoteName || 'skill');
  } finally {
    try {
      await call('remove_directory', { path: tmpDir });
    } catch (err) {
      // 临时目录删不掉不该让安装失败（技能已经读到内存里了），但要留痕。
      console.warn('[installSkillFromSource] 清理临时目录失败:', tmpDir, err);
    }
  }
}

/** 统一入口：按来源类型准备技能。 */
export async function prepareSkillFromSource(
  kind: SkillInstallSourceKind,
  input: string,
  deps: SkillInstallDeps = {},
): Promise<SkillInstallPrepared> {
  if (kind === 'folder') return prepareSkillFromFolder(input, deps);
  if (kind === 'zip') return prepareSkillFromZip(input, deps);
  return prepareSkillFromUrl(input, deps);
}

/** 已安装技能的 id 清单（冲突判定的事实来源 = 磁盘上真实存在的 id）。 */
export async function listInstalledSkillIds(deps: SkillInstallDeps = {}): Promise<string[]> {
  if (deps.listInstalledIds) return deps.listInstalledIds();
  const files = await userSkillService.listAll();
  return files.map((f) => f.id);
}

/** 目标 id 是否已经被占用（同名冲突）。 */
export async function isSkillIdTaken(
  id: string,
  deps: SkillInstallDeps = {},
): Promise<boolean> {
  if (!id) return false;
  const ids = await listInstalledSkillIds(deps);
  return ids.includes(id);
}

/**
 * 真正落盘 —— 走 `installSkillAsset`（写盘 + 刷新技能注册表，唯一一份实现）。
 *
 * ⚠️ 这个函数**不判冲突**：覆盖与否是用户的决定（UI 必须先问过），
 *   这里只管「按给定 id 写下去」。
 */
export async function commitSkillInstall(
  prepared: SkillInstallPrepared,
  id: string,
  deps: SkillInstallDeps = {},
): Promise<InstallSkillResult> {
  const installAsset = deps.installAsset ?? installSkillAsset;
  return installAsset({
    id,
    name: prepared.name || id,
    description: prepared.description,
    trigger: '',
    permissions: [],
    files: prepared.files,
  });
}

/** 展示用：把选择的源拼成一句人话（不参与任何 IO）。 */
export function describeSource(kind: SkillInstallSourceKind, input: string): string {
  if (!input) return '未选择来源';
  if (kind === 'folder') return `文件夹：${input}`;
  if (kind === 'zip') return `技能包：${baseNameOf(input)}`;
  return `地址：${input}`;
}
