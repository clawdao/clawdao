/**
 * UnifiedSearchBox —— 目录栏上方的统一搜索入口（用户 2026-12-06 批注）。
 *
 * ## 三种搜索集中到这里
 *
 * | 分组 | 后端 | 说明 |
 * |---|---|---|
 * | 文件名 | `search_files` | **递归整个 root**（不再是旧 FileList 的「只筛当前目录」）|
 * | 全文 | `services/search/contentSearch` | 唯一的 `search_content` 出口；如实显示截断 |
 * | 语义 | `services/space/spaceVector` | 默认关；关着不 embed；远程端点会上传，必须明示 |
 *
 * 文件名与全文在输入后防抖自动跑；语义要**回车或切到该分组**才跑 ——
 * 每敲一个字都 embed 查询串是实打实的模型调用，不能默默发生。
 *
 * 单一机制：不自己 `invoke('search_content')` / `invoke('space_vector_search')`，
 * 都走既有服务层（守卫 `command-arg-contract.test.ts` 靠静态调用点对账）。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import type { FsEntry } from '../../store/slices/file.slice';
import { invoke } from '../../services/tauri';
import { searchContent, type ContentSearchResult } from '../../services/search/contentSearch';
import {
  currentEmbeddingTarget,
  fetchVectorSettings,
  fetchVectorStatus,
  indexSpaceVectors,
  searchSpaceVectors,
  setVectorEnabled,
  type SpaceVectorHit,
} from '../../services/space/spaceVector';
import type { EmbeddingTargetInfo } from '../../services/knowledgeBase/embedding';
import { useFileScope, useFileScopeState } from './index';

export type SearchTab = 'all' | 'name' | 'full' | 'vector';
type NameFilter = 'all' | 'document' | 'code';

const DOCUMENT_EXTS = new Set(['md', 'mdx', 'txt', 'rtf', 'pdf', 'doc', 'docx']);
const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java', 'sh', 'bash',
  'json', 'yaml', 'yml', 'xml', 'css', 'html', 'sql',
]);

/** 文件名分组的小筛选条（用户确认保留「全部 / 文档 / 代码」）。 */
export function matchesNameFilter(entry: FsEntry, filter: NameFilter): boolean {
  if (filter === 'all') return true;
  const ext = (entry.extension ?? '').toLowerCase();
  return filter === 'document' ? DOCUMENT_EXTS.has(ext) : CODE_EXTS.has(ext);
}

const TRUNCATED_LABEL: Record<string, string> = {
  timeout: '超时了，只搜了一部分',
  limit: '命中太多，只显示前一部分',
  files: '文件太多，只扫了一部分',
};

interface Props {
  /** 点结果 → 打开文件预览（相对 root 的路径）。 */
  onOpenFile: (relPath: string) => void;
}

