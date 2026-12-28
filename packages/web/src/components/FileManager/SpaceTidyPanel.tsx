/**
 * SpaceTidyPanel —— **整理**面板（plan 166 §4.26：L1 规则层 + L4 AI 整理合并）。
 *
 * ## 设计裁决（用户 2026-12-06 两轮批注，v2）
 *
 * 1. **以文件状态出发，不从建议出发**：状态机只有三个 ——
 *    `待处理 —✓ 保留→ 已保留`、`待处理 —🗑 移入垃圾箱→ 已删除`。
 *    面板页签就是这三个状态（带计数），按钮名 = 状态名，按钮 = 状态转移。
 * 2. **「整理」和「AI 整理」是同一个任务的两种引擎** ⇒ 合并成一个入口、一个列表；
 *    来源（规则 / AI 提案）用 chip 筛选，不再分两个面板。
 * 3. **旧四个按钮全部消失**：接受（规则）→ 保留；应用 → 保留；
 *    已阅 / 忽略 → 保留（对文件效果一样：文件不动 + 不再提示；
 *    「已决定 = 自动免提醒」，反悔走「重新处理」或垃圾箱）。
 * 4. **去重是集中处理**：每个重复组保留一份（sidecar `duplicateOf` 指向的那份），
 *    其余移入垃圾箱 —— 面板只提供组级动作，不做逐份挑拣。
 * 5. **保留过的文件下次扫描不再出现**（决定记 `tidyDecisions.ts` / AI 记服务端提案状态）。
 *
 * ## 必须如实显示的事（继承自两个旧面板，一条都不能丢）
 *
 * - 成稿 `skippedFinal` 个未触碰；规则扫描 `modelCalls`（恒 0）次模型调用；
 * - 索引没建过 ⇒ 明说「判不出来」，不许显示成「空间很干净」；
 * - 截断（`truncated`）如实提示；
 * - AI：token `null` ⇒ 「未回报」（不许显示 0）；排队 `skippedCount` 明说；
 *   仅提示的提案**没有"写入"语义**（保留只标记）；应用失败如实显示；
 *   **应用关闭时不会自动跑**写在脸上；
 * - 移入垃圾箱 = 30 天可还原，批量动作必须二次确认。
 *
 * ## 结构（文件长度硬阈值拆分）
 *
 * - 纯模型 / 文案：`services/space/spaceTidyShared.ts`；
 * - AI 控制区（频率 / AI 整理 / 深度整理 / **模型下拉** / 最近运行）：`SpaceTidyAiBar.tsx`；
 * - 统计卡片（待处理 / 已保留 / 已删除 / 成稿未触碰）：`SpaceTidyStats.tsx`；
 * - 底部动作区（批量条 + 确认条 + 全部动作）：`SpaceTidyActionBar.tsx`；
 * - 已保留 / 已删除两个页签：`SpaceTidyArchive.tsx`；
 * - 决定持久化：`services/space/tidyDecisions.ts`（唯一入口）。
 *
 * ## 源码守卫要点（测试钉住）
 *
 * - 删除只走既有 `deleteFiles`（单一删除机制），不自己 `invoke`；
 * - AI 提案能不能"写入"由服务端 `actionable` 决定，渲染侧不按 kind 判断；
 * - 决定持久化只走 `tidyDecisions`，不自己碰 localStorage。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { RefreshCw, X } from 'lucide-react';

import type { AppDispatch, RootState } from '../../store';
import { deleteFiles } from '../../store/slices/file.slice';
import { ensureSpaceIndexed } from '../../services/space/spaceLinks';
import {
  scanOrganizeSuggestions,
  SPACE_ORGANIZE_REASON_LABELS,
  SPACE_ORGANIZE_REASONS,
  type SpaceOrganizeScanResult,
} from '../../services/space/spaceOrganize';
import {
  applyAiProposal,
  decideAiProposal,
  fetchAiProposals,
  fetchAiRuns,
  fetchAiSettings,
  getPreferredTidyModelId,
  setPreferredTidyModelId,
  type SpaceAiFrequency,
  type SpaceAiProposal,
  type SpaceAiRun,
} from '../../services/space/spaceAiOrganize';
import { cancelTidyRun } from '../../services/space/spaceAiDispatch';
import {
  decideTidyPath,
  loadTidyDecisions,
  undecideTidyPath,
  type TidyDecisionEntry,
} from '../../services/space/tidyDecisions';
import {
  KIND_LABELS,
  label,
  PAGE_SIZE,
  type TidyConfirmKind,
  type TidyRow,
  type TidySourceFilter,
  type TidyTab,
} from '../../services/space/spaceTidyShared';
import SpaceAiClassifySection from './SpaceAiClassifySection';
import SpaceTidyActionBar from './SpaceTidyActionBar';
import SpaceTidyAiBar, { type TidyModelOption } from './SpaceTidyAiBar';
import SpaceTidyArchive from './SpaceTidyArchive';
import SpaceTidyFilters from './SpaceTidyFilters';
import SpaceTidyRow from './SpaceTidyRow';
import SpaceTidyRunningBanner from './SpaceTidyRunningBanner';
import SpaceTidyStats from './SpaceTidyStats';
import SpaceTidyTempDirs from './SpaceTidyTempDirs';
import { useTempDirs } from './useTempDirs';
import { useTidyPrepare } from './useTidyPrepare';

interface Props {
  /** 空间根（绝对路径）。 */
  rootPath: string;
  onClose: () => void;
  /** 有文件变动（移入垃圾箱 / 应用提案）后让文件树刷新。 */
  onChanged?: () => void;
  /** 点路径时打开文件（可选）。 */
  onOpenFile?: (relPath: string) => void;
  /** 「已删除」页签的「去垃圾箱还原」入口。 */
  onOpenTrash?: () => void;
}

