/**
 * mediaArtifacts.ts — 「这条消息产出了哪些媒体文件（图片 / 视频 / 音频）」的
 * **纯函数层**。
 *
 * ⭐ 为什么不新增数据源：
 *   产物路径的**唯一来源**是 `artifactDerivation.ts` 的
 *   `deriveArtifactsFromToolCalls` —— 它认 write/edit 的 `path` / `file_path`
 *   以及 bash 里**明确的**重定向写法（`> p` / `>> p` / `tee p`）。
 *   「产物」胶囊（`SessionArtifactPill`）已经在消费它。
 *   ⇒ 本模块**只做筛选与路径解析**，不新增任何生产逻辑
 *   ⇒ 内联预览与产物胶囊看到的**必然是同一批文件**。
 *
 * ⭐ 为什么不把「读文件 + 体积闸门」也放这里：
 *   那一步要打 IPC（`get_metadata` / `read_file_bytes_unrestricted`），
 *   属于**副作用**层 ⇒ 放在 `hooks/useLocalMedia.ts`。
 *   本文件保持**纯**（可单测、可在 render 里安全调用）。
 *
 * 真实数据的形状（2026-10-24 读 `~/ClawDao/sessions/ceo/*.jsonl` 取证）：
 *   `{"type":"toolCall","name":"write","arguments":{"path":"/abs/path/x.png",…}}`
 *   ⇒ `arguments` 是**对象**（不是 JSON 字符串）⇒ 派生函数在实时与重载两条
 *   路径上都吃得住。
 */

import { deriveArtifactsFromToolCalls } from './artifactDerivation';
import type { ArtifactRef, ToolCallEntry } from './types';

/** 内联预览支持的媒体类型（SVG 归入 image —— 浏览器能直接渲染）。 */
export type MediaKind = 'image' | 'video' | 'audio';

/** 一条媒体产物。 */
export interface MediaArtifact {
  /** 工具调用里写的**原始路径**（可能是相对路径）。 */
  path: string;
  kind: MediaKind;
}

/**
 * 产物 kind → 媒体 kind 的映射。
 * 只有列在这里的 kind 会被内联预览；其余（file / html / markdown / code）
 * 继续由「产物」胶囊 → Dock 预览承接。
 */
const KIND_TO_MEDIA: Partial<Record<ArtifactRef['kind'], MediaKind>> = {
  image: 'image',
  svg: 'image',
  video: 'video',
  audio: 'audio',
};

/**
 * 从一条消息的工具调用里派生媒体产物。
 *
 * - 只保留 media kind（`.md` / `.yaml` / `.ts` / `.html` 等一律排除）
 * - 同一路径只留一次（write 之后再 edit 不重复出条目）
 * - 顺序 = 工具调用顺序（渲染顺序稳定）
 */
export function deriveMediaArtifacts(toolCalls?: ToolCallEntry[]): MediaArtifact[] {
  if (!toolCalls || toolCalls.length === 0) return [];
  const out: MediaArtifact[] = [];
  const seen = new Set<string>();
  for (const ref of deriveArtifactsFromToolCalls(toolCalls)) {
    const kind = KIND_TO_MEDIA[ref.kind];
    if (!kind) continue;
    const path = ref.artifactId;
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, kind });
  }
  return out;
}

/** 绝对路径（POSIX `/…` 或 Windows `C:\…` / `C:/…`）。 */
const ABSOLUTE_RE = /^(?:\/|[A-Za-z]:[\\/])/;

/** 已经是可直接显示的 URL（远程 / 内联数据 / Tauri asset）。 */
const EMBEDDED_URL_RE = /^(?:https?:|blob:|data:|asset:)/i;

/**
 * 这个 src 是不是「本地文件路径」（需要走 blob URL 那条路）。
 *
 * 远程 URL（`https://…`）、`blob:` / `data:` / `asset:` 一律**不**本地化。
 */
export function isLocalMediaSrc(src: string): boolean {
  if (!src) return false;
  const s = src.trim();
  if (!s) return false;
  if (EMBEDDED_URL_RE.test(s)) return false;
  // 纯锚点 / 片段不是文件
  if (s.startsWith('#')) return false;
  return true;
}

/**
 * 把工具调用里的原始路径解析成**候选绝对路径列表**。
 *
 * ⭐ 为什么是「列表」而不是单个值：
 *   相对路径（`outputs/poster/x.png`）的基准取决于 agent 当时的工作目录，
 *   渲染层能拿到的只有「当前应用路径」与「空间根」两个候选 ⇒
 *   **不猜**：把候选都交给调用方逐个探测（`get_metadata`），
 *   取第一个真存在的。全都不存在就渲染「不可读」chip，**绝不指向错文件**。
 *
 * 绝对路径（真实 agent 的绝大多数情况）⇒ 候选只有一个，就是它本身。
 */
export function resolveMediaPathCandidates(
  raw: string,
  baseDirs: readonly (string | null | undefined)[] = [],
): string[] {
  if (!raw) return [];
  let s = raw.trim();
  if (!s) return [];

  // markdown 的 src 会被 percent-encoding（marked 的 XSS 防护）
  // ⇒ 磁盘上的真实文件名是解码后的那个。
  try {
    s = decodeURIComponent(s);
  } catch {
    // 不是合法的 percent-encoded 串 ⇒ 保持原值
  }

  // `file:///Users/x/y.png` → `/Users/x/y.png`
  if (s.toLowerCase().startsWith('file://')) {
    s = s.slice('file://'.length);
    // Windows: `file:///C:/x` → `C:/x`
    if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
  }
  if (!s) return [];

  // `~` 交给 sidecar 的 expandHomeDir 展开（前端不猜家目录）
  if (s.startsWith('~')) return [s];

  if (ABSOLUTE_RE.test(s)) return [s];

  // 相对路径 ⇒ 逐个基准拼出候选
  const rel = s.replace(/^\.\//, '');
  const out: string[] = [];
  for (const base of baseDirs) {
    if (!base) continue;
    const trimmed = base.replace(/[\\/]+$/, '');
    if (!trimmed) continue;
    const candidate = `${trimmed}/${rel}`;
    if (!out.includes(candidate)) out.push(candidate);
  }
  return out;
}

/**
 * 内联预览的体积上限（字节）。
 *
 * ⭐ 为什么必须有闸门：`read_file_bytes_unrestricted` 是**整文件 base64**
 *   （sidecar 侧 `readFileSync(...).toString('base64')`）⇒ 一个 500MB 的视频
 *   会把渲染进程内存打爆。视频上限比图片高，是因为短视频本来就大一些。
 */
export const INLINE_MEDIA_LIMITS: Record<MediaKind, number> = {
  image: 15 * 1024 * 1024,
  audio: 15 * 1024 * 1024,
  video: 40 * 1024 * 1024,
};

/**
 * 这个体积能不能内联。
 *
 * ⚠️ `size <= 0` 视为**不能**（拿不到真实体积 ⇒ 宁可不给内联，
 *   也不要赌一把把大文件读进内存）。
 */
export function canInlineMedia(kind: MediaKind, sizeBytes: number): boolean {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return false;
  return sizeBytes <= INLINE_MEDIA_LIMITS[kind];
}

/** 人类可读的体积（用于「文件过大」提示）。 */
export function formatMediaSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}
