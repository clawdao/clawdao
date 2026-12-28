/**
 * Plan 24 — Manifest sniffer
 *
 * Reads up to 6 manifest formats from a project root and normalizes
 * them into a single `SniffResult`. Used by:
 *   - create path (ProjectCreateModal submit, fire-and-forget)
 *   - backfill path (legacy projects that pre-date plan 24)
 *
 * Parsers:
 *   node  → package.json (JSON.parse)
 *   python → pyproject.toml (line-scan; just the [project] table fields)
 *   rust  → Cargo.toml (line-scan; just the [package] table fields)
 *   go    → go.mod (line-scan; module directive)
 *   dart  → pubspec.yaml (js-yaml — already a desktop dep)
 *   jvm   → pom.xml (fast-xml-parser — already transitively resolvable)
 *
 * ponytail: no new deps — TOML uses an inline line-scanner because the
 * fields we need (project.name / project.version / project.description /
 * project.authors / project.keywords) live in one [table] and rarely
 * span more than a couple of inline lines each. Anything weirder
 * degrades silently to `kind: 'unknown'`.
 */

import { readTextFile } from '@tauri-apps/plugin-fs';
import { load as parseYaml } from 'js-yaml';
import { XMLParser } from 'fast-xml-parser';
import type { ProjectKind, ProjectManifestInfo, ProjectMeta } from '../types';

export interface SniffResult {
  kind: ProjectKind;
  meta: Partial<ProjectMeta>;
  rawManifests: ProjectManifestInfo[];
}

interface ManifestProbe {
  relPath: string;
  parse: (text: string) => Partial<ProjectMeta> | null;
  kind: ProjectKind;
}

const TOML_PACKAGE_FIELDS = ['name', 'version', 'description', 'authors', 'keywords'] as const;

/** Scan `[section]` tables and pull a fixed field set. Sufficient for the
 *  handful of fields Plan 24 needs; quoted strings + simple string-array
 *  syntax. Anything exotic degrades gracefully. */
function scanTomlSection(text: string, section: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let inSection = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*#.*$/, '').trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      inSection = sectionMatch[1].trim() === section;
      continue;
    }
    if (!inSection) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!TOML_PACKAGE_FIELDS.includes(key as typeof TOML_PACKAGE_FIELDS[number])) continue;
    let value = line.slice(eq + 1).trim();
    // strip inline trailing comment
    const hash = value.indexOf('#');
    if (hash >= 0) value = value.slice(0, hash).trim();
    out[key] = parseTomlValue(value);
  }
  return out;
}

function parseTomlValue(value: string): string | string[] {
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitTomlArray(value.slice(1, -1))
      .map((s) => unquoteToml(s.trim()))
      .filter((s) => s.length > 0);
  }
  return unquoteToml(value);
}

/** Split a TOML array's interior text on top-level commas only. Inline
 *  tables (`{ ... }`) and nested arrays can contain commas that must
 *  not split the outer array. */
function splitTomlArray(inner: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let inStr = false;
  let buf = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inStr) {
      buf += ch;
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; buf += ch; continue; }
    if (ch === '{' || ch === '[') { depth++; buf += ch; continue; }
    if (ch === '}' || ch === ']') { depth--; buf += ch; continue; }
    if (ch === ',' && depth === 0) {
      items.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) items.push(buf);
  return items;
}

function unquoteToml(s: string): string {
  s = s.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  // inline table e.g. { name = "x", email = "y" } — collapse to name only,
  // since downstream joins treat authors as a comma-separated string.
  if (s.startsWith('{')) {
    const nameMatch = s.match(/name\s*=\s*"([^"]*)"/);
    return nameMatch ? nameMatch[1] : '';
  }
  return s;
}

/** node: package.json */
function parsePackageJson(text: string): Partial<ProjectMeta> | null {
  try {
    const pkg = JSON.parse(text);
    if (typeof pkg !== 'object' || pkg === null) return null;
    return {
      version: typeof pkg.version === 'string' ? pkg.version : undefined,
      author:
        typeof pkg.author === 'string'
          ? pkg.author
          : pkg.author?.name
            ? String(pkg.author.name)
            : undefined,
      description: typeof pkg.description === 'string' ? pkg.description : undefined,
      tags: Array.isArray(pkg.keywords) ? pkg.keywords.map(String) : undefined,
    };
  } catch {
    return null;
  }
}

