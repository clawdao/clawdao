/**
 * skillRegistry — Sub-Plan C (U3) + E (U5) + F-2 (U1, U2)
 *
 * Single source of truth for "which skills are exposed as Pi customTools
 * on every Employee session". Sub-Plan C ships 5 core skills; Sub-Plan E
 * extends the registry with the `kb_search` tool; Sub-Plan F-2 adds 6
 * more skills (write_file / glob / grep / run_shell / summarize /
 * translate) and a SKILL.md loader that pulls user-defined skills
 * from `~/.clawdao/skills/*.md`.
 *
 * The registry is intentionally a thin, synchronous function rather
 * than a class with init/state. Tool factories are pure (no I/O at
 * module load) and the registry just collects them. The SKILL.md
 * loader is the only stateful piece — it's a singleton instantiated
 * lazily on first access and re-used on subsequent calls.
 */
import type { ToolDefinition } from '@clawdao/shared-types';
import { createFileReadTool, defaultFileReadTransport } from './skills/file_read';
import { createWebSearchTool, defaultWebSearchTransport } from './skills/web_search';
import { createCodeSearchTool, createDefaultCodeSearchTransport } from './skills/code_search';
import { createImageGenTool, unconfiguredImageGenTransport } from './skills/image_gen';
import { createVideoEditTool, unconfiguredVideoEditTransport } from './skills/video_edit';
import { createWriteFileTool, defaultWriteFileTransport } from './skills/write_file';
import { createGlobTool, createDefaultGlobTransport } from './skills/glob';
import { createGrepTool, createDefaultGrepTransport } from './skills/grep';
import { createRunShellTool, unconfiguredRunShellTransport } from './skills/run_shell';
import { createSummarizeTool, selfHelpSummarizeTransport } from './skills/summarize';
import { createTranslateTool, selfHelpTranslateTransport } from './skills/translate';
import {
  createScheduleTaskTool,
  createListScheduledTasksTool,
  createCancelScheduledTaskTool,
  createUpdateScheduledTaskTool,
  createTriggerScheduledTaskTool,
} from './skills/schedulingTools';
import { kbSearchTool } from './adapters/kbSearch';
import { kbAddTool } from './adapters/kbAdd';
import { suggestCapabilityTool } from './adapters/suggestCapability';
import {
  memoryWriteTool,
  memoryReadTool,
  memorySearchTool,
  memoryAddTool,
  memoryStatsTool,
  memoryDeleteTool,
} from './adapters/memoryTools';
import { createSkillMdLoader, type SkillMdLoader } from './skillMdLoader';

/** Factory that builds a `ToolDefinition` lazily. */
export type SkillToolFactory = () => ToolDefinition;

/**
 * The ordered list of skill factories exposed by Sub-Plan C + E + F-2.
 * Order is significant: it shows up in the Employee system prompt
 * and in any UI that lists available skills.
 */
export const CORE_SKILL_FACTORIES: ReadonlyArray<{ name: string; factory: SkillToolFactory }> = [
  // Sub-Plan C (5 core)
  { name: 'file_read', factory: createFileReadTool },
  { name: 'web_search', factory: createWebSearchTool },
  { name: 'code_search', factory: createCodeSearchTool },
  { name: 'image_gen', factory: createImageGenTool },
  { name: 'video_edit', factory: createVideoEditTool },
  // Sub-Plan E (kb_search, kb_add)
  { name: 'kb_search', factory: () => kbSearchTool },
  { name: 'kb_add', factory: () => kbAddTool },
  // Sub-Plan U4 (suggest_capability)
  { name: 'suggest_capability', factory: () => suggestCapabilityTool },
  // Sub-Plan U9 (memory tools)
  { name: 'memory_write', factory: () => memoryWriteTool },
  { name: 'memory_read', factory: () => memoryReadTool },
  { name: 'memory_search', factory: () => memorySearchTool },
  // Phase 4 — storage-level memory tools (semantic store backed by SQLite v2)
  { name: 'memory_add', factory: () => memoryAddTool },
  { name: 'memory_stats', factory: () => memoryStatsTool },
  { name: 'memory_delete', factory: () => memoryDeleteTool },
  // Sub-Plan F-2 U1 (6 剩余)
  { name: 'write_file', factory: createWriteFileTool },
  { name: 'glob', factory: createGlobTool },
  { name: 'grep', factory: createGrepTool },
  { name: 'run_shell', factory: createRunShellTool },
  { name: 'summarize', factory: createSummarizeTool },
  { name: 'translate', factory: createTranslateTool },
  // Sub-Plan U10: scheduling tools (mirrors system SKILL.md definitions)
  { name: 'schedule_task', factory: createScheduleTaskTool },
  { name: 'list_scheduled_tasks', factory: createListScheduledTasksTool },
  { name: 'cancel_scheduled_task', factory: createCancelScheduledTaskTool },
  { name: 'update_scheduled_task', factory: createUpdateScheduledTaskTool },
  { name: 'trigger_scheduled_task', factory: createTriggerScheduledTaskTool },
];

