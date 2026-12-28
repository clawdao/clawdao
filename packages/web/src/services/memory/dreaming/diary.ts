/**
 * services/memory/dreaming/diary.ts — DREAMS.md 梦境日记（v1.0.28 U4）。
 *
 * 日记条目格式对齐 openclaw（计划「Key Technical Decisions」）：
 *
 *   <!-- dream-entry -->
 *   *2026-08-28*
 *
 *   ## What Happened
 *   ...
 *
 *   ## Reflections
 *   ...
 *
 *   ## Candidates
 *   - [likely_durable] 条目文本 [memory/mem-xxx]
 *
 *   ## Possible Lasting Updates
 *   ...
 *   <!-- /dream-entry -->
 *
 * 条目之间以 `\n---\n` 分隔；候选行带 likely_durable / likely_situational /
 * unclear 前缀 + `[memory/<id>]` 源引用。格式拼装/解析是纯函数（可单测）；
 * 落盘走 Tauri `write_text_file`（root=getConfigRoot()，与 consolidator 的
 * workspace-refresh 同一目录约定——MEMORY.md 在 employees/<id>/ 下，
 * DREAMS.md 是全局文件，放配置根目录）。
 */

import { invoke } from '../../tauri';
import { getConfigRoot } from '../../storage';

// ── 领域类型 ────────────────────────────────────────────────────────────────

export const DREAM_DURABILITIES = ['likely_durable', 'likely_situational', 'unclear'] as const;
export type DreamDurability = typeof DREAM_DURABILITIES[number];

export interface DreamDiaryCandidate {
  /** 源记忆 id；null = LLM 未能归因 */
  memoryId: string | null;
  durability: DreamDurability;
  text: string;
}

/** LLM（dreaming-reflect 脚本）产出的日记四小节。 */
export interface DreamDiarySections {
  whatHappened: string;
  reflections: string;
  candidates: DreamDiaryCandidate[];
  lastingUpdates: string;
}

/** 解析出的一条日记条目。 */
export interface DreamDiaryEntry extends DreamDiarySections {
  /** `*日期*` 首行原文（YYYY-MM-DD）；缺失时为 null */
  date: string | null;
}

// ── 格式常量 ────────────────────────────────────────────────────────────────

export const DREAM_ENTRY_OPEN = '<!-- dream-entry -->';
export const DREAM_ENTRY_CLOSE = '<!-- /dream-entry -->';
/** 条目间分隔符（计划：`\n---\n`）。 */
export const DREAM_ENTRY_SEPARATOR = '\n---\n';

export const DREAMS_MD_PATH = 'DREAMS.md';

const DREAMS_HEADER = [
  '# Dream Diary',
  '',
  '> 梦境（Dreaming）后台记忆巩固产出的日记。由 REM 阶段自动追加，格式对齐 openclaw。',
  '',
].join('\n');

// ── 拼装（纯函数）──────────────────────────────────────────────────────────

/** 候选行：`- [likely_durable] 文本 [memory/mem-xxx]`。 */
export function formatCandidateLine(c: DreamDiaryCandidate): string {
  const durability = DREAM_DURABILITIES.includes(c.durability) ? c.durability : 'unclear';
  const ref = c.memoryId ? ` [memory/${c.memoryId}]` : '';
  return `- [${durability}] ${c.text.trim()}${ref}`;
}

/** 拼装一条完整日记条目（marker 包裹 + `*日期*` 首行 + 四小节）。 */
export function formatDiaryEntry(date: string, sections: DreamDiarySections): string {
  const lines: string[] = [
    DREAM_ENTRY_OPEN,
    `*${date}*`,
    '',
    '## What Happened',
    sections.whatHappened.trim() || '（无）',
    '',
    '## Reflections',
    sections.reflections.trim() || '（无）',
    '',
    '## Candidates',
  ];
  if (sections.candidates.length === 0) {
    lines.push('（无）');
  } else {
    for (const c of sections.candidates) lines.push(formatCandidateLine(c));
  }
  lines.push(
    '',
    '## Possible Lasting Updates',
    sections.lastingUpdates.trim() || '（无）',
    DREAM_ENTRY_CLOSE,
  );
  return lines.join('\n');
}

/**
 * 把新条目追加进既有 DREAMS.md 内容。existing 为 null/空时先铺文件头。
 * 条目间以 `\n---\n` 分隔。
 */
export function appendDiaryEntry(existing: string | null, entry: string): string {
  const base = existing && existing.trim() ? existing.trimEnd() : DREAMS_HEADER.trimEnd();
  return `${base}\n${DREAM_ENTRY_SEPARATOR}\n${entry}\n`;
}