/** python: pyproject.toml — [project] table */
function parsePyproject(text: string): Partial<ProjectMeta> | null {
  try {
    const section = scanTomlSection(text, 'project');
    if (!Object.keys(section).length) return null;
    return {
      version: typeof section.version === 'string' ? section.version : undefined,
      author: Array.isArray(section.authors)
        ? section.authors.join(', ')
        : typeof section.authors === 'string'
          ? section.authors
          : undefined,
      description: typeof section.description === 'string' ? section.description : undefined,
      tags: Array.isArray(section.keywords) ? section.keywords : undefined,
    };
  } catch {
    return null;
  }
}

/** rust: Cargo.toml — [package] table */
function parseCargo(text: string): Partial<ProjectMeta> | null {
  try {
    const section = scanTomlSection(text, 'package');
    if (!Object.keys(section).length) return null;
    return {
      version: typeof section.version === 'string' ? section.version : undefined,
      author: Array.isArray(section.authors) ? section.authors.join(', ') : undefined,
      description: typeof section.description === 'string' ? section.description : undefined,
      tags: Array.isArray(section.keywords) ? section.keywords : undefined,
    };
  } catch {
    return null;
  }
}

/** go: go.mod — only `module` and `go` version; no author. */
function parseGoMod(text: string): Partial<ProjectMeta> | null {
  const module = text.match(/^\s*module\s+(\S+)/m);
  const goVer = text.match(/^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m);
  if (!module && !goVer) return null;
  // ponytail: Go modules don't carry author metadata; leave undefined so
  // the backfill / LLM layers can fill it in.
  return { description: goVer ? `Go module (go ${goVer[1]})` : 'Go module' };
}

