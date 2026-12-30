/**
 * apps/project/services/projectBinding.ts —— 本地应用与平台项目的绑定（plan 200）
 *
 * 绑定文件：`<projectRoot>/.clawdao/source.json`（由创意认领 `ideaProject.ts` 写入，
 * 也用于手动创建时写入平台项目 uuid）。读不到 / 无 field ⇒ 视为本地应用（不报错）。
 */

import { invoke } from '../../../services/tauri';

export type ProjectSourceKind = 'idea' | 'feedback' | 'manual';

export interface ProjectBinding {
  /** source.json 的 kind（如 `ddn-hub-idea-claim` / `ddn-hub-feedback` / `ddn-hub-project`）。 */
  kind: string | null;
  /** ddn-hub 平台项目 uuid；没有 ⇒ 本地应用。 */
  remoteProjectUuid: string | null;
  /** 认领申请 id（创意认领时带）。 */
  applicationId: number | string | null;
  /** 创意 id（认领时带）。 */
  ideaId: string | null;
  /** 归一化来源三态。 */
  source: ProjectSourceKind;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 把 `source.json` 的原始内容归一成绑定对象（脏数据安全）。 */
export function normalizeProjectBinding(raw: unknown): ProjectBinding {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const kind = text(record.kind) || null;
  const remoteRaw = text(record.remoteProjectUuid) || text(record.projectUuid);
  const applicationRaw = record.applicationId;
  const applicationId =
    typeof applicationRaw === 'number' || typeof applicationRaw === 'string'
      ? applicationRaw
      : null;
  const ideaId = text(record.ideaId) || null;
  let source: ProjectSourceKind = 'manual';
  if (kind && /idea|claim/i.test(kind)) source = 'idea';
  else if (kind && /feedback|issue/i.test(kind)) source = 'feedback';
  else if (text(record.source) === 'idea') source = 'idea';
  else if (text(record.source) === 'feedback') source = 'feedback';
  return {
    kind,
    remoteProjectUuid: remoteRaw || null,
    applicationId,
    ideaId,
    source,
  };
}

export const EMPTY_PROJECT_BINDING: ProjectBinding = {
  kind: null,
  remoteProjectUuid: null,
  applicationId: null,
  ideaId: null,
  source: 'manual',
};

/** 读 `.clawdao/source.json`；失败 / 不存在 ⇒ 本地应用绑定（绝不抛）。 */
export async function readProjectBinding(projectPath: string): Promise<ProjectBinding> {
  if (!projectPath) return { ...EMPTY_PROJECT_BINDING };
  try {
    const content = await invoke<string>('read_text_file', {
      root: projectPath,
      path: '.clawdao/source.json',
    });
    if (!content) return { ...EMPTY_PROJECT_BINDING };
    return normalizeProjectBinding(JSON.parse(String(content)));
  } catch {
    return { ...EMPTY_PROJECT_BINDING };
  }
}

/** 写入绑定（best-effort；失败返回 false，不抛）。 */
export async function writeProjectBinding(
  projectPath: string,
  remoteProjectUuid: string,
  kind = 'ddn-hub-project',
): Promise<boolean> {
  if (!projectPath || !remoteProjectUuid) return false;
  try {
    await invoke('write_text_file', {
      root: projectPath,
      path: '.clawdao/source.json',
      content: `${JSON.stringify({
        kind,
        remoteProjectUuid,
        createdAt: new Date().toISOString(),
      }, null, 2)}\n`,
    });
    return true;
  } catch {
    return false;
  }
}
