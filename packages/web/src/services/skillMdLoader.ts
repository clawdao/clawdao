/**
 * skillMdLoader — Sub-Plan F-2 (U2)
 *
 * Loads user-defined skills from `~/.clawdao/skills/*.md` and exposes
 * them as Pi `ToolDefinition`s. Each SKILL.md is a self-describing
 * document: a YAML frontmatter (name/description) plus a markdown
 * body that the LLM sees as the tool's instructions.
 *
 * ## SKILL.md format
 *
 * ```markdown
 * ---
 * name: weather
 * description: 查询天气。可输入城市名，返回 24h 预报。
 * parameters: |
 *   type: object
 *   properties:
 *     city: { type: string, description: 城市名 }
 *   required: [city]
 * ---
 * 你可以调用天气 API（http://...）。把 city 字段作为查询参数。
 * 返回 JSON，整理成"上午/下午/晚上"三段给用户。
 * ```
 *
 * The frontmatter is YAML, parsed with a small regex (no external
 * dependency). `parameters` is a JSON-Schema-as-string (a few users
 * will hand-write this; the loader falls back to `Type.Object({})`
 * if the schema fails to parse).
 *
 * ## Hot-reload
 * The registry calls `refreshSkillMdTools()` on a fixed cadence. The
 * default is 30 s — fast enough to feel live, slow enough that the
 * Tauri fs bridge isn't hammered. A real-time watcher can replace
 * the timer in a follow-up; the public API of the loader is unchanged.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface SkillMdFile {
  id: string;
  path: string;
  modifiedAt: string;
  size: number;
  content: string;
}

export interface SkillMdLoader {
  /** Force a fresh load from the Tauri side. */
  refresh(): Promise<void>;
  /** Get the currently loaded skill tools (cached). */
  listTools(): ToolDefinition[];
  /** Stop the background poller (call on app teardown / in tests). */
  stop(): void;
}

const DEFAULT_REFRESH_MS = 30_000;

interface Frontmatter {
  name: string;
  description: string;
  parameters?: string;
}

interface ParsedSkillMd {
  name: string;
  description: string;
  body: string;
  rawParameters?: string;
}

function parseFrontmatter(raw: string): { frontmatter: Frontmatter | null; body: string } {
  // Match `---\n...\n---\n`. We deliberately keep the regex simple —
  // we only need to read a handful of fields, and avoiding a YAML
  // dependency keeps the loader small.
  const match = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/.exec(raw);
  if (!match) return { frontmatter: null, body: raw };
  const yaml = match[1] ?? '';
  const body = match[2] ?? '';
  const lines = yaml.split('\n');
  const fields: Record<string, string> = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!m) {
      i += 1;
      continue;
    }
    const key = m[1] ?? '';
    let value = (m[2] ?? '').trim();
    // YAML block scalar: `key: |` followed by indented lines.
    if (value === '|') {
      const blockLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const next = lines[i] ?? '';
        if (next.startsWith('  ') || next.startsWith('\t')) {
          blockLines.push(next.replace(/^ {2}/, '').replace(/^\t/, ''));
          i += 1;
        } else if (next.trim() === '') {
          // Blank line — preserve as empty content but stop if next non-blank is a new key.
          break;
        } else {
          break;
        }
      }
      fields[key] = blockLines.join('\n');
      continue;
    }
    // Strip surrounding quotes if present.
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
    i += 1;
  }
  const name = fields.name;
  const description = fields.description;
  if (!name || !description) return { frontmatter: null, body: raw };
  return {
    frontmatter: {
      name,
      description,
      parameters: fields.parameters,
    },
    body,
  };
}

function parseJsonSchema(raw: string | undefined): TSchema | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    return jsonSchemaToTypeBox(obj);
  } catch {
    return null;
  }
}

