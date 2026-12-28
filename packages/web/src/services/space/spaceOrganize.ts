/**
 * services/space/spaceOrganize —— **L1 整理建议在渲染进程的唯一出口**
 * （plan 166 W2-3 / D12）。
 *
 * ## L1 是什么
 *
 * D12 四层闸门里**唯一默认开着、且零模型成本**的那一层：空文件 / 内容重复 /
 * 临时产物 / 孤立草稿 / 用户标了「无用」⇒ 产出**垃圾箱建议**。
 *
 * | 层 | 模型成本 | 默认 |
 * |---|---|---|
 * | **L1（本模块）** | **零** | ✅ 开 |
 * | L2 轻量分类 | 小 | ❌ 关 |
 * | L3 深度整理 | 大 | ❌ 仅手动 |
 * | L4 AI 整理 | 中（有预算上限） | ⏱ 每周/每月 |
 *
 * ## 契约（sidecar `commands/space-organize.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_organize_scan` | `{ staleDays?, maxCandidates? }` | `SpaceOrganizeScanResult` |
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **只建议，不落盘。** 接受建议 = 走既有的 `deleteFiles` thunk（`delete_entry`
 *    带 `root` ⇒ 进垃圾箱，30 天可还原）。本模块**不删任何东西**。
 * 2. **返回值必须校验**（React #31 的教训，见 `services/space/spaceRoot.ts`）——
 *    形状不对就抛错，让面板显示错误，而不是把 `undefined` 塞进 state。
 * 3. **成稿判定不在前端重算。** sidecar 的 `deriveSpaceMaturity()` 是唯一实现；
 *    这里只把 `maturity` / `skippedFinal` 原样显示。
 *
 * ## 「忽略」已并入文件状态机（§4.26）
 *
 * 旧版在这里维护 localStorage「忽略列表」；v2 整理面板以**文件状态**出发
 * （待处理 / 已保留 / 已删除），决定（含旧「忽略」语义）统一记在
 * `tidyDecisions.ts`（首次读取会把旧键迁移为 `kept`）。本模块只负责**现算扫描**。
 */

import { invoke } from '../tauri';

/** 规则（顺序 = 建议强度，与 sidecar 的 `SPACE_ORGANIZE_REASONS` 一致）。 */
export const SPACE_ORGANIZE_REASONS = [
  'rated-useless',
  'temp-dir',
  'temp-artifact',
  'empty',
  'duplicate',
  'stale-orphan',
] as const;
export type SpaceOrganizeReason = (typeof SPACE_ORGANIZE_REASONS)[number];

export type SpaceRating = 'useful' | 'useless' | 'final';
export type SpaceMaturity = 'draft' | 'reviewed' | 'final';

export interface SpaceOrganizeCandidate {
  /** 相对空间根、`/` 分隔。 */
  filePath: string;
  reasons: SpaceOrganizeReason[];
  /** `duplicate` 时指向建议保留的那一份。 */
  duplicateOf: string | null;
  size: number;
  mtimeMs: number;
  rating: SpaceRating | null;
  maturity: SpaceMaturity;
  suggestion: 'trash';
}

export interface SpaceOrganizeScanResult {
  rootPath: string;
  indexedFiles: number;
  candidates: SpaceOrganizeCandidate[];
  ruleCounts: Record<SpaceOrganizeReason, number>;
  /** 成稿数量 —— 面板必须显示「成稿 Z 个未触碰」（plan §6 判据 5）。 */
  skippedFinal: number;
  skippedUseful: number;
  truncated: boolean;
  truncatedBy: 'maxCandidates' | null;
  staleDays: number;
  maxCandidates: number;
  /** L1 的模型调用次数（恒 0）—— plan §6 判据 6 的证据字段。 */
  modelCalls: number;
}

