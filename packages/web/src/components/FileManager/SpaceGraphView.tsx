/**
 * SpaceGraphView —— 空间**图谱**浏览模式（plan 166 W1-5 建视图，W2-2 换数据源）。
 *
 * ## 它是什么
 *
 * plan §2 D9 / §9 Q8（用户 2026-12-05 裁决）：浏览模式**只有两个** ——
 * **文件树**（阅读 / 文件两种布局都算文件树）与**图谱**；**没有「知识库」视图**。
 *
 * 数据源是 W2-1 落地的**持久化图** `kg_graph`（`services/space/spaceKg.ts` 唯一出口）：
 * 节点 = 索引里的文件 **+ 挂在这些文件上的记忆**；边 = 显式 `[[wiki]]` / markdown 相对链接
 * **+ 记忆 → 文件**。图由 sidecar 维护，**这里只渲染**（plan D7）。
 *
 * ## ⭐ 2026-12-06 渲染层换 sigma.js v4 + graphology（用户裁决）
 *
 * 旧实现（plan W1-5 的「零依赖 SVG」）是 SVG DOM + 主线程 O(n²) 布局，两个实测硬伤：
 * ① 节点上限只能压到 400（1212 个文件画不全）；② SVG 根的 `setPointerCapture`
 * 把 click 重定向到根元素，真机点节点永远打不开文档。现在：
 * - **渲染**：`SpaceGraphCanvas.tsx`（WebGL）—— 节点数不再受布局复杂度约束，
 *   上限放宽到 sidecar 的 `SPACE_GRAPH_MAX_NODES`（2000）；
 * - **布局**：graphology ForceAtlas2 **worker**（Barnes-Hut O(n·log n)）——
 *   旧 `graphLayout.ts` 已退场，这是全仓唯一的图布局实现（单一机制）；
 * - **标签**：sigma 按缩放密度自动显隐，不再是「>120 个就全不画」的硬开关；
 * - **点击**：`clickNode` 是 WebGL 拾取，不存在 capture 吞 click 的问题。
 * 布局 / 映射的契约测试在 `sigmaGraphModel.test.ts` 与本目录测试里。
 *
 * ## 必须如实的三件事
 *
 * 1. **截断**：sidecar 的 `truncated` 为真时明说「只画了前 N 个（共 M 个）」，
 *    上限是索引服务的 2000 节点 —— **不假装画全了**。
 * 2. **孤立节点**：没有任何连边的节点是常态（刚建的笔记）。⭐ 2026-12-06 用户批注：
 *    **默认显示**孤立节点（知识库的全貌），要聚焦连边子图再手动隐藏。
 * 3. **未解析链接**：`[[以后要写的]]` 不进边集，但数量如实显示。
 *
 * ## ⚠️ 三条容易踩的规矩
 *
 * 1. **`syncedAt === null` 不是「空间是空的」** —— 它表示当前根还没有图（从没同步过 /
 *    换根后还没重新同步）。所以读回来是空 + `null` 时**先 `kg_sync` 再读一次**，
 *    否则会把「还没同步」显示成「空间里没有文件」。
 * 2. **点节点用 `path` 不是 `id`** —— id 带前缀（`file:` / `memory:`）。
 * 3. **记忆节点不可点开**（`path` 恒为 `null`）—— 点了没反应就是假能力。
 *
 * ## ⚠️ 只对空间根有效
 *
 * `kg_graph` 不接 `root`（索引永远只对 `resolveSpaceRoot()` 生效），
 * 所以调用方**必须**只在 `scope === 'space'` 时挂这个视图。返回的 `rootPath`
 * 与当前 FileManager 的 root 不一致时，这里明说「图谱画的是空间根」，
 * 免得用户以为画的是当前目录。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ensureSpaceIndexed } from '../../services/space/spaceLinks';
import { fetchKgGraph, syncKg, type KgGraphResult } from '../../services/space/spaceKg';
import SpaceGraphCanvas, { type SpaceGraphCanvasHandle } from './SpaceGraphCanvas';

/**
 * 渲染侧请求的节点上限 = sidecar 的 `SPACE_GRAPH_MAX_NODES`（2000）。
 * WebGL 渲染 + FA2 worker 布局撑得住 2000；更大的量该由 sidecar 端（聚类 / 折叠）解决，
 * 而不是在渲染侧偷偷截断。
 */
