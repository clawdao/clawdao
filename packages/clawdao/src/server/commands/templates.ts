/**
 * **员工模板文件**相关命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * | 命令 | Rust | 说明 |
 * |---|---|---|
 * | `employee_template_write` | `commands/employee_template.rs` | 写模板到 `~/.clawdao/employee-templates/<fileName>` |
 * | `employee_template_read` | 同上 | 读一个模板（**入参是完整 path**） |
 * | `local_template_list` | `commands/local_template.rs` | 列出目录下的 `*.yaml` / `*.yml` |
 *
 * ## ⭐ 路径防护必须逐字照搬
 *
 * Rust 侧用 `path_guard` 兜底，写之前先过 `resolve_template_path`：
 * - 文件名**不能为空**
 * - 文件名**不能含** `/`、`\`、`..`
 * - 解析后的路径**必须仍在**模板目录内
 *
 * ⇒ 这里是**唯一的写入口** ⇒ 护栏漏了就是**任意文件写** ⇒ 逐条照搬。
 *
 * ⭐ `local_template_list` 的 `TemplateMeta` **没有** `rename_all`
 *   ⇒ 字段是 **snake_case**（`modified_at_ms`）—— 与别的族不同，别顺手改成驼峰。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { basename, join, resolve, sep } from 'path';

import { getClawdaoConfigHome } from '../paths';

/** 模板目录名（与 Rust 侧 `TEMPLATE_SUBDIR` 一致）。 */
const TEMPLATE_SUBDIR = 'employee-templates';

/** Rust `TemplateMeta`（**snake_case** —— 该 struct 没有 rename_all）。 */
export interface TemplateMeta {
  name: string;
  path: string;
  size: number;
  modified_at_ms: number;
}

/** 模板目录（`~/.clawdao/employee-templates`）。 */
export function templatesDir(): string {
  return join(getClawdaoConfigHome(), TEMPLATE_SUBDIR);
}

/**
 * ⭐ Rust `resolve_template_path` 的逐字镜像。
 *
 * 拒绝：空名、含 `/` `\` `..` 的名字、解析后逃出模板目录的路径。
 */
export function resolveTemplatePath(fileName: string): string {
  if (fileName.length === 0) {
    throw new Error('fileName must not be empty');
  }
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    throw new Error(`invalid fileName: ${JSON.stringify(fileName)}`);
  }
  const dir = templatesDir();
  const candidate = resolve(dir, fileName);
  // ⭐ 目录可能还不存在 ⇒ 用 `resolve` 后的目录做前缀比较（不 canonicalize）。
  //
  // ⚠️⚠️ **分隔符必须用 `sep`，不能写死 '/'**（2026-10-22 实测踩到）：
  //   Windows 上 `dir` / `candidate` 都是**反斜杠**（`C:\...\demo.md`），
  //   而 `dir + '/'` 是**正斜杠** ⇒ `startsWith` **恒为 false**
  //   ⇒ 这道「防目录穿越」的检查**反而把每一个合法路径都判成越界**
  //   ⇒ **员工模板功能在 Windows 上 100% 不可用**（实测：
  //   `employee_template_write` / `employee_template_read` 全部抛
  //   "resolved path escapes template dir"）。
  //   macOS / Linux 上 `sep === '/'` ⇒ 恰好没事 ⇒ **只在 Windows 上炸**。
  const resolvedDir = resolve(dir);
  if (!candidate.startsWith(resolvedDir + sep) && candidate !== resolvedDir) {
    throw new Error(`resolved path escapes template dir: ${candidate}`);
  }
  return candidate;
}

/**
 * `employee_template_write` —— 写一个模板，返回写入的绝对路径。
 */
export function employeeTemplateWrite(args: Record<string, unknown>): string {
  const fileName = String(args.fileName ?? args.file_name ?? '');
  const contents = String(args.contents ?? '');

  const dir = templatesDir();
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error(`create '${dir}': ${err instanceof Error ? err.message : String(err)}`);
  }

  const path = resolveTemplatePath(fileName);
  try {
    writeFileSync(path, contents, 'utf-8');
  } catch (err) {
    throw new Error(`write ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return path;
}

/**
 * `employee_template_read` —— 读一个模板（**入参是完整 path**）。
 *
 * ⭐ Rust 侧：`canonicalize_and_check`（要求文件存在）+ 必须在模板目录内。
 */
export function employeeTemplateRead(args: Record<string, unknown>): string {
  const raw = String(args.path ?? '');
  const path = resolve(raw);
  const dir = resolve(templatesDir());
  // ⚠️ 分隔符必须用 `sep`（Windows 上是反斜杠）—— 理由同 `resolveTemplatePath`。
  if (!path.startsWith(dir + sep)) {
    throw new Error(`resolved path escapes template dir: ${path}`);
  }
  if (!existsSync(path)) {
    throw new Error(`path_guard rejected ${JSON.stringify(raw)}: 文件不存在`);
  }
  try {
    return readFileSync(path, 'utf-8');
  } catch (err) {
    throw new Error(`read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * `local_template_list` —— 列出模板目录下的 `*.yaml` / `*.yml`（**新的在前**）。
 */
export function localTemplateList(): TemplateMeta[] {
  const dir = templatesDir();
  if (!existsSync(dir)) return [];
  const out: TemplateMeta[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : String(err));
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue; // 读不到元信息 ⇒ 跳过（与 Rust 的 `Err(_) => continue` 一致）
    }
    if (!st.isFile()) continue;
    const ext = entry.includes('.') ? entry.slice(entry.lastIndexOf('.') + 1) : '';
    if (ext !== 'yaml' && ext !== 'yml') continue;
    out.push({
      name: basename(entry),
      path,
      size: st.size,
      modified_at_ms: Math.floor(st.mtimeMs),
    });
  }
  // ⭐ 新的在前（Rust：`sort_by(|a, b| b.modified_at_ms.cmp(&a.modified_at_ms))`）
  out.sort((a, b) => b.modified_at_ms - a.modified_at_ms);
  return out;
}