/** dart: pubspec.yaml — top-level keys */
function parsePubspec(text: string): Partial<ProjectMeta> | null {
  try {
    const doc = parseYaml(text) as Record<string, unknown> | null;
    if (!doc || typeof doc !== 'object') return null;
    const out: Partial<ProjectMeta> = {};
    if (typeof doc.version === 'string') out.version = doc.version;
    if (typeof doc.description === 'string') out.description = doc.description;
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

/** jvm: pom.xml — <project> child elements */
function parsePomXml(text: string): Partial<ProjectMeta> | null {
  try {
    const parser = new XMLParser({ ignoreAttributes: true });
    const tree = parser.parse(text);
    const project = tree?.project;
    if (!project || typeof project !== 'object') return null;
    const out: Partial<ProjectMeta> = {};
    if (typeof project.version === 'string') out.version = project.version;
    if (typeof project.description === 'string') out.description = project.description;
    if (typeof project.name === 'string' && !out.description) {
      out.description = project.name;
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

// ponytail: order matters — the first probe to match a parseable
// manifest wins for `kind`. python/rust/go/dart/jvm are listed before
// node because a polyglot repo with both `pyproject.toml` and
// `package.json` should resolve as Python (matches plan §9.4).
const PROBES: ManifestProbe[] = [
  { relPath: 'pyproject.toml', parse: parsePyproject, kind: 'python' },
  { relPath: 'Cargo.toml', parse: parseCargo, kind: 'rust' },
  { relPath: 'go.mod', parse: parseGoMod, kind: 'go' },
  { relPath: 'pubspec.yaml', parse: parsePubspec, kind: 'dart' },
  { relPath: 'pom.xml', parse: parsePomXml, kind: 'jvm' },
  { relPath: 'package.json', parse: parsePackageJson, kind: 'node' },
];

async function tryReadText(path: string): Promise<string | null> {
  try {
    return await readTextFile(path);
  } catch {
    return null;
  }
}

const README_CANDIDATES = ['README.md', 'readme.md', 'README.markdown', 'README'];

/**
 * 从 README 提取一句话描述：第一个真实段落（跳过标题 / badge / 图片 / HTML），
 * 去除 blockquote 标记与 markdown 强调。`>` 空行视为段落结束（开源 README 常见
 * 「> 简介\n>\n> ⚠️ 警告」结构，只取第一句）。
 */
export function extractReadmeDescription(text: string, maxLen = 200): string | undefined {
  const paragraph: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) {
      if (paragraph.length) break;
      continue;
    }
    if (line.startsWith('#')) continue; // 标题
    if (/^<!--/.test(line)) continue; // HTML 注释
    if (/^<[^>]+>/.test(line)) continue; // 裸 HTML（<p> / <img> / <div>）
    line = line.replace(/^>\s*/, ''); // blockquote 标记
    if (!line) {
      if (paragraph.length) break; // `>` 空行 → 简介段落结束
      continue;
    }
    line = line
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '') // 带链接的 badge
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // 图片
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // 链接保留文字
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (!line) continue;
    paragraph.push(line);
  }
  const desc = paragraph.join(' ').trim();
  if (!desc) return undefined;
  return desc.length > maxLen ? `${desc.slice(0, maxLen - 1)}…` : desc;
}

/**
 * Probe the 6 manifest files. The first hit (in priority order) wins for
 * `kind`; `sourceManifests` always lists every probe we *attempted* —
 * including parses that returned empty Partial — so the backfill layer
 * has a complete picture for debugging.
 */
export async function sniffManifests(projectRoot: string): Promise<SniffResult> {
  const rawManifests: ProjectManifestInfo[] = [];
  let chosenKind: ProjectKind = 'unknown';
  const merged: Partial<ProjectMeta> = {};

  for (const probe of PROBES) {
    const fullPath = `${projectRoot}/${probe.relPath}`;
    const text = await tryReadText(fullPath);
    if (text === null) continue;

    const parsed = probe.parse(text);
    const info: ProjectManifestInfo = {
      relPath: probe.relPath,
      rawVersion: typeof parsed?.version === 'string' ? parsed.version : undefined,
      rawAuthor:
        typeof parsed?.author === 'string' ? parsed.author : undefined,
    };
    rawManifests.push(info);

    if (parsed) {
      if (chosenKind === 'unknown') chosenKind = probe.kind;
      // Merge — earlier probes win on conflict (priority preserved by kind).
      if (merged.version === undefined && parsed.version) merged.version = parsed.version;
      if (merged.author === undefined && parsed.author) merged.author = parsed.author;
      if (merged.description === undefined && parsed.description) {
        merged.description = parsed.description;
      }
      if (
        (merged.tags === undefined || merged.tags.length === 0) &&
        parsed.tags &&
        parsed.tags.length
      ) {
        merged.tags = parsed.tags;
      }
    }
  }

  // README 兜底：只补 description（最低优先级），不影响 kind / rawManifests。
  // 无 manifest 或 manifest 无 description 的项目（纯文档仓、脚本仓）也能有简介。
  if (!merged.description) {
    for (const rel of README_CANDIDATES) {
      const text = await tryReadText(`${projectRoot}/${rel}`);
      if (text === null) continue;
      const desc = extractReadmeDescription(text);
      if (desc) {
        merged.description = desc;
        break;
      }
    }
  }

  return {
    kind: chosenKind,
    meta: merged,
    rawManifests,
  };
}

/** Exposed for unit tests — given the sniffer output plus user overrides,
 *  produce a complete ProjectMeta ready for write. */

/** Validate required fields in a ProjectMeta. Returns list of warnings. */
export function validateProjectMeta(meta: Partial<ProjectMeta>): string[] {
  const warnings: string[] = [];
  
  // kind must be valid
  const VALID_KINDS = ['app', 'node', 'python', 'rust', 'go', 'dart', 'jvm', 'unknown'];
  if (meta.kind && !VALID_KINDS.includes(meta.kind)) {
    warnings.push(`Invalid kind "${meta.kind}" — must be one of: ${VALID_KINDS.join(', ')}`);
  }
  
  // For 'app' kind, ports and lifecycle are required
  if (meta.kind === 'app' && !meta.ports) {
    warnings.push('App projects should declare ports in .clawdao/project.json (e.g. "ports": { "web": 5180, "dev": 3000 })');
  }
  if (meta.kind === 'app' && !meta.protocol) {
    warnings.push('App projects should declare protocol.lifecycle (e.g. "protocol": { "lifecycle": { "start": [...] } })');
  }
  
  // Version should be semver-ish
  if (meta.version && !/^\d+\.\d+\.\d+/.test(meta.version)) {
    warnings.push(`Version "${meta.version}" is not semver — use format "x.y.z"`);
  }
  
  return warnings;
}

export function buildProjectMeta(
  sniffed: SniffResult,
  overrides: {
    description?: string;
    tags?: string[];
    author?: string;
    version?: string;
    minClawdaoVersion?: string;
  },
  generatorVersion = '1.0.30-pi',
): ProjectMeta {
  return {
    schemaVersion: 1,
    description: overrides.description ?? sniffed.meta.description ?? '',
    tags: overrides.tags ?? sniffed.meta.tags ?? [],
    author: overrides.author ?? sniffed.meta.author,
    version: overrides.version ?? sniffed.meta.version ?? '1.0.0',
    kind: sniffed.kind,
    minClawdaoVersion: overrides.minClawdaoVersion,
    sourceManifests: sniffed.rawManifests,
    generatedAt: new Date().toISOString(),
    generatorVersion,
  };
}