function jsonSchemaToTypeBox(node: unknown): TSchema {
  if (!node || typeof node !== 'object') return Type.Any();
  const o = node as Record<string, unknown>;
  const type = o.type as string | undefined;
  if (type === 'object' && o.properties && typeof o.properties === 'object') {
    const properties = o.properties as Record<string, unknown>;
    const shape: Record<string, TSchema> = {};
    for (const [k, v] of Object.entries(properties)) {
      shape[k] = jsonSchemaToTypeBox(v);
    }
    return Type.Object(shape, { additionalProperties: Type.Any() }) as unknown as TSchema;
  }
  if (type === 'string') {
    if (Array.isArray(o.enum)) {
      return Type.Union(
        (o.enum as unknown[]).map((v) => Type.Literal(v as string | number | boolean)),
      ) as unknown as TSchema;
    }
    return Type.String({ description: (o.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'number' || type === 'integer') {
    return Type.Number({ description: (o.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'boolean') {
    return Type.Boolean({ description: (o.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'array') {
    return Type.Array(jsonSchemaToTypeBox(o.items), {
      description: (o.description as string) ?? '',
    }) as unknown as TSchema;
  }
  return Type.Any();
}

function parsedToTool(id: string, parsed: ParsedSkillMd): ToolDefinition {
  const parameters = parseJsonSchema(parsed.rawParameters) ?? Type.Object({}, { additionalProperties: Type.Any() });
  const body = parsed.body.trim();
  const description = body
    ? `${parsed.description}\n\nInstructions:\n${body}`
    : parsed.description;
  return {
    name: `skillmd_${id}`,
    label: parsed.name,
    description,
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      // SKILL.md is intentionally a "soft" tool: the renderer has no
      // backing service. We surface the (parsed) parameters back to
      // the LLM as a structured request and ask it to act on the
      // instructions in the body. This mirrors `summarize` / `translate`'s
      // self-help pattern.
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              skill: parsed.name,
              arguments: params ?? {},
              instructions: body || parsed.description,
              note:
                'This skill is a SKILL.md definition. The LLM should follow the instructions ' +
                'and respond directly in the next message (no further tool calls required).',
            }),
          },
        ],
        details: { skill: parsed.name, source: 'skillmd' },
      };
    },
  } as unknown as ToolDefinition;
}

/** Parse a single SKILL.md content string. Returns null on parse failure. */
export function parseSkillMd(content: string): { name: string; tool: ToolDefinition; body: string } | null {
  const { frontmatter, body } = parseFrontmatter(content);
  if (!frontmatter) return null;
  return {
    name: frontmatter.name,
    body,
    tool: parsedToTool(frontmatter.name, {
      name: frontmatter.name,
      description: frontmatter.description,
      body,
      rawParameters: frontmatter.parameters,
    }),
  };
}

export interface SkillMdLoaderOptions {
  /** Override the Tauri invoke bridge (test seam). */
  invoke?: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Polling interval; default 30 s. */
  refreshMs?: number;
  /** Override the user skills directory; default undefined → Tauri default. */
  dir?: string;
}

/**
 * Build a loader that calls into the Tauri `load_user_skills` command
 * and exposes a stable `listTools()` for the registry. The first load
 * is *eager* (the caller's `await` resolves once the initial scan
 * completes) so the registry never serves an empty list on first
 * `getAllSkillToolDefinitions()` after a cold start.
 */
export function createSkillMdLoader(options: SkillMdLoaderOptions = {}): SkillMdLoader {
  const invokeFn = options.invoke ?? defaultInvoke;
  const refreshMs = options.refreshMs ?? DEFAULT_REFRESH_MS;
  const dir = options.dir;

  let tools: ToolDefinition[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastLoadedAt = 0;

  async function doRefresh(): Promise<void> {
    try {
      const result = await invokeFn('load_user_skills', { dir: dir ?? null });
      if (!Array.isArray(result)) return;
      const seen = new Set<string>();
      const next: ToolDefinition[] = [];
      for (const file of result as SkillMdFile[]) {
        if (typeof file?.content !== 'string') continue;
        const parsed = parseSkillMd(file.content);
        if (!parsed) continue; // skip malformed frontmatter
        if (seen.has(parsed.tool.name)) continue; // dedupe duplicate names
        seen.add(parsed.tool.name);
        next.push(parsed.tool);
      }
      tools = next;
      lastLoadedAt = Date.now();
    } catch (err) {
      // Silent: the Tauri command may not be wired in tests. We keep
      // the previous tool list intact so transient failures don't
      // wipe the registry.
      console.warn('[skillMdLoader] refresh failed:', err);
    }
  }

  // Eager first load.
  const initial = doRefresh();

  if (refreshMs > 0 && typeof setInterval === 'function') {
    timer = setInterval(() => {
      void doRefresh();
    }, refreshMs);
  }

  return {
    async refresh() {
      await doRefresh();
    },
    listTools() {
      return tools;
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    // Exposed for tests: the initial promise resolves once the
    // first eager load completes.
    _initialLoad: initial,
    _lastLoadedAt() {
      return lastLoadedAt;
    },
  } as SkillMdLoader & { _initialLoad: Promise<void>; _lastLoadedAt(): number };
}

async function defaultInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import('@/services/tauri');
  return invoke(cmd, args);
}