const UnifiedSearchBox: React.FC<Props> = ({ onOpenFile }) => {
  const scope = useFileScope();
  const { rootPath } = useFileScopeState();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SearchTab>('all');
  const [nameFilter, setNameFilter] = useState<NameFilter>('all');
  const [nameHits, setNameHits] = useState<FsEntry[]>([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [fullResult, setFullResult] = useState<ContentSearchResult | null>(null);
  const [fullLoading, setFullLoading] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);
  const [vectorHits, setVectorHits] = useState<SpaceVectorHit[]>([]);
  const [vectorEnabled, setVectorEnabledState] = useState<boolean | null>(null);
  const [vectorIndexed, setVectorIndexed] = useState(0);
  const [vectorTarget, setVectorTarget] = useState<EmbeddingTargetInfo | null>(null);
  const [vectorLoading, setVectorLoading] = useState(false);
  const [vectorError, setVectorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameToken = useRef(0);
  const fullToken = useRef(0);
  const vectorToken = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const runName = useCallback(
    async (q: string) => {
      const token = ++nameToken.current;
      setNameLoading(true);
      setNameError(null);
      try {
        const hits = await invoke<FsEntry[]>('search_files', { root: rootPath, query: q, limit: 100 });
        if (token === nameToken.current) setNameHits(Array.isArray(hits) ? hits : []);
      } catch (err) {
        if (token === nameToken.current) {
          setNameHits([]);
          setNameError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (token === nameToken.current) setNameLoading(false);
      }
    },
    [rootPath],
  );

  const runFull = useCallback(
    async (q: string) => {
      const token = ++fullToken.current;
      setFullLoading(true);
      setFullError(null);
      try {
        const r = await searchContent({
          root: rootPath,
          query: q,
          limit: 100,
          boostRated: true,
        });
        if (token === fullToken.current) setFullResult(r);
      } catch (err) {
        if (token === fullToken.current) {
          setFullResult(null);
          setFullError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (token === fullToken.current) setFullLoading(false);
      }
    },
    [rootPath],
  );

  const reloadVectorState = useCallback(async () => {
    const settings = await fetchVectorSettings();
    setVectorEnabledState(settings.enabled);
    setVectorTarget(currentEmbeddingTarget());
    if (settings.enabled) {
      const status = await fetchVectorStatus();
      setVectorIndexed(status.vectorFileCount);
    }
  }, []);

  useEffect(() => {
    if (scope !== 'space') {
      setVectorEnabledState(null);
      return;
    }
    void reloadVectorState().catch((err) => {
      setVectorError(err instanceof Error ? err.message : String(err));
    });
  }, [scope, reloadVectorState]);

  const runVector = useCallback(
    async (q: string) => {
      if (scope !== 'space') return;
      const token = ++vectorToken.current;
      setVectorLoading(true);
      setVectorError(null);
      try {
        await reloadVectorState();
        const r = await searchSpaceVectors(q, { topK: 8 });
        if (token === vectorToken.current) {
          setVectorEnabledState(r.enabled);
          setVectorHits(r.hits);
        }
      } catch (err) {
        if (token === vectorToken.current) {
          setVectorHits([]);
          setVectorError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (token === vectorToken.current) setVectorLoading(false);
      }
    },
    [scope, reloadVectorState],
  );

  // 文件名 + 全文防抖；语义只在回车 / 切到语义页签时跑（见 handleKeyDown / switchTab）。
  useEffect(() => {
    const q = query.trim();
    if (!open || !q) {
      nameToken.current++;
      fullToken.current++;
      setNameHits([]);
      setFullResult(null);
      setNameLoading(false);
      setFullLoading(false);
      return;
    }
    const timer = setTimeout(() => {
      void runName(q);
      void runFull(q);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, open, runName, runFull]);

  const switchTab = (next: SearchTab) => {
    setTab(next);
    if ((next === 'vector' || next === 'all') && query.trim() && vectorEnabled === true) {
      void runVector(query.trim());
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = query.trim();
      setOpen(true);
      if (!q) return;
      void runName(q);
      void runFull(q);
      if (scope === 'space') void runVector(q);
    }
  };

  const enableVector = async () => {
    setBusy(true);
    setVectorError(null);
    try {
      await setVectorEnabled(true);
      await reloadVectorState();
    } catch (err) {
      setVectorError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const buildVectorIndex = async () => {
    setBusy(true);
    setVectorError(null);
    try {
      await indexSpaceVectors();
      await reloadVectorState();
      if (query.trim()) void runVector(query.trim());
    } catch (err) {
      setVectorError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const visibleNameHits = nameHits.filter((h) => matchesNameFilter(h, nameFilter));
  const fullGroups = React.useMemo(() => {
    const groups = new Map<string, Array<{ line: number; text: string }>>();
    for (const m of fullResult?.matches ?? []) {
      const hits = groups.get(m.path) ?? [];
      hits.push({ line: m.line, text: m.text });
      groups.set(m.path, hits);
    }
    return [...groups.entries()];
  }, [fullResult]);

  const nameSection = (limit?: number) => (
    <>
      {tab === 'name' && (
        <div className="flex gap-1 px-2 py-1" data-testid="search-name-filters">
          {(['all', 'document', 'code'] as NameFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setNameFilter(f)}
              className={`px-2 py-0.5 text-xs rounded ${
                nameFilter === f
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {f === 'all' ? '全部' : f === 'document' ? '文档' : '代码'}
            </button>
          ))}
        </div>
      )}
      {nameLoading && <div className="px-2 py-1 text-xs text-claude-textSecondary">搜索中…</div>}
      {nameError && <div className="px-2 py-1 text-xs text-red-500">失败：{nameError}</div>}
      {!nameLoading && !nameError && visibleNameHits.length === 0 && (
        <div className="px-2 py-1 text-xs text-claude-textSecondary">没有匹配的文件</div>
      )}
      {visibleNameHits.slice(0, limit).map((hit) => (
        <button
          key={hit.path}
          type="button"
          data-testid="search-name-hit"
          onClick={() => {
            onOpenFile(hit.path);
            setOpen(false);
          }}
          className="block w-full text-left px-2 py-1 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text"
        >
          <span className="truncate block">{hit.name}</span>
          <span className="truncate block text-[10px] text-claude-textTertiary">{hit.path}</span>
        </button>
      ))}
    </>
  );

  const fullSection = (limit?: number) => (
    <>
      {fullResult?.stats.truncated && (
        <div className="px-2 py-1 text-[11px] text-amber-600">
          {TRUNCATED_LABEL[fullResult.stats.truncatedBy ?? 'limit'] ?? '只搜了一部分'}
        </div>
      )}
      {fullLoading && <div className="px-2 py-1 text-xs text-claude-textSecondary">搜索中…</div>}
      {fullError && <div className="px-2 py-1 text-xs text-red-500">失败：{fullError}</div>}
      {!fullLoading && !fullError && fullGroups.length === 0 && (
        <div className="px-2 py-1 text-xs text-claude-textSecondary">没有匹配的内容</div>
      )}
      {fullGroups.slice(0, limit).map(([filePath, hits]) => (
        <div key={filePath} className="px-2 py-1 border-b border-claude-border last:border-0">
          <button
            type="button"
            data-testid="search-full-hit"
            onClick={() => {
              onOpenFile(filePath);
              setOpen(false);
            }}
            className="block w-full text-left text-xs text-claude-text hover:underline truncate"
          >
            {filePath}
          </button>
          {hits.slice(0, 2).map((h) => (
            <div key={h.line} className="text-[11px] text-claude-textSecondary truncate">
              {h.line}　{h.text}
            </div>
          ))}
        </div>
      ))}
    </>
  );

  const vectorSection = () => {
    if (scope !== 'space') {
      return <div className="px-2 py-1 text-xs text-claude-textSecondary">语义检索只在「空间」可用。</div>;
    }
    if (vectorEnabled !== true) {
      return (
        <div className="px-2 py-2 space-y-2">
          <div className="text-xs text-claude-textSecondary">语义检索未开启，关着的时候不调用任何模型。</div>
          {vectorTarget && !vectorTarget.isLocal && (
            <div className="text-[11px] text-amber-600">
              ⚠️ 当前端点：{vectorTarget.name}（远程）—— 开启后会把文件内容上传。
            </div>
          )}
          {!vectorTarget && (
            <div className="text-[11px] text-amber-600">没有可用的 embedding 端点，先在设置 → 模型管理里配一个。</div>
          )}
          <button
            type="button"
            data-testid="search-vector-enable"
            disabled={busy || !vectorTarget}
            onClick={() => void enableVector()}
            className="px-2 py-1 text-xs rounded bg-claude-surfaceInset text-claude-text disabled:opacity-50"
          >
            开启语义检索
          </button>
        </div>
      );
    }
    if (vectorIndexed === 0) {
      return (
        <div className="px-2 py-2 space-y-2">
          <div className="text-xs text-claude-textSecondary">已开启，但还没有向量 —— 先建一次索引。</div>
          <button
            type="button"
            data-testid="search-vector-build"
            disabled={busy}
            onClick={() => void buildVectorIndex()}
            className="px-2 py-1 text-xs rounded bg-claude-surfaceInset text-claude-text disabled:opacity-50"
          >
            立即建索引
          </button>
          <div className="text-[11px] text-claude-textSecondary">
            向量只在应用开着时更新；远程端点会上传文件内容。
          </div>
        </div>
      );
    }
    return (
      <>
        {vectorLoading && <div className="px-2 py-1 text-xs text-claude-textSecondary">搜索中…</div>}
        {vectorError && <div className="px-2 py-1 text-xs text-red-500">失败：{vectorError}</div>}
        {vectorHits.length === 0 && !vectorLoading && (
          <div className="px-2 py-1 text-xs text-claude-textSecondary">没有匹配的内容</div>
        )}
        {vectorHits.map((hit, i) => (
          <div key={`${hit.filePath ?? ''}-${hit.chunkIndex ?? i}`} className="px-2 py-1 border-b border-claude-border last:border-0">
            <div className="text-[11px] text-claude-textSecondary">
              相似度 {hit.score.toFixed(2)}
              {hit.filePath ? ` · ${hit.filePath}` : ''}
            </div>
            <div className="text-xs text-claude-text truncate">{hit.content}</div>
          </div>
        ))}
      </>
    );
  };

  const groupLabel = (label: string) => (
    <div className="px-2 py-1 text-[11px] text-claude-textSecondary bg-claude-surfaceInset">{label}</div>
  );

  return (
    <div className="relative mb-1" data-testid="unified-search" data-guide-id="files.search">
      <div className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-claude-border bg-claude-surfaceInset">
        <MagnifyingGlassIcon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder="搜索文件名 / 全文 / 语义"
          aria-label="搜索文件名 / 全文 / 语义"
          data-testid="unified-search-input"
          className="flex-1 min-w-0 bg-transparent text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none"
        />
        {open && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            title="收起搜索结果"
            className="text-xs text-claude-textSecondary hover:text-claude-text"
          >
            ✕
          </button>
        )}
      </div>
      {/* ⭐ 2026-12-06 批注「弹窗太短，拉长一些」：结果浮层从 max-h-80(320px)
          改为视口七成，让「全部」分组的三组结果一次能看到更多条；超出仍由它自己滚动。 */}
      {open && (
        <div
          data-testid="unified-search-results"
          className="absolute left-0 top-full z-30 mt-1 w-80 max-h-[70vh] overflow-auto rounded-lg border border-claude-border bg-claude-surface shadow-lg"
        >
          <div className="flex gap-1 px-2 py-1.5 border-b border-claude-border">
            {(['all', 'name', 'full', 'vector'] as SearchTab[]).map((t) => (
              <button
                key={t}
                type="button"
                data-testid={`search-tab-${t}`}
                onClick={() => switchTab(t)}
                className={`px-2 py-0.5 text-xs rounded ${
                  tab === t
                    ? 'bg-claude-accent/10 text-claude-accent'
                    : 'text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                {t === 'all' ? '全部' : t === 'name' ? '文件名' : t === 'full' ? '全文' : '语义'}
              </button>
            ))}
          </div>
          {!query.trim() && (
            <div className="px-2 py-3 text-xs text-claude-textSecondary">输入关键词，回车同时搜三种；切到「语义」单独搜。</div>
          )}
          {!!query.trim() && (tab === 'all' || tab === 'name') && (
            <>
              {tab === 'all' && groupLabel('文件名')}
              {nameSection(tab === 'all' ? 8 : undefined)}
            </>
          )}
          {!!query.trim() && (tab === 'all' || tab === 'full') && (
            <>
              {tab === 'all' && groupLabel('全文')}
              {fullSection(tab === 'all' ? 6 : undefined)}
            </>
          )}
          {!!query.trim() && (tab === 'all' || tab === 'vector') && (
            <>
              {tab === 'all' && groupLabel('语义')}
              {tab === 'all' && vectorEnabled === true && (
                <div className="px-2 py-1 text-[11px] text-claude-textSecondary">回车执行语义检索（会调用模型）</div>
              )}
              {tab === 'vector' && vectorSection()}
              {tab === 'all' && vectorEnabled === true && vectorHits.slice(0, 6).map((hit, i) => (
                <div key={`all-vec-${i}`} className="px-2 py-1 text-[11px] text-claude-textSecondary truncate">
                  {hit.filePath ?? '片段'} · {hit.score.toFixed(2)}
                </div>
              ))}
              {tab === 'all' && vectorEnabled !== true && (
                <div className="px-2 py-1 text-[11px] text-claude-textSecondary">
                  {scope === 'space' ? '未开启（切到「语义」可开启）' : '只在空间可用'}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export { UnifiedSearchBox };
