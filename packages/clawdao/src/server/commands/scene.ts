/**
 * `scene_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/scene.rs`
 *
 * | 命令 | Rust | sidecar |
 * |---|---|---|
 * | `scene_create` | `input: CreateSceneInput` → `SceneResponse` | 同 |
 * | `scene_get` | `id: String` → `SceneResponse` | 同 |
 * | `scene_list` | → `Vec<SceneResponse>`（`created_at DESC`） | 同 |
 * | `scene_update` | `input: UpdateSceneInput` → `SceneResponse` | 同 |
 * | `scene_delete` | `id: String` → `()`（**两个守卫**） | 同 |
 *
 * ⭐ `sceneGallery` 在**数据库里是 JSON 字符串**、在**接口上是 JSON 值** ——
 *   Rust 侧存 `Value::to_string()`、读时 `serde_json::from_str`（空串 ⇒ `None`）。
 *   ⇒ 这里用 `JSON.stringify` / `JSON.parse`，**空串 ⇒ `null`**（逐字对齐）。
 *
 * ⭐⭐ `scene_delete` 的**两个守卫**（照搬 Rust `delete_scene`）：
 *   1. **不能删最后一个场景** ⇒ `Cannot delete the only remaining scene`
 *   2. **不能删被某个 stage 当作 active_scene_id 的场景**
 *      ⇒ `Cannot delete a scene that is currently active in a stage`
 *   ⭐ 这两条是**数据完整性**约束 —— 丢了就只剩「空舞台」这种坏状态。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/** Rust `CreateSceneInput` 的逐字镜像（camelCase）。 */
export interface CreateSceneInput {
  name?: string | null;
  background?: string | null;
  lighting?: string | null;
  sceneGallery?: unknown;
  activeSceneItemId?: string | null;
}

/** Rust `UpdateSceneInput` 的逐字镜像（camelCase）。 */
export interface UpdateSceneInput {
  id: string;
  name?: string | null;
  background?: string | null;
  lighting?: string | null;
  sceneGallery?: unknown;
  activeSceneItemId?: string | null;
}

