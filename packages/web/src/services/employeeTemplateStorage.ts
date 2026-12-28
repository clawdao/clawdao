/**
 * Plan 052 §1.2 — Local template storage service.
 *
 * Thin TS wrapper around the `local_template_list` Tauri command
 * (apps/desktop/src-tauri/src/commands/local_template.rs).
 *
 * v1.0.34: `local_template_delete` removed — Settings → TemplatesTab
 * (the only consumer of the file list / delete pair) was deleted in
 * favor of going through CreateEmployeeWizard's template source picker.
 */

import { invoke } from './tauri';

export interface TemplateMeta {
  name: string;
  path: string;
  size: number;
  modified_at_ms: number;
}

/** Scan `~/.clawdao/employee-templates/*.yaml`, newest first. */
export async function listLocalTemplates(): Promise<TemplateMeta[]> {
  return invoke<TemplateMeta[]>('local_template_list');
}
