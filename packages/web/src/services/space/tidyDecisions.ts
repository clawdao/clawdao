/**
 * services/space/tidyDecisions —— **整理面板「文件状态机」的唯一持久层**
 * （plan 166 §4.26，v2 设计裁决：以文件状态出发，按钮名 = 状态名）。
 *
 * ## 状态机
 *
 * ```text
 * 待处理 —✓ 保留→ 已保留
 * 待处理 —🗑 移入垃圾箱→ 已删除
 * ```
 *
 * 决定记在本机 `localStorage`（**不是知识库真值**，与旧「忽略」同性质）：
 * 规则层扫描是**每次现算**的（零成本、无状态），不记决定 ⇒ 下次打开同一批候选又出现。
 *
 * ## 三个动词的落点
 *
 * | 按钮 | 规则层（L1） | AI 提案（L4） |
 * |---|---|---|
 * | ✓ 保留 | 记 `kept`（文件不动 + 下次扫描不再揪出） | actionable ⇒ `applyAiProposal`（写盘）；仅提示 ⇒ `decideAiProposal('acknowledged')` |
 * | 🗑 移入垃圾箱 | `deleteFiles`（进 `.trash/`，30 天可还原）+ 记 `trashed` | 同规则层 + 提案记 `ignored` |
 * | ↩ 重新处理 | 删除本地决定 ⇒ 回到待处理 | ❌ 服务端提案状态不可逆 ⇒ 不提供 |
 *
 * ## 旧「忽略列表」的迁移
 *
 * 旧面板的「忽略 / 已阅」对文件效果与「保留」一样（文件不动、提示消失），
 * 所以首次读取时把旧 `clawdao:space:organizeIgnored` 里的路径**迁移为 `kept`**，
 * 然后清掉旧键 —— 用户不丢任何已做的决定。
 *
 * @module services/space/tidyDecisions
 */

export type TidyDecision = 'kept' | 'trashed';
export type TidySource = 'rule' | 'ai';

export interface TidyDecisionEntry {
  d: TidyDecision;
  /** 决定时间（epoch ms）。 */
  at: number;
  src: TidySource;
}

/** key = 相对空间根的路径（`/` 分隔）。 */
export type TidyDecisions = Record<string, TidyDecisionEntry>;

const KEY = 'clawdao:space:tidyDecisions';
/** 旧「忽略列表」键（v2 之前的面板用；迁移后删除）。 */
const LEGACY_IGNORED_KEY = 'clawdao:space:organizeIgnored';

function sanitize(raw: unknown): TidyDecisions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: TidyDecisions = {};
  for (const [path, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!path) continue;
    if (!v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    if (e.d !== 'kept' && e.d !== 'trashed') continue;
    out[path] = { d: e.d, at: Number(e.at) || 0, src: e.src === 'ai' ? 'ai' : 'rule' };
  }
  return out;
}

function readRaw(): TidyDecisions {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    return sanitize(JSON.parse(raw));
  } catch {
    return {}; // localStorage 被禁用 / 坏 JSON ⇒ 当作没有决定，不抛
  }
}

function write(map: TidyDecisions): TidyDecisions {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    // 隐私模式等 ⇒ 决定只在本会话有效，不抛
  }
  return map;
}

/** 迁移旧「忽略列表」：有旧键且新键还没用过 ⇒ 全部并入为 `kept` 并删旧键。 */
function migrateLegacyIgnored(map: TidyDecisions): TidyDecisions {
  let legacy: string[] | null = null;
  try {
    const raw = localStorage.getItem(LEGACY_IGNORED_KEY);
    if (raw) {
      const v: unknown = JSON.parse(raw);
      if (Array.isArray(v)) legacy = v.filter((p): p is string => typeof p === 'string' && !!p);
    }
  } catch {
    legacy = null;
  }
  if (!legacy || legacy.length === 0) return map;
  const next = { ...map };
  for (const p of legacy) {
    if (!next[p]) next[p] = { d: 'kept', at: 0, src: 'rule' };
  }
  try {
    localStorage.removeItem(LEGACY_IGNORED_KEY);
  } catch {
    /* 删不掉也无妨：下次迁移是幂等的 */
  }
  return next;
}

/** 读取全部决定（含一次性旧键迁移）。 */
export function loadTidyDecisions(): TidyDecisions {
  return migrateLegacyIgnored(readRaw());
}

/** 记一条决定（已存在 ⇒ 覆盖）。返回更新后的全量。 */
export function decideTidyPath(
  filePath: string,
  d: TidyDecision,
  src: TidySource,
): TidyDecisions {
  const map = loadTidyDecisions();
  map[filePath] = { d, at: Date.now(), src };
  return write(map);
}

/** 「↩ 重新处理」：删掉决定，回到待处理。没有记录 ⇒ 幂等。 */
export function undecideTidyPath(filePath: string): TidyDecisions {
  const map = loadTidyDecisions();
  delete map[filePath];
  return write(map);
}
