/**
 * Employee YAML install — Plan 051 §1.1 (W1.1).
 *
 * Reads an AgentManifest YAML (with `employee_template_kind: employee_v2`
 * tag) and creates a new Employee via the existing `employee_create`
 * Tauri command + Redux thunk.
 *
 * Round-trip contract (paired with publish.ts):
 *   exportEmployeeToYaml(emp) → writeEmployeeTemplate(yaml, path)
 *   readEmployeeTemplate(path) → importEmployeeFromYaml(yaml, overrides?)
 */

import yaml from 'js-yaml';
import type {
  AgentManifest,
  Employee,
  EmployeeRole,
  EmployeeStatus,
  AvatarType,
  IMChannel,
} from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
import { invoke } from '../services/tauri';
import type { EmployeeTemplateManifest } from './publish';

/**
 * Parse a YAML file from disk and validate that it's an employee template.
 * Throws on missing tag / malformed structure.
 */
export function parseEmployeeTemplate(yamlText: string): EmployeeTemplateManifest {
  const doc = yaml.load(yamlText) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object') {
    throw new Error('[install] empty or invalid YAML');
  }
  if (doc.employee_template_kind !== 'employee_v2') {
    throw new Error(
      `[install] not an employee template (employee_template_kind=${String(doc.employee_template_kind)})`,
    );
  }
  if (doc.kind !== 'Agent') {
    throw new Error(`[install] unexpected kind: ${String(doc.kind)}`);
  }
  return doc as unknown as EmployeeTemplateManifest;
}

/**
 * Read a YAML file from disk and parse it. The Rust command
 * `employee_template_read` resolves the path via path_guard (ClawDaoHome
 * scope).
 */
export async function readEmployeeTemplate(path: string): Promise<EmployeeTemplateManifest> {
  const text = await invoke<string>('employee_template_read', { path });
  return parseEmployeeTemplate(text);
}

/** Convert a parsed template into a CreateEmployeeInput. */
export function templateToEmployeeInput(
  manifest: EmployeeTemplateManifest,
  overrides: Partial<Employee> = {},
): {
  id?: string;
  name: string;
  title?: string;
  role: EmployeeRole;
  department?: string;
  orgId: string;
  status: EmployeeStatus;
  avatarType: AvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: Record<string, unknown>;
  voiceProvider?: string;
  voiceId?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  sttProvider?: string;
  modelProvider?: string;
  modelName?: string;
  systemPrompt?: string;
  personality?: string;
  agentId?: string;
  capabilities: string[];
  knowledgeBaseIds: string[];
  channels: IMChannel[];
  bio?: string;
  greeting?: string;
  description?: string;
  tags?: string[];
  chatParams?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
} {
  const payload = (manifest as unknown as { _employee?: Record<string, unknown> })._employee;
  if (!payload) {
    throw new Error('[install] template missing _employee payload (built by publish.ts)');
  }
  const p = payload as Record<string, unknown>;
  const meta = manifest.metadata ?? ({} as AgentManifest['metadata']);

  const baseName = (overrides.name ?? p.name ?? meta.displayName ?? meta.name ?? 'imported-employee') as string;
  const baseOrgId = (overrides.orgId ?? p.orgId ?? 'default-org') as string;

  return {
    id: overrides.id,
    name: baseName,
    title: (overrides.title ?? p.title ?? meta.description) as string | undefined,
    role: (overrides.role ?? p.role ?? 'generalist') as EmployeeRole,
    department: (overrides.department ?? p.department) as string | undefined,
    orgId: baseOrgId,
    status: (overrides.status ?? p.status ?? 'inactive') as EmployeeStatus,
    avatarType: normalizeAvatarType(overrides.avatarType ?? p.avatarType),
    avatarModelUrl: (overrides.avatarModelUrl ?? p.avatarModelUrl) as string | undefined,
    avatarModelFilePath: (overrides.avatarModelFilePath ?? p.avatarModelFilePath) as string | undefined,
    avatarParams: (overrides.avatarParams ?? p.avatarParams) as Record<string, unknown> | undefined,
    voiceProvider: (overrides.voiceProvider ?? p.voiceProvider) as string | undefined,
    voiceId: (overrides.voiceId ?? p.voiceId) as string | undefined,
    ttsSpeed: (overrides.ttsSpeed ?? p.ttsSpeed) as number | undefined,
    ttsPitch: (overrides.ttsPitch ?? p.ttsPitch) as number | undefined,
    sttProvider: (overrides.sttProvider ?? p.sttProvider) as string | undefined,
    // 模型归属：模板里**没写**（空 / 缺省）⇒ 两列空串 = **跟随 CEO**
    // （不存快照，与新建员工的默认一致，见 employeeBinding）。
    // ⚠️ 模板里**显式写了** modelProvider 则保留 —— 那是导出方在文件里
    //   声明的绑定（publish.ts ⇄ install.ts 的 round-trip 契约）。
    modelProvider: (overrides.modelProvider ?? p.modelProvider) as string | undefined,
    modelName: (overrides.modelName ?? p.modelName) as string | undefined,
    systemPrompt: (overrides.systemPrompt ?? p.systemPrompt) as string | undefined,
    personality: (overrides.personality ?? p.personality) as string | undefined,
    agentId: (overrides.agentId ?? p.agentId) as string | undefined,
    capabilities: (overrides.capabilities ?? p.capabilities ?? []) as string[],
    knowledgeBaseIds: (overrides.knowledgeBaseIds ?? p.knowledgeBaseIds ?? []) as string[],
    channels: (overrides.channels ?? p.channels ?? []) as IMChannel[],
    bio: (overrides.bio ?? p.bio) as string | undefined,
    greeting: (overrides.greeting ?? p.greeting) as string | undefined,
    description: (overrides.description ?? p.description) as string | undefined,
    tags: (overrides.tags ?? p.tags ?? meta.tags) as string[] | undefined,
    chatParams: (overrides.chatParams ?? p.chatParams) as Record<string, unknown> | undefined,
    extensions: (overrides.extensions ?? p.extensions) as Record<string, unknown> | undefined,
  };
}

/**
 * One-shot helper: read template → create Employee → return the new
 * Employee (auto-synced to memory by `createEmployee` thunk).
 */
export async function importEmployeeFromYaml(
  yamlText: string,
  overrides: Partial<Employee> = {},
): Promise<Employee> {
  const manifest = parseEmployeeTemplate(yamlText);
  const input = templateToEmployeeInput(manifest, overrides);
  return invoke<Employee>('employee_create', { input });
}