/** 规则的中文说明（**只在渲染侧**；sidecar 不出文案，前端也不许散落在组件里）。 */
export const SPACE_ORGANIZE_REASON_LABELS: Record<SpaceOrganizeReason, string> = {
  'rated-useless': '你标过「无用」',
  'temp-dir': '临时目录里的文件（.work / raw / tmp…）',
  'temp-artifact': '临时产物（Office 锁文件）',
  empty: '空文件',
  duplicate: '内容重复',
  'stale-orphan': '孤立草稿（久未修改、无链接、无标签）',
};

const REASONS: readonly string[] = SPACE_ORGANIZE_REASONS;
const RATINGS: readonly string[] = ['useful', 'useless', 'final'];
const MATURITIES: readonly string[] = ['draft', 'reviewed', 'final'];

function parseCandidate(raw: unknown, what: string): SpaceOrganizeCandidate {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${what} returned a non-object candidate (${typeof raw})`);
  }
  const c = raw as Record<string, unknown>;
  if (typeof c.filePath !== 'string' || c.filePath.length === 0) {
    throw new Error(`${what} returned a candidate without a filePath`);
  }
  if (!Array.isArray(c.reasons)) {
    throw new Error(`${what} returned a candidate with an invalid reasons field`);
  }
  const reasons: SpaceOrganizeReason[] = [];
  for (const r of c.reasons) {
    if (typeof r !== 'string' || !REASONS.includes(r)) {
      throw new Error(`${what} returned an unknown reason (${String(r)})`);
    }
    reasons.push(r as SpaceOrganizeReason);
  }
  if (typeof c.maturity !== 'string' || !MATURITIES.includes(c.maturity)) {
    throw new Error(`${what} returned an invalid maturity (${String(c.maturity)})`);
  }
  return {
    filePath: c.filePath,
    reasons,
    duplicateOf: typeof c.duplicateOf === 'string' ? c.duplicateOf : null,
    size: Number(c.size ?? 0),
    mtimeMs: Number(c.mtimeMs ?? 0),
    rating: typeof c.rating === 'string' && RATINGS.includes(c.rating) ? (c.rating as SpaceRating) : null,
    maturity: c.maturity as SpaceMaturity,
    suggestion: 'trash',
  };
}

function parse(raw: unknown, what: string): SpaceOrganizeScanResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${what} returned a non-object value (${typeof raw})`);
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.candidates)) {
    throw new Error(`${what} returned an invalid candidates field`);
  }
  const countsRaw = (r.ruleCounts ?? {}) as Record<string, unknown>;
  const ruleCounts = {} as Record<SpaceOrganizeReason, number>;
  for (const reason of SPACE_ORGANIZE_REASONS) {
    ruleCounts[reason] = Number(countsRaw[reason] ?? 0);
  }
  return {
    rootPath: typeof r.rootPath === 'string' ? r.rootPath : '',
    indexedFiles: Number(r.indexedFiles ?? 0),
    candidates: r.candidates.map((c) => parseCandidate(c, what)),
    ruleCounts,
    skippedFinal: Number(r.skippedFinal ?? 0),
    skippedUseful: Number(r.skippedUseful ?? 0),
    truncated: r.truncated === true,
    truncatedBy: r.truncatedBy === 'maxCandidates' ? 'maxCandidates' : null,
    staleDays: Number(r.staleDays ?? 0),
    maxCandidates: Number(r.maxCandidates ?? 0),
    modelCalls: Number(r.modelCalls ?? 0),
  };
}

export interface ScanOptions {
  /** 孤立草稿的「超期」天数（默认 180）。 */
  staleDays?: number;
  /** 候选数上限（默认 200）。 */
  maxCandidates?: number;
}

/** 跑一次 L1 扫描，拿到垃圾箱建议（**零模型调用**）。 */
export async function scanOrganizeSuggestions(
  options: ScanOptions = {},
): Promise<SpaceOrganizeScanResult> {
  // ⭐ 参数键**逐个显式写出**（命令参数契约守卫靠静态调用点对账；
  //   写成 `{ ...options }` 守卫一个键都看不见）。
  const raw = await invoke<unknown>('space_organize_scan', {
    staleDays: options.staleDays,
    maxCandidates: options.maxCandidates,
  });
  return parse(raw, 'space_organize_scan');
}
