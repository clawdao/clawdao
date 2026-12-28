/**
 * SpaceInfoPanel —— 空间右栏：**大纲 / 反向链接 / 出链 / 标签**（plan 166 W1-3）。
 *
 * ## 为什么并进文件树视图的右栏（而不是另开一个视图）
 *
 * plan §2 D9（用户 2026-12-05 裁决）：标签 / 反向链接 / 属性**并入文件树视图的右栏**，
 * 不另开视图 —— 「不拆第二个文件浏览器」。
 *
 * ## 它必须如实的三件事
 *
 * 1. **索引可能还没建过**（W1-2 的 boot 故意不做首扫）⇒ 面板第一次打开时
 *    `ensureSpaceIndexed()`；`indexed === false` 的文件显示「还没进索引」，**不假装是空的**。
 * 2. **未解析的链接要列出来**（`[[以后要写的]]` 是常态），并标明是「目标不存在」还是
 *    「逃出空间根」—— 后者是**用户写错了**，不能和前者混为一谈。
 * 3. **basename 歧义要标出来**：同名文件多个时 sidecar 取最短路径，如实标 `ambiguous`，
 *    这里给出候选，免得用户以为「就是它」。
 * 4. **评价 / 成稿只由用户点**（plan §2.2「成稿是用户给的评价，不是模型猜的」）；
 *    `maturity` 由 sidecar 派生，前端**不重算**；评价失败如实显示，不静默吞。
 *
 * ## ⚠️ 只对空间根有效
 *
 * 四条命令都不接 `root`（索引永远只对 `resolveSpaceRoot()` 生效）。
 * 所以调用方**必须**只在 `scope === 'space'` 时挂这个面板；
 * 拿「当前应用」目录的文件来问，得到的是「未索引」而不是错的数据。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ensureSpaceIndexed,
  fetchBacklinks,
  fetchFileMeta,
  fetchTags,
  type SpaceBacklinksResult,
  type SpaceEdge,
  type SpaceFileMetaResult,
  type SpaceTagEntry,
  type SpaceUnresolvedLink,
} from '../../services/space/spaceLinks';
import {
  fetchFileRating,
  rateFile,
  type SpaceFileRating,
  type SpaceRating,
} from '../../services/space/spaceRating';

interface Props {
  /** FileManager 的 root（**必须**传：用来把相对路径拼成绝对路径，交给 sidecar 做边界判定）。 */
  rootPath: string;
  /** 当前预览的文件（相对 root 的路径，或绝对路径）；`null` = 没有选中文件。 */
  filePath: string | null;
  onClose: () => void;
  /** 点一条反向链接 / 出链 → 打开那个文件（相对 root 的路径）。 */
  onOpenFile: (relPath: string) => void;
}

/**
 * ⭐ 一定要传**绝对路径**给 sidecar，不要传相对路径。
 *
 * 2026-12-05 复核指出的缺陷：只传相对路径时，「当前 FileManager 的 root 不是空间根」
 * （W0-8 迁移没跑完 / `restoreWorkspace` 给了旧值）会让**每个文件都显示「还没进索引」**
 * —— 用户以为索引坏了，而真相是问错了根。
 * 传绝对路径后由 sidecar 的 `toRelativeSpacePath` 做边界判定（它同时认原始根与 realpath），
 * 越界就抛错 ⇒ 这里显示「当前目录不是空间根」，而不是假的「未索引」。
 */
function toAbsPath(rootPath: string, filePath: string): string {
  if (/^([A-Za-z]:)?[\\/]/.test(filePath)) return filePath;
  return `${rootPath.replace(/[\\/]+$/, '')}/${filePath}`;
}

/** sidecar 的越界报错 → 用户能懂的一句话。 */
const NOT_SPACE_ROOT = '当前目录不是「空间」根 —— 索引只覆盖空间根。';

const KIND_LABEL: Record<SpaceEdge['kind'], string> = {
  wiki: '[[wiki]]',
  md: 'md 链接',
};

const UNRESOLVED_LABEL: Record<SpaceUnresolvedLink['reason'], string> = {
  missing: '目标还不存在',
  'outside-root': '逃出空间根',
};

/** 三个评价按钮（plan §2.2「文件级三态评价」）。点已选中的那个 = 清除评价。 */
const RATING_BUTTONS: { value: SpaceRating; label: string; hint: string }[] = [
  { value: 'useful', label: '有用', hint: '检索时排在没评过的前面' },
  { value: 'useless', label: '无用', hint: '检索时往后排；自动整理会优先建议清理' },
  { value: 'final', label: '成稿', hint: '定稿：自动整理与模型都不再改它，space_write 也拒绝覆盖' },
];

const MATURITY_LABEL: Record<SpaceFileRating['maturity'], string> = {
  draft: '草稿',
  reviewed: '已过目',
  final: '成稿',
};

