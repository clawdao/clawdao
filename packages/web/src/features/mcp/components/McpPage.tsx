/**
 * McpPage —— 能力中心的 MCP 整页（plan 162）
 *
 * ⭐ v1.0.37 / plan 162：MCP 页改成**两段式 Tab**（demo v2/v3 已确认）：
 *
 *   一级 Tab：全部 / 我的 MCP
 *     · 「全部」  = 搜索 + 分类 chips + **默认 MCP 置顶卡片** + 卡片网格 + 分页
 *     · 「我的 MCP」= 二级 Tab（我创建的 / 已安装的）+ 列表 + 分页 + 「去发布」常驻卡片
 *
 * ## 单一机制
 *
 * · 本组件是 MCP 页的**唯一**实现 —— 能力中心（`apps/capabilities`）与
 *   设置面板（`components/SettingsPanel`）都渲染它，不存在两份列表 UI。
 * · 「默认 MCP」只有一种形态：`McpDefaultCard`（置顶卡片）。
 * · 「当前默认是谁」只由 `services/mcp/defaultServer.ts` 决定。
 * · 分页只有一套控件：`components/common/ListPagination`。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/solid';
import { mcpRegistry, type MCPServerConfig } from '../../../services/mcp';
import { SYSTEM_MCP_CATEGORIES } from '../../../services/mcp/types';
import { hydrateDefaultMcp, resolveDefaultMcpId } from '../../../services/mcp/defaultServer';
import { McpServerForm } from '../../../features/mcp/components/McpServerForm';
import { McpServerCard, authTypeLabel } from '../../../features/mcp/components/McpServerCard';
import { McpServerRow } from '../../../features/mcp/components/McpServerRow';
import { McpDefaultCard } from '../../../features/mcp/components/McpDefaultCard';
import { CapabilityTabs } from '../../../components/common/CapabilityTabs';
import { ViewModeToggle, type ViewMode } from '../../../components/common/ViewModeToggle';
import { ListPagination, pageCountOf } from '../../../components/common/ListPagination';
import { PublishToMarketCard } from '../../../components/Marketplace/PublishToMarketCard';
import MarketplacePublishModal from '../../../components/Marketplace/MarketplacePublishModal';
import { McpPublishDialog } from './McpPublishDialog';
import type { MarketplaceSnapshot } from '../../../services/marketplace/marketplaceTransfer';
import { safeConfirm } from '../../../services/confirmService';

/** 每页条数（用户指定 15 条；卡片按内容自然高度，不再靠拉伸填满） */
export const MCP_PAGE_SIZE = 15;

export interface McpPageProps {
  /** 数据变化后的回调（设置面板用它刷新统计） */
  onChange?: () => void;
}

type TopView = 'all' | 'mine';
type MineView = 'created' | 'installed';

/** 分类 id → 中文名（系统分类 + 企业级） */
const CATEGORY_LABELS: Record<string, string> = {
  ...Object.fromEntries(SYSTEM_MCP_CATEGORIES.map((c) => [c.id, c.name_zh])),
  enterprise: '企业级',
};