/** Rust `SceneResponse` 的逐字镜像（camelCase）。 */
export interface SceneResponse {
  id: string;
  name: string | null;
  background: string | null;
  lighting: string | null;
  sceneGallery: unknown;
  activeSceneItemId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 数据库行（snake_case，`scene_gallery` 是 JSON 字符串）。 */
interface SceneRow {
  id: string;
  name: string | null;
  background: string | null;
  lighting: string | null;
  scene_gallery: string | null;
  active_scene_item_id: string | null;
  created_at: string;
  updated_at: string;
}

function nullable(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function now(): string {
  return nowRfc3339();
}

/**
 * JSON 值 → 存库字符串。
 *
 * ⭐ Rust：`input.scene_gallery.map(|v| v.to_string())`
 *   —— `None` ⇒ `None`；`Some(v)` ⇒ 紧凑 JSON 字符串。
 *   ⭐ `undefined` 与 `null` **不等价**：`null` 是「显式没有」，`undefined` 是「没给」。
 *   Rust 的 `Option<Value>`：前端传 `null` ⇒ serde 解析成 `None` ⇒ 存 NULL；
 *   传 `undefined` ⇒ 字段缺省 ⇒ 也是 `None` ⇒ 存 NULL。⇒ 两者都存 NULL ✓。
 */
function galleryToDb(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** 存库字符串 → JSON 值（空串 ⇒ `null`，与 Rust 的 `parse_opt` 一致）。 */
function galleryFromDb(raw: string | null): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toResponse(row: SceneRow): SceneResponse {
  return {
    id: row.id,
    name: row.name,
    background: row.background,
    lighting: row.lighting,
    sceneGallery: galleryFromDb(row.scene_gallery),
    activeSceneItemId: row.active_scene_item_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** `scene_create` —— 插入一个场景。 */
export function sceneCreate(args: Record<string, unknown>): SceneResponse {
  const input = (args.input ?? {}) as CreateSceneInput;
  const id = randomUUID();
  const ts = now();
  const gallery = galleryToDb(input.sceneGallery);
  getMainDb()
    .prepare(
      `INSERT INTO scenes
         (id, name, background, lighting, scene_gallery, active_scene_item_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      nullable(input.name),
      nullable(input.background),
      nullable(input.lighting),
      gallery,
      nullable(input.activeSceneItemId),
      ts,
      ts,
    );

  return {
    id,
    name: nullable(input.name),
    background: nullable(input.background),
    lighting: nullable(input.lighting),
    sceneGallery: galleryFromDb(gallery),
    activeSceneItemId: nullable(input.activeSceneItemId),
    createdAt: ts,
    updatedAt: ts,
  };
}

/** `scene_get` —— 按 id 取一个（找不到 ⇒ 报错，与 Rust 一致）。 */
export function sceneGet(args: Record<string, unknown>): SceneResponse {
  const id = String(args.id ?? '');
  const row = getMainDb()
    .prepare(
      `SELECT id, name, background, lighting, scene_gallery, active_scene_item_id,
              created_at, updated_at
         FROM scenes WHERE id = ?`,
    )
    .get(id) as unknown as SceneRow | undefined;
  if (!row) throw new Error('Scene not found');
  return toResponse(row);
}

/** `scene_list` —— 全部场景（`created_at DESC`）。 */
export function sceneList(): SceneResponse[] {
  const rows = getMainDb()
    .prepare(
      `SELECT id, name, background, lighting, scene_gallery, active_scene_item_id,
              created_at, updated_at
         FROM scenes ORDER BY created_at DESC`,
    )
    .all() as unknown as SceneRow[];
  return rows.map(toResponse);
}

/** `scene_update` —— 改一个（找不到 ⇒ 报错，与 Rust 一致）。 */
export function sceneUpdate(args: Record<string, unknown>): SceneResponse {
  const input = (args.input ?? {}) as UpdateSceneInput;
  const id = String(input.id ?? '');
  const db = getMainDb();

  const existing = db
    .prepare(
      `SELECT id, name, background, lighting, scene_gallery, active_scene_item_id,
              created_at, updated_at
         FROM scenes WHERE id = ?`,
    )
    .get(id) as unknown as SceneRow | undefined;
  if (!existing) throw new Error('Scene not found');

  const ts = now();
  // ⭐ Rust 的 `.or(existing.x)` 语义：没给就保留旧值。
  const name = input.name === undefined || input.name === null ? existing.name : input.name;
  const background =
    input.background === undefined || input.background === null
      ? existing.background
      : input.background;
  const lighting =
    input.lighting === undefined || input.lighting === null
      ? existing.lighting
      : input.lighting;
  const activeSceneItemId =
    input.activeSceneItemId === undefined || input.activeSceneItemId === null
      ? existing.active_scene_item_id
      : input.activeSceneItemId;
  // ⭐ `scene_gallery` 的 Rust 写法是 `scene_gallery_str.or(existing.scene_gallery)`
  //   —— 而 `scene_gallery_str` 是 `input.scene_gallery.map(to_string)`：
  //   **没给 gallery ⇒ None ⇒ 保留旧值**（但「传 null」也是 None ⇒ 也保留旧值）。
  const gallery =
    input.sceneGallery === undefined || input.sceneGallery === null
      ? existing.scene_gallery
      : galleryToDb(input.sceneGallery);

  db.prepare(
    `UPDATE scenes SET
       name = ?, background = ?, lighting = ?,
       scene_gallery = ?, active_scene_item_id = ?,
       updated_at = ?
     WHERE id = ?`,
  ).run(name, background, lighting, gallery, activeSceneItemId, ts, id);

  return {
    id,
    name: nullable(name),
    background: nullable(background),
    lighting: nullable(lighting),
    sceneGallery: galleryFromDb(gallery),
    activeSceneItemId: nullable(activeSceneItemId),
    createdAt: existing.created_at,
    updatedAt: ts,
  };
}

/** `scene_delete` —— 删一个（**两个守卫**，照搬 Rust）。 */
export function sceneDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const db = getMainDb();

  // 守卫 1：不能删最后一个场景
  const count = db.prepare('SELECT COUNT(*) AS n FROM scenes').get() as { n: number };
  if (Number(count?.n ?? 0) <= 1) {
    throw new Error('Cannot delete the only remaining scene');
  }

  // 守卫 2：不能删被 stage 当作 active_scene_id 的场景
  const refs = db
    .prepare('SELECT COUNT(*) AS n FROM stages WHERE active_scene_id = ?')
    .get(id) as { n: number };
  if (Number(refs?.n ?? 0) > 0) {
    throw new Error('Cannot delete a scene that is currently active in a stage');
  }

  db.prepare('DELETE FROM scenes WHERE id = ?').run(id);
}