const SpaceInfoPanel: React.FC<Props> = ({ rootPath, filePath, onClose, onOpenFile }) => {
  const [meta, setMeta] = useState<SpaceFileMetaResult | null>(null);
  const [links, setLinks] = useState<SpaceBacklinksResult | null>(null);
  const [tags, setTags] = useState<SpaceTagEntry[]>([]);
  const [rating, setRating] = useState<SpaceFileRating | null>(null);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!filePath) {
      setMeta(null);
      setLinks(null);
      setRating(null);
      return;
    }
    setLoading(true);
    setError(null);
    setRatingError(null);
    const abs = toAbsPath(rootPath, filePath);
    try {
      // 索引可能还没建过（boot 不做首扫）⇒ 第一次打开时补一次扫描
      await ensureSpaceIndexed();
      const [m, l, t, r] = await Promise.all([
        fetchFileMeta(abs),
        fetchBacklinks(abs),
        fetchTags(),
        fetchFileRating(abs),
      ]);
      setMeta(m);
      setLinks(l);
      setTags(t.tags);
      setRating(r);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // ⭐ 越界 = 「问错了根」，不是「索引坏了」，也不该显示成「还没进索引」
      setError(msg.includes('空间根之内') ? NOT_SPACE_ROOT : msg);
      setMeta(null);
      setLinks(null);
      setTags([]);
      setRating(null);
    } finally {
      setLoading(false);
    }
  }, [rootPath, filePath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 点评价按钮：已选中 ⇒ 清除；否则写入。失败如实显示（不静默吞）。 */
  const onRate = useCallback(
    async (value: SpaceRating) => {
      if (!filePath || ratingBusy) return;
      const next = rating?.rating === value ? null : value;
      setRatingBusy(true);
      setRatingError(null);
      try {
        setRating(await rateFile(toAbsPath(rootPath, filePath), next));
      } catch (err) {
        setRatingError(err instanceof Error ? err.message : String(err));
      } finally {
        setRatingBusy(false);
      }
    },
    [rootPath, filePath, rating, ratingBusy],
  );

  const notIndexed = meta !== null && !meta.indexed;

  return (
    <aside
      className="w-64 shrink-0 border-l border-claude-border overflow-auto bg-claude-bg"
      data-testid="space-info-panel"
      aria-label="空间信息"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-claude-border">
        <span className="text-xs font-medium text-claude-text">空间信息</span>
        <button
          onClick={onClose}
          className="text-xs text-claude-textSecondary hover:text-claude-text px-1"
          title="收起"
        >
          ✕
        </button>
      </div>

      {!filePath && (
        <p className="px-3 py-4 text-xs text-claude-textTertiary">选中一个文件后显示大纲、链接与标签。</p>
      )}

      {error && (
        <p className="px-3 py-3 text-xs text-red-500" role="alert">
          读取失败：{error}
        </p>
      )}

      {loading && !meta && <p className="px-3 py-3 text-xs text-claude-textTertiary">加载中…</p>}

      {filePath && meta && !error && (
        <div className="px-3 py-2 space-y-4">
          {notIndexed && (
            <p className="text-xs text-amber-600" data-testid="space-info-not-indexed">
              这个文件还没进索引（刚新建 / 刚改完，索引随后会跟上）。
            </p>
          )}

          {/* ── 评价 / 成稿（plan 166 W2-3 / W2-4）── */}
          {rating && (
            <section data-testid="space-info-rating">
              <h3 className="text-xs font-medium text-claude-textSecondary mb-1">
                我的评价
                <span className="ml-1 text-claude-textTertiary">
                  （{MATURITY_LABEL[rating.maturity]}）
                </span>
              </h3>
              <div className="flex gap-1">
                {RATING_BUTTONS.map((b) => {
                  const active = rating.rating === b.value;
                  return (
                    <button
                      key={b.value}
                      onClick={() => void onRate(b.value)}
                      disabled={ratingBusy || !rating.indexed}
                      title={b.hint}
                      aria-pressed={active}
                      className={`px-2 py-0.5 rounded text-xs border transition-colors ${
                        active
                          ? 'bg-claude-accent/10 border-claude-accent text-claude-accent'
                          : 'border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset'
                      } disabled:opacity-50`}
                    >
                      {b.label}
                    </button>
                  );
                })}
              </div>
              {!rating.indexed && (
                <p className="mt-1 text-[11px] text-amber-600">
                  还没进索引 ⇒ 暂时不能评价（索引跟上后即可）。
                </p>
              )}
              {rating.maturity === 'final' && rating.rating !== 'final' && (
                <p className="mt-1 text-[11px] text-claude-textTertiary">
                  文件 frontmatter 写了 <code>status: final</code> ⇒ 已是成稿。
                </p>
              )}
              {rating.maturity === 'final' && (
                <p className="mt-1 text-[11px] text-claude-textTertiary">
                  成稿只读：自动整理与模型都不会改它。
                </p>
              )}
              {ratingError && (
                <p className="mt-1 text-[11px] text-red-500" role="alert">
                  评价失败：{ratingError}
                </p>
              )}
            </section>
          )}

          {/* ── 大纲 ── */}
          <section>
            <h3 className="text-xs font-medium text-claude-textSecondary mb-1">大纲</h3>
            {meta.headings.length === 0 ? (
              <p className="text-xs text-claude-textTertiary">没有标题</p>
            ) : (
              <ul className="space-y-0.5">
                {meta.headings.map((h, i) => (
                  <li
                    key={`${h.line}-${i}`}
                    className="text-xs text-claude-text truncate"
                    style={{ paddingLeft: `${Math.max(0, h.level - 1) * 10}px` }}
                    title={`第 ${h.line} 行`}
                  >
                    {h.text}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ── 本文件标签 ── */}
          <section>
            <h3 className="text-xs font-medium text-claude-textSecondary mb-1">标签</h3>
            {meta.tags.length === 0 ? (
              <p className="text-xs text-claude-textTertiary">这个文件没有标签</p>
            ) : (
              <div className="flex flex-wrap gap-1" data-testid="space-info-file-tags">
                {meta.tags.map((t) => (
                  <span
                    key={t}
                    className="px-1.5 py-0.5 rounded bg-claude-surfaceInset text-xs text-claude-text"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* ── 反向链接 ── */}
          <section>
            <h3 className="text-xs font-medium text-claude-textSecondary mb-1">
              反向链接（{links?.backlinks.length ?? 0}）
            </h3>
            {!links || links.backlinks.length === 0 ? (
              <p className="text-xs text-claude-textTertiary">没有别的文件链到这里</p>
            ) : (
              <ul className="space-y-1">
                {links.backlinks.map((e, i) => (
                  <li key={`${e.from}-${e.line}-${i}`}>
                    <button
                      onClick={() => onOpenFile(e.from)}
                      className="w-full text-left text-xs text-claude-text hover:underline truncate"
                      title={`${e.from} · 第 ${e.line} 行 · ${KIND_LABEL[e.kind]}`}
                    >
                      {e.from}
                      <span className="text-claude-textTertiary"> :{e.line}</span>
                    </button>
                    {e.ambiguous && (
                      <p className="text-[11px] text-amber-600">
                        同名文件有 {e.candidates.length} 个，取了最短路径
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ── 出链 ── */}
          <section>
            <h3 className="text-xs font-medium text-claude-textSecondary mb-1">
              出链（{links?.outgoing.length ?? 0}）
            </h3>
            {!links || links.outgoing.length === 0 ? (
              <p className="text-xs text-claude-textTertiary">这个文件没有链到别的文件</p>
            ) : (
              <ul className="space-y-1">
                {links.outgoing.map((e, i) => (
                  <li key={`${e.to}-${e.line}-${i}`}>
                    <button
                      onClick={() => onOpenFile(e.to)}
                      className="w-full text-left text-xs text-claude-text hover:underline truncate"
                      title={`${e.to} · 第 ${e.line} 行 · ${KIND_LABEL[e.kind]}`}
                    >
                      {e.to}
                      <span className="text-claude-textTertiary"> :{e.line}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ── 未解析的链接 ── */}
          {links && links.unresolvedOutgoing.length > 0 && (
            <section>
              <h3 className="text-xs font-medium text-claude-textSecondary mb-1">
                未解析的链接（{links.unresolvedOutgoing.length}）
              </h3>
              <ul className="space-y-1">
                {links.unresolvedOutgoing.map((u, i) => (
                  <li key={`${u.target}-${u.line}-${i}`} className="text-xs">
                    <span className="text-claude-text">{u.target}</span>
                    <span className="text-claude-textTertiary"> :{u.line}</span>
                    <span className="ml-1 text-amber-600">（{UNRESOLVED_LABEL[u.reason]}）</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* ── 全空间标签 ── */}
          <section>
            <h3 className="text-xs font-medium text-claude-textSecondary mb-1">
              空间里的标签（{tags.length}）
            </h3>
            {tags.length === 0 ? (
              <p className="text-xs text-claude-textTertiary">空间里还没有标签</p>
            ) : (
              <ul className="space-y-0.5">
                {tags.map((t) => (
                  <li key={t.tag} className="text-xs text-claude-text flex items-center justify-between gap-2">
                    <span className="truncate">#{t.tag}</span>
                    <span className="text-claude-textTertiary shrink-0">{t.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </aside>
  );
};

export default SpaceInfoPanel;