// ── 解析（纯函数，U4 自检 / U6 日记视图复用）───────────────────────────────

/** 候选行解析：`- [durability] 文本 [memory/id]`（引用与前缀可选）。 */
const CANDIDATE_LINE_RE = /^-\s*(?:\[(likely_durable|likely_situational|unclear)\]\s*)?(.*?)\s*(?:\[memory\/([^\]]+)\])?$/;

function parseCandidateLine(line: string): DreamDiaryCandidate | null {
  const m = CANDIDATE_LINE_RE.exec(line.trim());
  if (!m || !m[2]) return null;
  return {
    durability: (m[1] as DreamDurability | undefined) ?? 'unclear',
    text: m[2].trim(),
    memoryId: m[3] ?? null,
  };
}

/** 解析单个 marker 块（不含 marker 行本身）。 */
function parseEntryBlock(block: string): DreamDiaryEntry {
  const lines = block.split('\n');
  let date: string | null = null;
  const sections: DreamDiarySections = {
    whatHappened: '',
    reflections: '',
    candidates: [],
    lastingUpdates: '',
  };

  let current: 'whatHappened' | 'reflections' | 'candidates' | 'lastingUpdates' | null = null;
  const buffers: Record<string, string[]> = { whatHappened: [], reflections: [], lastingUpdates: [] };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const dateMatch = /^\*(\d{4}-\d{2}-\d{2})\*$/.exec(line.trim());
    if (dateMatch && date === null) { date = dateMatch[1]; continue; }
    if (line.startsWith('## ')) {
      if (line.includes('What Happened')) current = 'whatHappened';
      else if (line.includes('Reflections')) current = 'reflections';
      else if (line.includes('Candidates')) current = 'candidates';
      else if (line.includes('Possible Lasting Updates')) current = 'lastingUpdates';
      else current = null;
      continue;
    }
    if (current === 'candidates') {
      if (!line.trim() || line.trim() === '（无）') continue;
      const c = parseCandidateLine(line);
      if (c) sections.candidates.push(c);
      continue;
    }
    if (current) buffers[current].push(raw);
  }

  sections.whatHappened = cleanSection(buffers.whatHappened.join('\n'));
  sections.reflections = cleanSection(buffers.reflections.join('\n'));
  sections.lastingUpdates = cleanSection(buffers.lastingUpdates.join('\n'));
  return { date, ...sections };
}

/** 去掉小节正文首尾空行与占位符。 */
function cleanSection(text: string): string {
  const trimmed = text.replace(/^\s+|\s+$/g, '');
  return trimmed === '（无）' ? '' : trimmed;
}

/**
 * 解析整份 DREAMS.md，逐条返回日记条目（文件序）。
 * 无 marker 包裹 / 空文件 → 返回 []，不抛错（U6 空态兜底依赖这个行为）。
 */
export function parseDiaryEntries(content: string | null): DreamDiaryEntry[] {
  if (!content) return [];
  const entries: DreamDiaryEntry[] = [];
  let rest = content;
  for (;;) {
    const open = rest.indexOf(DREAM_ENTRY_OPEN);
    if (open < 0) break;
    const close = rest.indexOf(DREAM_ENTRY_CLOSE, open + DREAM_ENTRY_OPEN.length);
    if (close < 0) break;
    const block = rest.slice(open + DREAM_ENTRY_OPEN.length, close);
    entries.push(parseEntryBlock(block));
    rest = rest.slice(close + DREAM_ENTRY_CLOSE.length);
  }
  return entries;
}

// ── 落盘（IO，Tauri invoke）─────────────────────────────────────────────────

/** 读 DREAMS.md；文件不存在 / 读失败 → null。 */
export async function readDreamsMd(): Promise<string | null> {
  try {
    const root = await getConfigRoot();
    return await invoke<string>('read_text_file', { root, path: DREAMS_MD_PATH });
  } catch {
    return null;
  }
}

/**
 * 追加一条已拼装好的日记条目到 DREAMS.md。失败上抛——调用方
 * （orchestrator REM 阶段）捕获后记 diaryAppended=false，不阻断阶段。
 */
export async function appendDreamsEntry(entry: string): Promise<void> {
  const root = await getConfigRoot();
  const existing = await readDreamsMd();
  await invoke('write_text_file', {
    root,
    path: DREAMS_MD_PATH,
    content: appendDiaryEntry(existing, entry),
  });
}