/** Names of the core skills (used by tests and for system-prompt labels). */
export const CORE_SKILL_NAMES: ReadonlyArray<string> = CORE_SKILL_FACTORIES.map((s) => s.name);

let _skillMdLoader: SkillMdLoader | null = null;
let _skillMdLoaderInitPromise: Promise<void> | null = null;

/**
 * Lazily initialize the SKILL.md loader. Idempotent. The first call
 * kicks off an eager initial load — `getAllSkillToolDefinitions()`
 * may return [] for SKILL.md entries on the very first call if the
 * loader hasn't finished its first scan; subsequent calls reflect
 * the result. The first call's return value resolves the initial
 * promise so callers that need the eager load can `await` it.
 */
export function getSkillMdLoader(): SkillMdLoader {
  if (_skillMdLoader) return _skillMdLoader;
  _skillMdLoader = createSkillMdLoader();
  // Capture the initial load promise so tests can wait for it.
  type LoaderWithInit = SkillMdLoader & { _initialLoad: Promise<void> };
  _skillMdLoaderInitPromise = (_skillMdLoader as LoaderWithInit)._initialLoad
    .then(() => undefined)
    .catch(() => undefined);
  return _skillMdLoader;
}

/** Test seam: inject a pre-built loader. */
export function setSkillMdLoader(loader: SkillMdLoader | null): void {
  if (_skillMdLoader && _skillMdLoader !== loader) {
    _skillMdLoader.stop();
  }
  _skillMdLoader = loader;
  _skillMdLoaderInitPromise = null;
}

/** Wait for the initial SKILL.md scan to complete (or no-op if not started). */
export async function awaitSkillMdLoaderReady(): Promise<void> {
  if (!_skillMdLoader) return;
  if (_skillMdLoaderInitPromise) await _skillMdLoaderInitPromise;
}

/** Build all core skill `ToolDefinition`s. Pure; safe to call repeatedly. */
export function getAllSkillToolDefinitions(): ToolDefinition[] {
  const core = CORE_SKILL_FACTORIES.map((entry) => entry.factory());
  if (!_skillMdLoader) return core;
  return [...core, ..._skillMdLoader.listTools()];
}

/** Build a single skill by name (for tests or selective injection). */
export function getSkillToolDefinition(name: string): ToolDefinition | undefined {
  const entry = CORE_SKILL_FACTORIES.find((s) => s.name === name);
  if (entry) return entry.factory();
  if (_skillMdLoader) {
    return _skillMdLoader.listTools().find((t) => t.name === name);
  }
  return undefined;
}

/**
 * Re-export the default transports so callers (U4 wiring, Sub-Plan F
 * migrations) can swap them in one place. This is also the seam where
 * production code will inject a Tauri-backed transport once those
 * commands are wired (Sub-Plan F).
 */
export const DefaultSkillTransports = {
  fileRead: defaultFileReadTransport,
  webSearch: defaultWebSearchTransport,
  codeSearch: createDefaultCodeSearchTransport,
  imageGen: unconfiguredImageGenTransport,
  videoEdit: unconfiguredVideoEditTransport,
  writeFile: defaultWriteFileTransport,
  glob: createDefaultGlobTransport,
  grep: createDefaultGrepTransport,
  runShell: unconfiguredRunShellTransport,
  summarize: selfHelpSummarizeTransport,
  translate: selfHelpTranslateTransport,
} as const;
