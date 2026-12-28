/**
 * `project_meta_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/project_meta.rs`（plan 24）
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `read_project_meta` | 读 `<projectRoot>/.clawdao/project.json`（**不存在 ⇒ null**，不是错误） |
 * | `write_project_meta` | 写（**原子**：`.tmp` + rename；**合并写**：没带的字段保留旧值） |
 * | `project_meta_exists` | 文件在不在 |
 *
 * ## ⭐ 三处语义要照搬
 *
 * 1. **schema 版本不认识 ⇒ 当作「没有」**（返回 `null`）⇒ 渲染层降级，
 *    而不是崩。（注释里写明「defer graceful schema-upgrade mapping to a later plan」）
 * 2. **合并写**：调用方常只传部分字段（只改 description）⇒
 *    `ports` / `protocol` / `name` 没带就**保留旧值** ⇒
 *    一次无关的更新**不会把能力声明冲掉**。
 * 3. **原子写**：先写 `.json.tmp` 再 `rename` ⇒ 不会写到一半。
 *
 * ⭐ `ProjectMeta` 带 `rename_all = "camelCase"` ⇒ 接口字段是驼峰；
 *   且可选字段是 `skip_serializing_if = "Option::is_none"` ⇒ **为 None 时不出现**在 JSON 里。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

const META_DIR = '.clawdao';
const META_FILE = 'project.json';
const CURRENT_SCHEMA_VERSION = 1;

/** Rust `ProjectManifestInfo`（camelCase）。 */
export interface ProjectManifestInfo {
  relPath: string;
  rawVersion?: string;
  rawAuthor?: string;
}

/** Rust `ProjectMeta`（camelCase）。 */
export interface ProjectMeta {
  schemaVersion: number;
  name?: string;
  description: string;
  tags: string[];
  author?: string;
  version: string;
  kind: string;
  minClawdaoVersion?: string;
  ports?: Record<string, number>;
  protocol?: unknown;
  sourceManifests: ProjectManifestInfo[];
  generatedAt: string;
  generatorVersion: string;
}

function metaPath(projectRoot: string): string {
  if (!projectRoot) throw new Error('project_root is empty');
  return join(projectRoot, META_DIR, META_FILE);
}

/** Rust `ProjectManifestInfo` 的序列化形状（None 字段**不出现**）。 */
function toManifestInfo(m: ProjectManifestInfo): Record<string, unknown> {
  const out: Record<string, unknown> = { relPath: m.relPath };
  if (m.rawVersion !== undefined && m.rawVersion !== null) out.rawVersion = m.rawVersion;
  if (m.rawAuthor !== undefined && m.rawAuthor !== null) out.rawAuthor = m.rawAuthor;
  return out;
}

/** Rust `ProjectMeta` 的序列化形状（None 字段**不出现**）。 */
function serializeMeta(meta: ProjectMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schemaVersion: meta.schemaVersion,
    description: meta.description,
    tags: meta.tags ?? [],
    version: meta.version,
    kind: meta.kind,
    sourceManifests: (meta.sourceManifests ?? []).map(toManifestInfo),
    generatedAt: meta.generatedAt,
    generatorVersion: meta.generatorVersion,
  };
  if (meta.name !== undefined && meta.name !== null) out.name = meta.name;
  if (meta.author !== undefined && meta.author !== null) out.author = meta.author;
  if (meta.minClawdaoVersion !== undefined && meta.minClawdaoVersion !== null) {
    out.minClawdaoVersion = meta.minClawdaoVersion;
  }
  if (meta.ports !== undefined && meta.ports !== null) out.ports = meta.ports;
  if (meta.protocol !== undefined && meta.protocol !== null) out.protocol = meta.protocol;
  return out;
}

/**
 * `read_project_meta` —— 读项目元数据。
 *
 * @returns 文件不存在 / schema 版本不认识 ⇒ `null`；JSON 坏了 ⇒ 报错。
 */
export function readProjectMeta(args: Record<string, unknown>): ProjectMeta | null {
  const path = metaPath(String(args.projectRoot ?? ''));
  if (!existsSync(path)) return null;

  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (err) {
    throw new Error(`read project_meta '${path}': ${err instanceof Error ? err.message : String(err)}`);
  }

  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `project_meta '${path}' is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const schemaVersion = Number(value.schemaVersion ?? 0);
  if (schemaVersion !== CURRENT_SCHEMA_VERSION) {
    // ⭐ 不认识的版本 ⇒ 当作「没有」（渲染层降级，不崩）。
    return null;
  }
  return value as unknown as ProjectMeta;
}

/**
 * `write_project_meta` —— 写项目元数据（**合并写** + **原子**）。
 */
export function writeProjectMeta(args: Record<string, unknown>): void {
  const root = String(args.projectRoot ?? '');
  const meta = args.meta as ProjectMeta | undefined;
  if (!meta || typeof meta !== 'object') throw new Error('missing field meta');

  const finalPath = metaPath(root);
  const parent = resolve(finalPath, '..');
  try {
    mkdirSync(parent, { recursive: true });
  } catch (err) {
    throw new Error(`create '${parent}': ${err instanceof Error ? err.message : String(err)}`);
  }

  // ⭐ 防御：版本不对就直接拒（别写出一份别人读不了的）。
  if (Number(meta.schemaVersion) !== CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `schemaVersion must be ${CURRENT_SCHEMA_VERSION} (got ${Number(meta.schemaVersion)})`,
    );
  }

  // ⭐ 合并写：没带的字段保留旧值（一次无关更新不该冲掉能力声明）。
  const merged: ProjectMeta = { ...meta };
  let existing: Record<string, unknown> | null = null;
  try {
    existing = JSON.parse(readFileSync(finalPath, 'utf-8')) as Record<string, unknown>;
  } catch {
    existing = null;
  }
  if (existing && typeof existing === 'object') {
    if (merged.ports === undefined || merged.ports === null) {
      const ports = existing.ports;
      if (ports && typeof ports === 'object' && !Array.isArray(ports)) {
        const preserved: Record<string, number> = {};
        for (const [k, v] of Object.entries(ports as Record<string, unknown>)) {
          const n = Number(v);
          if (Number.isFinite(n)) preserved[k] = n;
        }
        if (Object.keys(preserved).length > 0) merged.ports = preserved;
      }
    }
    if (merged.protocol === undefined || merged.protocol === null) {
      if (existing.protocol !== undefined && existing.protocol !== null) {
        merged.protocol = existing.protocol;
      }
    }
    if (merged.name === undefined || merged.name === null) {
      if (typeof existing.name === 'string') merged.name = existing.name;
    }
  }

  const serialized = `${JSON.stringify(serializeMeta(merged), null, 2)}\n`;
  const tmpPath = finalPath.replace(/\.json$/, '.json.tmp');
  try {
    writeFileSync(tmpPath, serialized, 'utf-8');
  } catch (err) {
    throw new Error(`write '${tmpPath}': ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    renameSync(tmpPath, finalPath);
  } catch (err) {
    throw new Error(
      `rename '${tmpPath}' -> '${finalPath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** `project_meta_exists` —— 元数据文件在不在。 */
export function projectMetaExists(args: Record<string, unknown>): boolean {
  const path = metaPath(String(args.projectRoot ?? ''));
  try {
    return statSync(path).isFile();
  } catch {
    return existsSync(path);
  }
}