export const McpPage: React.FC<McpPageProps> = ({ onChange }) => {
  const { t } = useTranslation();
  const [servers, setServers] = useState<MCPServerConfig[]>([]);
  const [enterpriseServers, setEnterpriseServers] = useState<MCPServerConfig[]>([]);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [topView, setTopView] = useState<TopView>('all');
  const [mineView, setMineView] = useState<MineView>('created');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('card');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [pages, setPages] = useState<Record<string, number>>({ all: 1, created: 1, installed: 1 });

  const [selectedServer, setSelectedServer] = useState<MCPServerConfig | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingServer, setEditingServer] = useState<MCPServerConfig | null>(null);
  /** 「发布我的 MCP」：先选条目 */
  const [publishPickerOpen, setPublishPickerOpen] = useState(false);
  /** 发布正文（进 DDN-Hub 发布表单） */
  const [publishSnapshot, setPublishSnapshot] = useState<MarketplaceSnapshot | null>(null);

  useEffect(() => {
    void loadServers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadServers = useCallback(async () => {
    setLoading(true);
    await mcpRegistry.init();
    // ⭐ v1.0.41 —— 先把 sidecar 用户清单里「渲染侧不认识」的条目补进来
    //   （手工 / CLI 写进 `~/.clawdao/mcpRegistry.json` 的，例：OpenScreen）。
    //   否则它们根本不在列表里 ⇒ 搜不到、也打不开。
    //   ⚠️ 失败不抛（sidecar 未起 / 老版本没这条路由 ⇒ 只显示系统 + 本地自建）。
    await mcpRegistry.syncFromSidecar();
    // ⚠️ 必须先 hydration 再解析默认：默认存在 localStore 里，
    //    没读盘就解析 = 永远拿到清单种子（用户改的默认不生效）。
    await hydrateDefaultMcp();
    const system = mcpRegistry.getSystemServers();
    const enterprise = mcpRegistry.getEnterpriseServers();
    setServers(system);
    setEnterpriseServers(enterprise);
    setDefaultId(resolveDefaultMcpId([...system, ...enterprise]));
    setLoading(false);
  }, []);

  const allServers = useMemo(() => [...servers, ...enterpriseServers], [servers, enterpriseServers]);
  const defaultServer = useMemo(
    () => (defaultId ? allServers.find((s) => s.id === defaultId) : undefined),
    [allServers, defaultId],
  );

  // ── 「全部」：搜索 + 分类过滤后的列表（**排除置顶的默认 MCP**）────────
  const filteredAll = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allServers.filter((s) => {
      // 置顶卡片已经单独展示它了 ⇒ 列表里不再重复出现
      if (defaultId && s.id === defaultId) return false;
      if (selectedCategory !== 'all' && s.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.name_zh ?? '').toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.description_zh ?? '').toLowerCase().includes(q)
      );
    });
  }, [allServers, defaultId, selectedCategory, searchQuery]);

  // ── 「我的 MCP」两个子集 ───────────────────────────────────────────
  const createdServers = useMemo(
    () => allServers.filter((s) => s.type === 'enterprise'),
    [allServers],
  );
  const installedServers = useMemo(() => allServers.filter((s) => s.enabled), [allServers]);

  const setPage = (key: string, page: number) => {
    setPages((p) => ({ ...p, [key]: page }));
  };

  const handleDeleteEnterpriseServer = async (serverId: string) => {
    if (await safeConfirm('确定要删除这个企业 MCP 服务吗？', { title: '删除确认', kind: 'danger' })) {
      await mcpRegistry.deleteEnterpriseServer(serverId);
      await loadServers();
      onChange?.();
    }
  };

  const handleEditServer = (server: MCPServerConfig) => {
    setEditingServer(server);
    setShowAddModal(true);
  };

  const openServer = (server: MCPServerConfig) => {
    setSelectedServer(server);
  };

  /**
   * 分类 chips。
   *
   * ⚠️ 计数口径：按**全部** MCP 统计（含置顶的那个默认项），
   *   这样 chip「全部 (22)」= 一级 Tab「全部 (22)」= 分页「共 22 条（含 1 个置顶）」，
   *   三个数字一致 ⇒ 用户不会以为少了几个。
   *   （列表里只有 21 个，是因为默认的那张被提到顶上单独展示了。）
   */
  const categoryChips = useMemo(() => {
    const ids = ['all', ...new Set(allServers.map((s) => s.category))];
    return ids.map((id) => ({
      id,
      label: CATEGORY_LABELS[id] || id,
      count: id === 'all' ? allServers.length : allServers.filter((s) => s.category === id).length,
    }));
  }, [allServers]);

  const renderCards = (
    list: MCPServerConfig[],
    opts: {
      key: string;
      enterprise?: boolean;
      pinned?: number;
      /** ⭐ 用户 2026-11-29 批注：自适应填满（仅「全部」视图用，含常驻发布卡片的视图不用）。 */
      fill?: boolean;
      onEdit?: (s: MCPServerConfig) => void;
      onDelete?: (s: MCPServerConfig) => void;
    },
  ) => {
    const page = Math.min(pages[opts.key] || 1, pageCountOf(list.length, MCP_PAGE_SIZE));
    const slice = list.slice((page - 1) * MCP_PAGE_SIZE, page * MCP_PAGE_SIZE);
    if (slice.length === 0) {
      return (
        <div className="py-8 text-center text-sm text-claude-textSecondary">
          {loading ? t('common.loading') : '这里还没有内容'}
        </div>
      );
    }
    return (
      <>
        {/* ⭐ 卡片按内容自然高度，不再用 auto-rows-fr 强行拉伸（那会把卡片撑得又大又空）。
            fill 只用 flex-1 把分页推到底部；列表视图则是紧凑单行，一屏能看更多。 */}
        {viewMode === 'card' ? (
          <div className={`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 content-start ${opts.fill ? 'flex-1' : ''}`}>
            {slice.map((server) => (
              <McpServerCard
                key={server.id}
                server={server}
                defaultId={defaultId}
                categoryLabel={CATEGORY_LABELS[server.category] || server.category}
                authLabel={authTypeLabel(server.authType)}
                enterprise={opts.enterprise}
                onOpen={openServer}
                onEdit={opts.onEdit}
                onDelete={opts.onDelete}
              />
            ))}
          </div>
        ) : (
          <div className={`flex flex-col gap-1.5 content-start ${opts.fill ? 'flex-1' : ''}`}>
            {slice.map((server) => (
              <McpServerRow
                key={server.id}
                server={server}
                defaultId={defaultId}
                categoryLabel={CATEGORY_LABELS[server.category] || server.category}
                authLabel={authTypeLabel(server.authType)}
                enterprise={opts.enterprise}
                onOpen={openServer}
                onEdit={opts.onEdit}
                onDelete={opts.onDelete}
              />
            ))}
          </div>
        )}
        <ListPagination
          total={list.length + (opts.pinned ?? 0)}
          page={page}
          pageSize={MCP_PAGE_SIZE}
          pinnedCount={opts.pinned}
          onPageChange={(p) => setPage(opts.key, p)}
        />
      </>
    );
  };

  return (
    <div className="flex flex-col h-full">
      {/* 顶部：一级 Tab + 说明 + 新建 */}
      <div className="flex items-center justify-between gap-4 mb-3 flex-wrap">
        <CapabilityTabs
          testId="mcp-top-tabs"
          value={topView}
          onChange={(v) => {
            setTopView(v as TopView);
            setSearchQuery('');
            setSelectedCategory('all');
          }}
          items={[
            { value: 'all', label: '全部', count: allServers.length },
            { value: 'mine', label: '我的 MCP' },
          ]}
        />
        <p className="text-xs text-claude-textSecondary flex-1 min-w-[180px]">
          MCP 是 Agent 可连接的工具服务；可在这里配置连接信息与凭证。
        </p>
        <button
          type="button"
          onClick={() => {
            setEditingServer(null);
            setShowAddModal(true);
          }}
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accent/90 transition-colors"
        >
          <PlusIcon className="w-4 h-4" />
          新建 MCP 服务器
        </button>
      </div>

      {/* ── 一级：全部 ── */}
      {topView === 'all' ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex items-center gap-2 mb-3">
            <div className="relative flex-1">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage('all', 1);
                }}
                placeholder={t('settings.capabilities.mcp.searchPlaceholder')}
                className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
              />
            </div>
            <ViewModeToggle value={viewMode} onChange={setViewMode} />
          </div>

          <div className="flex flex-wrap gap-2 mb-3">
            {categoryChips.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.id);
                  setPage('all', 1);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  selectedCategory === cat.id
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
                }`}
              >
                {cat.label}
                <span className="ml-1.5 opacity-70">({cat.count})</span>
              </button>
            ))}
          </div>

          {/* ⭐ 用户 2026-11-29 批注：flex-col 让列表区填满可用高度、消除分页下方空白 */}
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
            {/* ⭐ 默认 MCP：列表置顶卡片（不再是独立横幅） */}
            {defaultServer && (
              <div className="mb-3 shrink-0">
                <McpDefaultCard server={defaultServer} onConfigure={openServer} />
              </div>
            )}
            {renderCards(filteredAll, {
              key: 'all',
              pinned: defaultServer ? 1 : 0,
              fill: true,
              onEdit: (s) => handleEditServer(s),
              onDelete: (s) => void handleDeleteEnterpriseServer(s.id),
            })}
          </div>
        </div>
      ) : (
        /* ── 一级：我的 MCP ── */
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          <div className="flex justify-end mb-3">
            <CapabilityTabs
              testId="mcp-mine-tabs"
              size="secondary"
              value={mineView}
              onChange={(v) => setMineView(v as MineView)}
              items={[
                { value: 'created', label: '我创建的', count: createdServers.length },
                { value: 'installed', label: '已安装的', count: installedServers.length },
              ]}
            />
          </div>

          {mineView === 'created' ? (
            <div>
              <div className="flex items-center justify-between gap-3 mb-1.5">
                <h3 className="text-sm font-medium text-claude-text">我创建的</h3>
                <button
                  type="button"
                  onClick={() => {
                    setEditingServer(null);
                    setShowAddModal(true);
                  }}
                  className="flex items-center gap-1 px-2.5 py-1 bg-claude-accent text-white rounded-md text-xs font-medium hover:bg-claude-accent/90 transition-colors"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  新建
                </button>
              </div>
              <p className="text-xs text-claude-textSecondary mb-3">
                自己接入的 MCP（含从市场装回的），可编辑、可发布到市场。
              </p>
              {renderCards(createdServers, {
                key: 'created',
                enterprise: true,
                onEdit: (s) => handleEditServer(s),
                onDelete: (s) => void handleDeleteEnterpriseServer(s.id),
              })}
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between gap-3 mb-1.5">
                <h3 className="text-sm font-medium text-claude-text">已安装的</h3>
                <span className="text-xs text-claude-textSecondary">去「发现」市场可安装更多</span>
              </div>
              <p className="text-xs text-claude-textSecondary mb-3">
                当前已在本机可用、允许在会话中调用的 MCP。
              </p>
              {renderCards(installedServers, { key: 'installed' })}
            </div>
          )}

          {/* ⭐ 「去发布」：常驻卡片（D1 —— 不做成第三个 Tab） */}
          <PublishToMarketCard
            testId="mcp-publish-card"
            description="把你接好的 MCP 发布到「发现」市场，别人填个 Key 就能用。"
            actionLabel="发布我的 MCP"
            onPublish={() => setPublishPickerOpen(true)}
            checklist={[
              '连接方式（stdio / http）与入口地址',
              '必填的 env 键名（只给键名，不给值）',
              '安装方现场填自己的 Key',
              '审核：草稿 → AI 审计 → 提审',
            ]}
            aside={{
              title: '发布后的收益',
              text: '安装量 / 评分 / 收藏会回到你的 MCP 页；可设免费或付费（由平台收款）。',
            }}
          />
        </div>
      )}

      {/* 「发布我的 MCP」：先选条目，再进 DDN-Hub 的发布表单 */}
      <McpPublishDialog
        open={publishPickerOpen}
        servers={createdServers}
        onClose={() => setPublishPickerOpen(false)}
        onPublish={(snapshot) => {
          setPublishPickerOpen(false);
          setPublishSnapshot(snapshot);
        }}
      />
      <MarketplacePublishModal
        open={!!publishSnapshot}
        snapshot={publishSnapshot}
        sourceLabel="能力中心 · MCP"
        onClose={() => setPublishSnapshot(null)}
      />

      {/* MCP 服务器表单弹窗（详情 / 安装 / 编辑三合一） */}
      {selectedServer && (
        <McpServerForm
          mode={selectedServer.type === 'enterprise' ? 'edit-enterprise' : 'install-system'}
          initial={selectedServer}
          onCancel={() => setSelectedServer(null)}
          onSubmitted={async (saved) => {
            if (saved.type === 'enterprise') {
              if (editingServer) {
                await mcpRegistry.updateEnterpriseServer(saved.id, saved);
              } else {
                await mcpRegistry.addEnterpriseServer(saved);
              }
            } else {
              mcpRegistry.updateServerEnabled(saved.id, true);
            }
            setSelectedServer(null);
            setEditingServer(null);
            await loadServers();
            onChange?.();
          }}
        />
      )}

      {/* 企业 MCP 弹窗：新建 / 编辑共用一个入口 */}
      {showAddModal && (
        <McpServerForm
          mode={editingServer ? 'edit-enterprise' : 'create-enterprise'}
          initial={editingServer ?? undefined}
          onCancel={() => {
            setShowAddModal(false);
            setEditingServer(null);
          }}
          onSubmitted={async (saved) => {
            if (editingServer) {
              await mcpRegistry.updateEnterpriseServer(saved.id, saved);
            } else {
              await mcpRegistry.addEnterpriseServer(saved);
            }
            setShowAddModal(false);
            setEditingServer(null);
            await loadServers();
            onChange?.();
          }}
        />
      )}
    </div>
  );
};

export default McpPage;
