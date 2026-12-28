/**
 * Employee YAML publishing — Plan 051 §1.1 (W1.1).
 *
 * Bridges Employee (Redux + SQLite) ↔ AgentManifest YAML (v1.0.18 protocol).
 * Output goes to `~/.clawdao/employee-templates/<name>.yaml` so users can
 * share templates by copying the file.
 *
 * Round-trip contract:
 *   exportEmployeeToYaml(emp) → writeEmployeeTemplate(yaml, path)
 *   readEmployeeTemplate(path) → importEmployeeFromYaml(yaml, overrides?)
 */

import yaml from 'js-yaml';
import type { AgentManifest, Employee } from '@clawdao/shared-types';
import { invoke } from '../services/tauri';

/**
 * Subtype of AgentManifest that adds an `employee_template_kind` tag so
 * downstream loaders can detect "this YAML exports an employee" without
 * parsing the metadata block.
 *
 * Decision 051-D1: type alias instead of duplicating fields — keeps the
 * AgentManifest contract single-sourced.
 */
export type EmployeeTemplateManifest = AgentManifest & {
  employee_template_kind: 'employee_v2';
};

/** Serialize an Employee into the AgentManifest + employee tag. */
export function buildEmployeeManifest(employee: Employee): EmployeeTemplateManifest {
  const tags = ['employee', employee.role];
  if (employee.department) tags.push(`dept:${employee.department}`);
  if (employee.capabilities) tags.push(...employee.capabilities.slice(0, 8));

  // spec.startCommand is required by AgentManifest but meaningless for a
  // pure-Persona employee. The CEO / agent-runtime layer (W3) routes by
  // agentId, not by startCommand. Use a stable sentinel that no real
  // project will hit.
  const startCommand = 'echo clawdao:employee:noop';

  return {
    apiVersion: 'agent.ddn.net/v1',
    kind: 'Agent',
    employee_template_kind: 'employee_v2',
    metadata: {
      name: employee.id,
      displayName: employee.name,
      description: employee.bio ?? employee.description ?? '',
      version: '1.0.30',
      author: 'clawdao-local',
      tags,
    },
    spec: {
      type: 'employee',
      detect: {},
      runtime: {
        startCommand,
      },
    },
    // Stash the full Employee fields under `spec.workspace.env` is too
    // narrow; better to use a top-level extension that js-yaml preserves
    // as-is. Round-trip is lossless via the read path which honors this.
    ...({
      // ponytail: payload is wrapped to survive `as AgentManifest` cast
      // without TS complaint; js-yaml serializes plain objects.
      _employee: serializeEmployeePayload(employee),
    } as Record<string, unknown>),
  } as unknown as EmployeeTemplateManifest;
}

function serializeEmployeePayload(employee: Employee): Record<string, unknown> {
  // Drop fields AgentManifest can't carry (channels, knowledgeBaseIds, etc.
  // round-trip via the `extensions` blob). Re-import reads this back.
  const e = employee as unknown as Record<string, unknown>;
  return {
    id: e.id,
    name: e.name,
    title: e.title,
    role: e.role,
    department: e.department,
    orgId: e.orgId,
    status: e.status,
    avatarType: e.avatarType,
    avatarModelUrl: e.avatarModelUrl,
    avatarModelFilePath: e.avatarModelFilePath,
    avatarParams: e.avatarParams,
    voiceProvider: e.voiceProvider,
    voiceId: e.voiceId,
    ttsSpeed: e.ttsSpeed,
    ttsPitch: e.ttsPitch,
    sttProvider: e.sttProvider,
    modelProvider: e.modelProvider,
    modelName: e.modelName,
    systemPrompt: e.systemPrompt,
    personality: e.personality,
    agentId: e.agentId,
    capabilities: e.capabilities,
    knowledgeBaseIds: e.knowledgeBaseIds,
    stageId: e.stageId,
    channels: e.channels,
    bio: e.bio,
    greeting: e.greeting,
    description: e.description,
    tags: e.tags,
    exampleDialogs: e.exampleDialogs,
    firstMessage: e.firstMessage,
    creatorNotes: e.creatorNotes,
    temperature: e.temperature,
    maxTokens: e.maxTokens,
    chatParams: e.chatParams,
    extensions: e.extensions,
    ...serializeEmployeeProfile(employee),
  };
}

function serializeEmployeeProfile(employee: Employee): Record<string, unknown> {
  const e = employee as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of [
    'roleTitle', 'roleGoal', 'roleBackstory', 'icon', 'color', 'category',
    'skills', 'skillsMode', 'tools', 'toolsMode', 'mcpServers', 'mcpMode',
    'identityMode', 'memoryMode', 'maxConcurrentTasks', 'timeoutSeconds',
    'background', 'preferredEndpoint', 'endpointPolicy', 'canDelegate',
    'canEscalate', 'canRequestScaling', 'autoCloneEnabled',
    'autoCloneThreshold', 'autoCloneMax', 'customPrompt', 'runtimeEnvMode',
    'position', 'level',
  ] as const) {
    if (e[k] !== undefined) {
      out[k] = e[k];
    }
  }
  return out;
}

/** Convert an Employee into a YAML string. */
export function exportEmployeeToYaml(employee: Employee): string {
  return yaml.dump(buildEmployeeManifest(employee), {
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
}

/**
 * Write a YAML string to `~/.clawdao/employee-templates/<safeName>.yaml`.
 * The Rust `employee_template_write` Tauri command handles path
 * canonicalization (path_guard::check_scope_only, ClawDaoHome scope).
 */
export async function writeEmployeeTemplate(
  employee: Employee,
  fileName?: string,
): Promise<string> {
  const yamlText = exportEmployeeToYaml(employee);
  const safeName = fileName ?? sanitizeName(employee.name);
  const path = await invoke<string>('employee_template_write', {
    fileName: `${safeName}.yaml`,
    contents: yamlText,
  });
  return path;
}

function sanitizeName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .slice(0, 64) || 'employee';
}

/** Returns the canonical template directory for users sharing templates. */
export function getTemplateDir(): string {
  // ponytail: hardcoded mirror of Rust `core/paths::CLAWDAO_CONFIG_DIRNAME`.
  // Frontend has no equivalent const; this string is display-only (the
  // actual write path is resolved by the Rust `employee_template_write`
  // command which uses `clawdao_config_home()`).
  return '~/.clawdao/employee-templates';
}