const SpaceTidyPanel: React.FC<Props> = ({
  rootPath,
  onClose,
  onChanged,
  onOpenFile,
  onOpenTrash,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const model = useSelector((s: RootState) => s.model);

  const [scan, setScan] = useState<SpaceOrganizeScanResult | null>(null);
  const [proposals, setProposals] = useState<SpaceAiProposal[]>([]);
  const [runs, setRuns] = useState<SpaceAiRun[]>([]);
  const [frequency, setFrequency] = useState<SpaceAiFrequency>('monthly');
  const [decisions, setDecisions] = useState<Record<string, TidyDecisionEntry>>({});
  const [tab, setTab] = useState<TidyTab>('pending');
  const [srcFilter, setSrcFilter] = useState<TidySourceFilter>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<TidyConfirmKind | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /* ── 模型下拉框：默认「跟随 CEO 会话」（派工的兜底解析），换过就记住 ── */
  const llmOptions: TidyModelOption[] = useMemo(
    () => [
      { id: '', label: '跟随 CEO 会话' },
      ...model.entries
        .filter((e) => e.type === 'llm' && e.enabled)
        .map((e) => ({
          id: e.id,
          label: `${e.name} · ${e.defaultModel || e.models[0] || '（未指定模型）'}`,
        })),
    ],
    [model.entries],
  );
  const [modelPick, setModelPick] = useState<string | null>(() => getPreferredTidyModelId() ?? '');
  const selectedModelId =
    llmOptions.find((o) => o.id === modelPick)?.id ??
    ''; // 记住的条目被删/禁用 ⇒ 回落「跟随 CEO」而不是悄悄换条目
  const handleSelectModel = (id: string) => {
    setModelPick(id);
    setPreferredTidyModelId(id);
  };
  /** 显式选中的条目（'' = 跟随 CEO ⇒ 不传 model，sidecar 按员工/CEO 配置解析）。 */
  const selectedEntry = selectedModelId
    ? model.entries.find((e) => e.id === selectedModelId && e.type === 'llm' && e.enabled)
    : undefined;

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 索引还没建过 ⇒ 什么规则都判不出来 ⇒ 先补一次扫描（不是显示「很干净」）
      const [scanResult, settings, proposalList, runList] = await Promise.all([
        (async () => {
          await ensureSpaceIndexed();
          return scanOrganizeSuggestions();
        })(),
        fetchAiSettings(),
        // ⭐ 拉全量再按状态分页签（pending / acknowledged / applied / ignored / failed）
        fetchAiProposals({}),
        fetchAiRuns(10),
      ]);
      setScan(scanResult);
      setFrequency(settings.frequency);
      setProposals(proposalList);
      setRuns(runList);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
    setDecisions(loadTidyDecisions());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /* ─────────────────────────── 行模型 ─────────────────────────── */

  const ruleRows: TidyRow[] = useMemo(() => {
    const out: TidyRow[] = [];
    for (const c of scan?.candidates ?? []) {
      if (decisions[c.filePath]) continue; // 已决定（保留 / 已删除）⇒ 不再出现在待处理
      out.push({
        key: `rule:${c.filePath}`,
        src: 'rule',
        type: c.reasons[0] ?? 'empty',
        typeLabel: c.reasons.map((r) => SPACE_ORGANIZE_REASON_LABELS[r]).join(' · '),
        paths: [c.filePath],
        sub: c.duplicateOf ? `与 ${c.duplicateOf} 内容相同` : undefined,
        size: c.size,
        candidate: c,
      });
    }
    return out;
  }, [scan, decisions]);

  const aiRows: TidyRow[] = useMemo(() => {
    const out: TidyRow[] = [];
    for (const p of proposals) {
      if (p.status === 'pending' || p.status === 'failed') {
        out.push({
          key: `ai:${p.id}`,
          src: 'ai',
          type: p.kind,
          typeLabel: label(KIND_LABELS, p.kind),
          paths: p.files,
          sub:
            p.reason ||
            (p.status === 'failed' ? `上次应用失败：${p.result ?? '原因未知'}` : undefined),
          actionable: p.actionable,
          proposal: p,
        });
      }
    }
    return out;
  }, [proposals]);

  const pendingRows = useMemo(() => [...ruleRows, ...aiRows], [ruleRows, aiRows]);

  /** 类型 chips（含计数）—— 两个引擎的类型键都进这里。 */
  const typeCounts = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const r of pendingRows) {
      const cur = m.get(r.type) ?? { label: r.typeLabel, n: 0 };
      cur.n += 1;
      m.set(r.type, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  }, [pendingRows]);

  const filteredRows = useMemo(() => {
    let rows = pendingRows;
    if (srcFilter !== 'all') rows = rows.filter((r) => r.src === srcFilter);
    if (typeFilter !== 'all') rows = rows.filter((r) => r.type === typeFilter);
    return rows;
  }, [pendingRows, srcFilter, typeFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRows, safePage],
  );

  /* ── 已保留 / 已删除（文件状态机另外两态） ── */
  const keptLocal = useMemo(
    () => Object.entries(decisions).filter(([, e]) => e.d === 'kept'),
    [decisions],
  );
  const trashedLocal = useMemo(
    () => Object.entries(decisions).filter(([, e]) => e.d === 'trashed'),
    [decisions],
  );
  /** AI 提案：已决定（acknowledged / applied / legacy ignored）⇒ 状态上都是「保留」。 */
  const keptAi = useMemo(
    () => proposals.filter((p) => ['acknowledged', 'applied', 'ignored'].includes(p.status)),
    [proposals],
  );

  /* ─────────────────────────── 动作（按钮 = 状态转移） ─────────────────────────── */

  const trashPaths = useCallback(
    async (paths: string[], src: 'rule' | 'ai') => {
      if (paths.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        // ⭐ 单一删除机制：delete_entry 带 root ⇒ 进垃圾箱，30 天可还原
        await dispatch(deleteFiles({ rootPath, paths })).unwrap();
        // 逐条记录决定（decideTidyPath 一次一条）
        let map = loadTidyDecisions();
        for (const p of paths) map = decideTidyPath(p, 'trashed', src);
        setDecisions(map);
        onChanged?.();
        await reload();
      } catch (err) {
        setError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        setConfirming(null);
        setSelected(new Set());
      }
    },
    [dispatch, rootPath, onChanged, reload],
  );

  /**
   * AI 提案的「保留」语义（**必须按 kind 分支**，否则会出真事故）：
   * - `trash-files` 的「保留」= **不删** ⇒ 提案记 `ignored`（绝不能 apply，那会真删）；
   * - 其余 actionable ⇒ `applyAiProposal`（真写盘）；
   * - 仅提示 ⇒ `decideAiProposal('acknowledged')`（只标记）。
   */
  const keepProposal = useCallback(async (p: SpaceAiProposal) => {
    if (p.kind === 'trash-files') {
      await decideAiProposal(p.id, 'ignored');
      return;
    }
    if (p.actionable) await applyAiProposal(p.id);
    else await decideAiProposal(p.id, 'acknowledged');
  }, []);

  /** AI 提案的「移入垃圾箱」语义：`trash-files` 走服务端 apply（进 `.trash` + 记 applied）。 */
  const trashProposal = useCallback(async (p: SpaceAiProposal) => {
    if (p.kind === 'trash-files') {
      await applyAiProposal(p.id);
      return;
    }
    try {
      await decideAiProposal(p.id, 'ignored');
    } catch {
      /* 提案状态记不上不拦删除 —— 文件状态是主真值 */
    }
    await trashPaths(p.files, 'ai');
  }, [trashPaths]);

  /** ✓ 保留：规则 = 本机记 kept；AI = 按 kind 走 keepProposal。 */
  const keepRow = useCallback(
    async (row: TidyRow) => {
      setBusy(true);
      setError(null);
      try {
        if (row.src === 'rule') {
          setDecisions(decideTidyPath(row.paths[0]!, 'kept', 'rule'));
        } else if (row.proposal) {
          await keepProposal(row.proposal);
        }
        onChanged?.();
        await reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        await reload();
      } finally {
        setBusy(false);
        setSelected(new Set());
      }
    },
    [onChanged, reload, keepProposal],
  );

  /** 🗑 移入垃圾箱（AI 行按 kind 走 trashProposal）。 */
  const trashRow = useCallback(
    async (row: TidyRow) => {
      if (row.src === 'ai' && row.proposal) {
        setBusy(true);
        setError(null);
        try {
          await trashProposal(row.proposal);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
        onChanged?.();
        await reload();
        setSelected(new Set());
        return;
      }
      await trashPaths(row.paths, row.src);
    },
    [trashPaths, trashProposal, onChanged, reload],
  );

  const keepSelected = useCallback(async () => {
    const rows = pendingRows.filter((r) => selected.has(r.key));
    setBusy(true);
    setError(null);
    try {
      for (const row of rows) {
        if (row.src === 'rule') {
          setDecisions(decideTidyPath(row.paths[0]!, 'kept', 'rule'));
        } else if (row.proposal) {
          await keepProposal(row.proposal);
        }
      }
      onChanged?.();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setBusy(false);
      setSelected(new Set());
    }
  }, [pendingRows, selected, onChanged, reload, keepProposal]);

  /** 全部保留（当前筛选下）—— AI 可执行提案会真写盘，所以同样要确认。 */
  const keepAllFiltered = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      for (const row of filteredRows) {
        if (row.src === 'rule') {
          setDecisions(decideTidyPath(row.paths[0]!, 'kept', 'rule'));
        } else if (row.proposal) {
          await keepProposal(row.proposal);
        }
      }
      onChanged?.();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }, [filteredRows, onChanged, reload, keepProposal]);

  /** AI 提案记 ignored（尽力而为：提案状态记不上不拦删除 —— 文件状态是主真值）。 */
  const ignoreProposalsOf = useCallback((rows: TidyRow[]) => {
    for (const row of rows) {
      // ⭐ trash-files 不能在这里记 ignored：它的「移入垃圾箱」要走 apply（真删）
      if (row.src === 'ai' && row.proposal && row.proposal.kind !== 'trash-files') {
        void decideAiProposal(row.proposal.id, 'ignored').catch(() => {});
      }
    }
  }, []);

  /** 一批行「移入垃圾箱」（trash-files 提案走服务端 apply，其余走既有 deleteFiles）。 */
  const trashRows = useCallback(
    async (rows: TidyRow[]) => {
      const aiTrash = rows.filter((r) => r.src === 'ai' && r.proposal?.kind === 'trash-files');
      const rest = rows.filter((r) => !(r.src === 'ai' && r.proposal?.kind === 'trash-files'));
      ignoreProposalsOf(rest);
      setBusy(true);
      setError(null);
      try {
        for (const row of aiTrash) await trashProposal(row.proposal!);
        await trashPaths(rest.flatMap((r) => r.paths), 'rule');
        onChanged?.();
        await reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        await reload();
      } finally {
        setBusy(false);
        setSelected(new Set());
        setConfirming(null);
      }
    },
    [ignoreProposalsOf, trashPaths, trashProposal, onChanged, reload],
  );

  const trashSelected = useCallback(async () => {
    await trashRows(pendingRows.filter((r) => selected.has(r.key)));
  }, [pendingRows, selected, trashRows]);

  const dedup = useCallback(async () => {
    const dup = ruleRows.filter((r) => r.candidate?.reasons.includes('duplicate'));
    await trashPaths(dup.flatMap((r) => r.paths), 'rule');
  }, [ruleRows, trashPaths]);

  /**
   * ⭐ v1.0.38 —— 手动整理入口：**不直接开干**（用户 2026-12-08 拍板）。
   * 逻辑在 `useTidyPrepare.ts`（面板 800 行硬阈值拆分）：
   * ① sidecar 建运行 + 组装任务说明（不派工）；② 跳整理员会话；
   * ③ 把说明写进输入框 ⇒ 用户可以改完再发，跑起来后随时能停。
   */
  const { preparing, handleRun, handleFrequency } = useTidyPrepare({
    selectedEntry,
    onClose,
    reload,
    setError,
    setNotice,
    setFrequency,
  });

  /** ⭐ §4.36 —— 临时目录页签的数据与动作（页签标签要显示目录数 ⇒ 面板必须拿到同一份）。 */
  const tempDirs = useTempDirs({ rootPath, onChanged, onDone: reload });

  /** 用户主动取消一轮在飞的整理（幂等；不取消会一直占着 running，挡住下一次）。 */
  const handleCancelRun = async (runId: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await cancelTidyRun(runId);
      if (!r.ok) setError(r.error ?? '取消失败');
      else setNotice('已取消这轮整理');
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const noIndex = scan !== null && scan.indexedFiles === 0;
  const dupCount = ruleRows.filter((r) => r.candidate?.reasons.includes('duplicate')).length;
  const selectedRows = pendingRows.filter((r) => selected.has(r.key));
  /** 在飞的整理（服务端真值：kb_ai_runs.status = running）。 */
  const runningRun = runs.find((r) => r.status === 'running') ?? null;

  /* ─────────────────────────── 渲染 ─────────────────────────── */

  const toggleSelected = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={onClose}
      data-testid="space-tidy-panel"
    >
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-[52rem] max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部：标题 + 图标按钮（关闭用 icon，不再是一排文字按钮） */}
        <div className="flex items-center gap-2 mb-3">
          <h3 className="text-sm font-medium text-claude-text">整理</h3>
          <span className="text-[11px] text-claude-textSecondary">
            规则 + AI 提案 · 删除进垃圾箱，30 天可还原
          </span>
          <div className="flex-1" />
          <button
            onClick={() => void reload()}
            disabled={loading}
            title="重新扫描规则层（零模型成本）"
            aria-label="重新扫描"
            className="p-1.5 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            data-testid="tidy-close"
            className="p-1.5 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 统计卡片（demo v2 落地补齐，拆分单元） */}
        <SpaceTidyStats
          pending={pendingRows.length}
          kept={keptLocal.length + keptAi.length}
          trashed={trashedLocal.length}
          skippedFinal={scan?.skippedFinal ?? 0}
        />

        {/* 如实数字：一行说完，不再是两段长文 */}
        <p className="text-[11px] text-claude-textSecondary mb-2 leading-relaxed">
          索引 <b className="text-claude-text">{scan?.indexedFiles ?? 0}</b> 个文件 · 待处理{' '}
          <b className="text-claude-text">{pendingRows.length}</b> 条（规则 {ruleRows.length} / AI{' '}
          {aiRows.length}）· 成稿 <b className="text-claude-text">{scan?.skippedFinal ?? 0}</b>{' '}
          个未触碰 · 规则扫描模型调用 <b className="text-claude-text">{scan?.modelCalls ?? 0}</b> 次
          {scan && scan.skippedUseful > 0
            ? ` · 另有 ${scan.skippedUseful} 个你标过「有用」的旧文件被跳过`
            : ''}
          {scan && !noIndex && scan.ruleCounts
            ? ` · ${SPACE_ORGANIZE_REASONS.filter((r) => scan.ruleCounts[r] > 0)
                .map((r) => `${SPACE_ORGANIZE_REASON_LABELS[r]} ${scan.ruleCounts[r]}`)
                .join(' / ') || '规则层没有命中'}（孤立草稿按 ${scan.staleDays} 天未修改判定）`
            : ''}
        </p>

        {scan?.truncated && (
          <div className="mb-2 px-2 py-1 text-xs rounded bg-amber-500/10 text-amber-600">
            候选超过上限，只列了前 {scan.maxCandidates} 个（{scan.truncatedBy}）——
            剩下的下次扫描会再出现。
          </div>
        )}

        {error && (
          <div className="mb-2 px-2 py-1 text-xs rounded bg-red-500/10 text-red-500">{error}</div>
        )}
        {notice && (
          <div className="mb-2 px-2 py-1 text-xs rounded bg-claude-surfaceInset text-claude-textSecondary">
            {notice}
          </div>
        )}

        {/* AI 整理控制区（拆分单元）：频率 / AI 整理 / 深度整理 / 模型下拉（demo v2 modelbar） */}
        <SpaceTidyAiBar
          frequency={frequency}
          preparing={preparing}
          models={llmOptions}
          selectedModelId={selectedModelId}
          onSelectModel={handleSelectModel}
          runs={runs}
          onFrequency={(f) => void handleFrequency(f)}
          onRun={(t) => void handleRun(t)}
        />

        {/* ⭐ v1.0.38 —— 在飞的整理（prepare 之后还没发 / 正在跑）：给一个取消入口。
            不取消的话那条 running 会一直占着，挡住下一次整理（最长到 1 小时才被回收）。 */}
        {runningRun && (
          <SpaceTidyRunningBanner
            run={runningRun}
            busy={busy}
            onCancel={(runId) => void handleCancelRun(runId)}
          />
        )}

        {/* 状态页签 = 文件状态机；⭐ §4.36 临时目录页签夹在「已保留」与「已删除」之间 */}
        <div className="flex items-center gap-1 mb-2 border-b border-claude-border">
          {(
            [
              ['pending', `待处理（${pendingRows.length}）`],
              ['kept', `已保留（${keptLocal.length + keptAi.length}）`],
              ['temp', `临时目录（${tempDirs.existing.length}）`],
              ['trashed', `已删除（${trashedLocal.length}）`],
            ] as const
          ).map(([t, text]) => (
            <button
              key={t}
              data-testid={`tidy-tab-${t}`}
              onClick={() => {
                setTab(t);
                setPage(1);
                setSelected(new Set());
              }}
              className={`px-3 py-1.5 text-xs -mb-px border-b-2 ${
                tab === t
                  ? 'border-claude-accent text-claude-text'
                  : 'border-transparent text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {text}
            </button>
          ))}
          <div className="flex-1" />
          {tab === 'pending' && dupCount > 0 && (
            <button
              onClick={() => setConfirming('dedup')}
              disabled={busy}
              className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40 mb-1"
              title={`每组保留一份（sidecar 指向的原件），其余 ${dupCount} 个移入垃圾箱（30 天可还原）`}
            >
              去重（每组保留一份，其余删除）
            </button>
          )}
        </div>

        {/* 主体 */}
        <div className="flex-1 overflow-auto border border-claude-border rounded">
          {loading ? (
            <div className="p-4 text-xs text-claude-textSecondary">扫描中…</div>
          ) : noIndex && tab === 'pending' ? (
            <div className="p-4 text-xs text-claude-textSecondary">
              索引还没建过 —— 整理建议全部来自索引，这时**一条都判不出来**（不是「空间很干净」）。
              请稍等 watcher / 定时任务建好索引，或点「重新扫描」。
            </div>
          ) : tab === 'pending' ? (
            <>
              {/* 来源 + 类型 chips（拆分单元） */}
              <SpaceTidyFilters
                srcFilter={srcFilter}
                typeFilter={typeFilter}
                typeCounts={typeCounts}
                onSrc={(s) => {
                  setSrcFilter(s);
                  setPage(1);
                }}
                onType={(t) => {
                  setTypeFilter(t);
                  setPage(1);
                }}
              />

              {pageRows.length === 0 ? (
                <div className="p-4 text-xs text-claude-textSecondary">
                  没有待处理的条目 —— 知识库已按当前规则判定完毕。
                </div>
              ) : (
                <ul className="divide-y divide-claude-border">
                  {pageRows.map((row) => (
                    <SpaceTidyRow
                      key={row.key}
                      row={row}
                      selected={selected.has(row.key)}
                      busy={busy}
                      onToggle={toggleSelected}
                      onKeep={(r) => void keepRow(r)}
                      onTrash={(r) => void trashRow(r)}
                      onOpenFile={onOpenFile}
                    />
                  ))}
                </ul>
              )}

              {/* 分页 */}
              {pageCount > 1 && (
                <div className="flex items-center justify-center gap-2 py-2 text-xs text-claude-textSecondary">
                  <button
                    data-testid="tidy-page-prev"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2 py-0.5 rounded border border-claude-border disabled:opacity-40"
                  >
                    上一页
                  </button>
                  <span>
                    第 {safePage} / {pageCount} 页 · 共 {filteredRows.length} 条
                  </span>
                  <button
                    data-testid="tidy-page-next"
                    disabled={safePage >= pageCount}
                    onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                    className="px-2 py-0.5 rounded border border-claude-border disabled:opacity-40"
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          ) : tab === 'temp' ? (
            /* ⭐ §4.36 —— 临时目录页签：整目录删除（含没进索引的文件） */
            <SpaceTidyTempDirs {...tempDirs} />
          ) : (
            <SpaceTidyArchive
              tab={tab}
              keptLocal={keptLocal}
              trashedLocal={trashedLocal}
              keptAi={keptAi}
              onUndecide={(path) => setDecisions(undecideTidyPath(path))}
              onOpenFile={onOpenFile}
              onOpenTrash={onOpenTrash}
            />
          )}
        </div>

        {/* 底部：批量操作条 / 确认条 / 全部动作（拆分单元，决定逻辑留在面板） */}
        <SpaceTidyActionBar
          confirming={confirming}
          setConfirming={setConfirming}
          busy={busy}
          isPending={tab === 'pending'}
          dupCount={dupCount}
          filteredRows={filteredRows}
          selectedRows={selectedRows}
          selectedCount={selected.size}
          pageRows={pageRows}
          onDedup={() => void dedup()}
          onKeepAll={() => void keepAllFiltered()}
          onTrashAll={() => void trashRows(filteredRows)}
          onKeepSelected={() => void keepSelected()}
          onTrashSelected={() => void trashSelected()}
          onClearSelection={() => setSelected(new Set())}
          // ⭐ 真机 2026-12-08：「全选本页」必须**累加**（旧实现整页覆盖 ⇒ 翻一页就丢了上一页的选择）
          onSelectPage={() =>
            setSelected((prev) => new Set([...prev, ...pageRows.map((r) => r.key)]))
          }
        />

        {/* L2 轻量分类（默认关；行为由 space-ai-classify-section.test.tsx 守）。
            ⭐ 收进折叠块：它是进阶开关，不该和主流程抢版面（用户批注「密密麻麻」）。 */}
        <details className="mt-2 rounded border border-claude-border/60 px-2 py-1">
          <summary className="cursor-pointer text-[11px] text-claude-textSecondary select-none">
            进阶：轻量分类（L2，给每个文件写一句摘要并缓存）
          </summary>
          <div className="pt-1">
            <SpaceAiClassifySection />
          </div>
        </details>

        <div className="mt-1 text-[10px] text-claude-textSecondary">空间根：{rootPath}</div>
      </div>
    </div>
  );
};

export default SpaceTidyPanel;
