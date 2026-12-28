/**
 * Plan 24 — ProjectMeta service (TS wrapper over Rust commands)
 *
 * Bridges the renderer to the Tauri commands `read_project_meta`,
 * `write_project_meta`, `project_meta_exists` in
 * `apps/desktop/src-tauri/src/commands/project_meta.rs`.
 *
 * The Rust `ProjectMeta` struct carries every field (including
 * `ports`/`protocol`/`name`), so reads and writes round-trip losslessly —
 * no renderer-side raw-JSON patching. Writes merge on the Rust side:
 * omitting `ports`/`protocol` preserves previously persisted values.
 *
 * All errors are swallowed and downgraded to `{ status: 'absent' }` —
 * ProjectCard renders the "metadata unavailable" UI on any failure,
 * matching the plan 23 decision of "no toast / no undo".
 */

import { invoke } from '@/services/tauri';
import type { ProjectMeta, ReadResult } from '../types';

/** Read .clawdao/project.json. Never throws. */
export async function readProjectMeta(rootPath: string): Promise<ReadResult> {
  if (!rootPath) return { status: 'absent' };
  try {
    const result = await invoke<ProjectMeta | null>('read_project_meta', {
      projectRoot: rootPath,
    });
    if (!result) return { status: 'absent' };
    return { status: 'ok', meta: result };
  } catch (err) {
    // ponytail: log at warn, do not surface — ProjectCard absorbs absence.
    console.warn('[projectMeta] read failed for', rootPath, err);
    return { status: 'absent' };
  }
}

/** Write .clawdao/project.json. Never throws — caller decides fall-through. */
export async function writeProjectMeta(
  rootPath: string,
  partial: Partial<ProjectMeta>,
): Promise<boolean> {
  if (!rootPath) return false;
  try {
    const meta: ProjectMeta = {
      schemaVersion: 1,
      name: partial.name,
      description: partial.description ?? '',
      tags: partial.tags ?? [],
      author: partial.author,
      version: partial.version ?? '1.0.0',
      kind: partial.kind ?? 'unknown',
      minClawdaoVersion: partial.minClawdaoVersion,
      ports: partial.ports,
      protocol: partial.protocol,
      sourceManifests: partial.sourceManifests ?? [],
      generatedAt: new Date().toISOString(),
      generatorVersion: '1.0.30-pi',
    };
    // Rust write merges with the existing file: fields left undefined here
    // (ports / protocol / name) preserve previously persisted values.
    await invoke('write_project_meta', { projectRoot: rootPath, meta });
    return true;
  } catch (err) {
    console.warn('[projectMeta] write failed for', rootPath, err);
    return false;
  }
}

/** Lightweight existence probe — used by backfill to skip known-populated projects. */
export async function projectMetaExists(rootPath: string): Promise<boolean> {
  if (!rootPath) return false;
  try {
    return await invoke<boolean>('project_meta_exists', { projectRoot: rootPath });
  } catch (err) {
    console.warn('[projectMeta] exists probe failed for', rootPath, err);
    return false;
  }
}