export const GRAPH_RENDER_MAX_NODES = 2000;

interface Props {
  /** 当前 FileManager 的 root（只用于和 sidecar 回报的空间根比对、提示用户）。 */
  rootPath: string;
  /** 点一个**文件**节点 → 打开那个文件（相对空间根的路径）。 */
  onOpenFile: (relPath: string) => void;
}

function sameRoot(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/[\\/]+$/, '');
  return norm(a) === norm(b);
}

const SpaceGraphView: React.FC<Props> = ({ rootPath, onOpenFile }) => {
  const [graph, setGraph] = useState<KgGraphResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ⭐ 2026-12-06 用户批注：默认「显示孤立节点」——孤立点也是知识库的一部分，
  //   看到全量才有"知识库有多大"的真实感；要聚焦连边子图再手动隐藏。
  const [showOrphans, setShowOrphans] = useState(true);
  const canvasRef = useRef<SpaceGraphCanvasHandle>(null);

  const load = useCallback(async (forceSync: boolean) => {
    setLoading(true);
    setError(null);
    try {
      // 索引可能还没建过（W1-2 的 boot 故意不做首扫）⇒ 第一次打开补一次扫描。
      await ensureSpaceIndexed();
      let g = await fetchKgGraph(GRAPH_RENDER_MAX_NODES);
      // ⭐ 当前根还没有图（首次 / 换根后）⇒ 先同步再读一次，不许把它显示成「空间是空的」
      if (forceSync || g.syncedAt === null) {
        await syncKg();
        g = await fetchKgGraph(GRAPH_RENDER_MAX_NODES);
      }
      setGraph(g);
    } catch (err) {
      setGraph(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const reload = useCallback(() => void load(false), [load]);
  const refresh = useCallback(() => void load(true), [load]);

  useEffect(() => {
    reload();
  }, [reload]);

  // ⭐ 默认显示孤立节点（用户批注 2026-12-06）；把当前可见的节点和边交给渲染层。
  const visibleNodes = useMemo(
    () => (graph ? (showOrphans ? graph.nodes : graph.nodes.filter((n) => !n.orphan)) : []),
    [graph, showOrphans],
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => (graph?.edges ?? []).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
    [graph, visibleIds],
  );

  if (loading && !graph) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-claude-textSecondary">
        正在生成图谱…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="text-sm text-red-500">图谱读取失败：{error}</div>
        <button
          onClick={reload}
          className="px-3 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
        >
          重试
        </button>
      </div>
    );
  }

  if (graph && graph.fileCount === 0 && graph.memoryCount === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center">
        <div className="text-sm text-claude-text">空间里还没有可索引的文件</div>
        <div className="text-xs text-claude-textSecondary">
          图谱的节点是空间里的 md / txt 文件；在文件树里新建一个就会出现在这里。
        </div>
      </div>
    );
  }

  if (graph && graph.nodes.length > 0 && visibleNodes.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center" data-testid="space-graph-view">
        <div className="text-sm text-claude-text">这些文件之间还没有可用的连接</div>
        <div className="text-xs text-claude-textSecondary">
          已隐藏孤立节点；{graph.nodes.length} 个节点目前全是孤立的。
        </div>
        <button
          onClick={() => setShowOrphans(true)}
          className="px-3 py-1 text-xs rounded border border-claude-border hover:text-claude-text"
        >
          显示孤立节点
        </button>
      </div>
    );
  }

  if (!graph) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-claude-textSecondary">
        还没有图谱数据
      </div>
    );
  }

  const orphanCount = graph.nodes.filter((n) => n.orphan).length;
  const rootMismatch = !sameRoot(graph.rootPath, rootPath);

  return (
    <div className="flex-1 flex flex-col overflow-hidden" data-testid="space-graph-view">
      <div className="flex items-center gap-3 px-3 py-1.5 border-b border-claude-border text-[11px] text-claude-textSecondary shrink-0">
        <span>节点 {graph.nodes.length}</span>
        <span>连边 {visibleEdges.length}</span>
        <span>孤立 {orphanCount}</span>
        <span>文件 {graph.fileCount}</span>
        {graph.memoryCount > 0 && <span>记忆 {graph.memoryCount}</span>}
        {graph.unresolvedCount > 0 && (
          <span title="写了 [[目标]] 但目标文件还没创建（写笔记时的常态），或链接逃出了空间根 —— 它们不是错误，也不进边集">
            未解析链接 {graph.unresolvedCount}
          </span>
        )}
        <div className="flex-1" />
        <button
          onClick={() => setShowOrphans((v) => !v)}
          title="孤立节点没有连边；默认显示（知识库全貌），聚焦连边子图时可隐藏"
          data-testid="graph-toggle-orphans"
          className="px-2 py-0.5 rounded border border-claude-border hover:text-claude-text"
        >
          {showOrphans ? '隐藏孤立节点' : `显示孤立节点 (${orphanCount})`}
        </button>
        <button
          onClick={() => canvasRef.current?.resetView()}
          title="把缩放 / 平移复位到整图"
          data-testid="graph-reset-view"
          className="px-2 py-0.5 rounded border border-claude-border hover:text-claude-text"
        >
          复位视图
        </button>
        <button
          onClick={reload}
          title="只重新读取已持久化的图（不重建）"
          className="px-2 py-0.5 rounded border border-claude-border hover:text-claude-text"
        >
          重新读取
        </button>
        <button
          onClick={refresh}
          title="按当前索引与记忆链接重建整张图"
          className="px-2 py-0.5 rounded border border-claude-border hover:text-claude-text"
        >
          刷新图谱
        </button>
      </div>

      {rootMismatch && (
        <div className="px-3 py-1.5 bg-amber-500/10 text-[11px] text-amber-600 dark:text-amber-400 shrink-0">
          图谱画的是**空间根**（{graph.rootPath}），与当前目录（{rootPath}）不同 —— 索引只覆盖空间根。
        </div>
      )}

      {graph.truncated && (
        <div className="px-3 py-1.5 bg-amber-500/10 text-[11px] text-amber-600 dark:text-amber-400 shrink-0">
          只画了前 {graph.nodes.length} 个节点（空间里共 {graph.fileCount} 个文件
          {graph.memoryCount > 0 ? ` + ${graph.memoryCount} 条记忆` : ''}）——
          上限是索引服务的 2000 节点；超出的部分没有被丢弃，只是这张图上没画。
        </div>
      )}

      <div className="flex-1 relative overflow-hidden">
        <SpaceGraphCanvas ref={canvasRef} nodes={visibleNodes} edges={visibleEdges} onOpenFile={onOpenFile} />
      </div>

      <div className="px-3 py-1.5 border-t border-claude-border text-[10px] text-claude-textSecondary shrink-0">
        <span className="text-claude-accent">●</span> 文件（点开） ·
        <span className="text-emerald-500"> ■</span> 记忆（只读） · 亮色边 = <code>[[wiki]]</code> / markdown
        链接 · 暗淡边 = 记忆引用 / 同目录 / 同标签派生 · 灰色节点 = 孤立（默认显示）。
        滚轮缩放、拖拽平移，悬停高亮邻居；标签随缩放自动显隐。
      </div>
    </div>
  );
};

export default SpaceGraphView;
