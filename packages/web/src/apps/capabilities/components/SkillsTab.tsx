/**
 * SkillsTab —— 能力中心的技能页（plan 162 重写）
 *
 * ⭐ v1.0.37 / plan 162：改成**两段式 Tab**（demo v2/v3 已确认）：
 *
 *   一级 Tab：全部 / 我的技能
 *     · 「全部」= 搜索 + 分类 chips + 列表 + 分页
 *     · 「我的技能」= 二级 Tab（我创建的 / 已安装的）+ 列表 + 分页 + 「去发布」常驻卡片
 *
 * ## 单一机制
 *
 * · 三个列表**共用** `skills/SkillRow.tsx` 一行渲染。
 * · 分页只有一套控件：`components/common/ListPagination`。
 * · Tab 条只有一套控件：`components/common/CapabilityTabs`。
 *
 * ## ⚠️ 删掉了 `selectionMode` 分支
 *
 * 原文件里有一整套「选择模式」的列表 UI（勾选 + 全选 + 计数），
 * 但**全仓没有任何调用方传 `selectionMode`** ⇒ 它是第二份列表 UI，
 * 且与正常模式的列表**长得不一样**。按仓库的「单一机制」约定删掉。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MagnifyingGlassIcon, PlusIcon, ArrowDownTrayIcon } from '@heroicons/react/24/solid';
import { safeConfirm } from '../../../services/confirmService';
import { skillService, type Skill } from '../../../services/skills/skills';
import SkillEditorModal from './SkillEditorModal';
import InstallSkillModal from './InstallSkillModal';
import { SkillRow, isUserCreatedSkill } from './skills/SkillRow';
import { SkillCard } from './skills/SkillCard';
import { SkillPublishDialog } from './skills/SkillPublishDialog';
import { CapabilityTabs } from '../../../components/common/CapabilityTabs';
import { ViewModeToggle, type ViewMode } from '../../../components/common/ViewModeToggle';
import { ListPagination, pageCountOf } from '../../../components/common/ListPagination';
import { PublishToMarketCard } from '../../../components/Marketplace/PublishToMarketCard';
import MarketplacePublishModal from '../../../components/Marketplace/MarketplacePublishModal';
import type { MarketplaceSnapshot } from '../../../services/marketplace/marketplaceTransfer';
import {
  SKILL_CREATE_PROMPT,
  SKILL_CREATOR_SKILL_ID,
  handoffAiCreate,
} from '../../../features/capabilities/aiCreateHandoff';

/** 每页条数（卡片视图 9 条 = 宽屏 3×3，避免每页太少把卡片拉得又大又空） */
export const SKILL_PAGE_SIZE = 9;

/** Default SKILL.md body for a brand-new user skill. */
const NEW_SKILL_TEMPLATE = `---
name: my-skill
description: 一句话描述该技能的作用
category: user-installed
---

# 在此写下技能的具体指令

告诉 LLM 何时调用该技能、参数如何处理、返回什么结构。
`;

type TopView = 'all' | 'mine';
type MineView = 'created' | 'installed';

export const SkillsTab: React.FC = () => {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('card');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [initialized, setInitialized] = useState(false);
  const [editor, setEditor] = useState<
    | { mode: 'create' }
    | { mode: 'edit'; skillId: string }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [topView, setTopView] = useState<TopView>('all');
  const [mineView, setMineView] = useState<MineView>('created');
  const [pages, setPages] = useState<Record<string, number>>({ all: 1, created: 1, installed: 1 });

  const [publishPickerOpen, setPublishPickerOpen] = useState(false);
  const [publishSnapshot, setPublishSnapshot] = useState<MarketplaceSnapshot | null>(null);

  useEffect(() => {
    const load = async () => {
      await skillService.init();
      setSkills(skillService.getSkills());
      setInitialized(true);
    };
    void load();
  }, []);

  // ── 集合（口径见 plan 162 §1.2 D2）────────────────────────────────
  const createdSkills = useMemo(() => skills.filter(isUserCreatedSkill), [skills]);
  const installedSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);

  const categories = useMemo(() => skillService.getCategories(), [skills]);

  /** 「全部」= 搜索 + 分类过滤后的全部技能 */
  const filteredAll = useMemo(() => {
    let result = skills;
    if (selectedCategory !== 'all') {
      result = result.filter((s) => s.category === selectedCategory);
    }
    const q = search.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.tags?.some((tag) => tag.toLowerCase().includes(q)),
      );
    }
    return result;
  }, [skills, selectedCategory, search]);

  /** 「我创建的」也受搜索影响（同一个搜索框在「我的」页同样生效） */
  const filteredCreated = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return createdSkills;
    return createdSkills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags?.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [createdSkills, search]);

  const filteredInstalled = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return installedSkills;
    return installedSkills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags?.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [installedSkills, search]);

  const setPage = (key: string, page: number) => setPages((p) => ({ ...p, [key]: page }));

  const handleToggleEnabled = useCallback(async (skill: Skill) => {
    await skillService.setSkillEnabled(skill.id, !skill.enabled);
    setSkills([...skillService.getSkills()]);
  }, []);

  const handleCreate = useCallback(() => {
    setEditor({ mode: 'create' });
  }, []);

  const handleEdit = useCallback(async (skillId: string) => {
    if (!skillService.isUserSkill(skillId)) return;
    setEditor({ mode: 'edit', skillId });
  }, []);

  const handleDelete = useCallback(async (skillId: string) => {
    if (!skillService.isUserSkill(skillId)) return;
    const skill = skillService.getSkillById(skillId);
    const ok = await safeConfirm(`确认删除用户技能「${skill?.name ?? skillId}」？该操作不可撤销。`, {
      title: '删除确认',
      kind: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const removed = await skillService.removeUserSkill(skillId);
      if (removed) {
        setSkills([...skillService.getSkills()]);
        setNotice({ kind: 'ok', text: `已删除 ${skillId}` });
      } else {
        setNotice({ kind: 'err', text: '删除失败：未找到文件' });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: `删除失败：${(err as Error).message ?? String(err)}` });
    } finally {
      setBusy(false);
    }
  }, []);

  const handleEditorSave = useCallback(
    async (id: string, content: string) => {
      setBusy(true);
      try {
        if (editor?.mode === 'create') {
          await skillService.installUserSkill(id, content);
          setNotice({ kind: 'ok', text: `已创建 ${id}` });
        } else if (editor?.mode === 'edit') {
          await skillService.updateUserSkill(editor.skillId, content);
          setNotice({ kind: 'ok', text: `已更新 ${id}` });
        }
        setSkills([...skillService.getSkills()]);
        setEditor(null);
      } catch (err) {
        setNotice({ kind: 'err', text: `保存失败：${(err as Error).message ?? String(err)}` });
      } finally {
        setBusy(false);
      }
    },
    [editor],
  );

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!initialized) {
    return (
      <div className="flex items-center justify-center h-32 text-claude-textSecondary">
        加载技能中...
      </div>
    );
  }

  /** 渲染一个技能列表（分页）——卡片 / 列表两种形态共用同一份分页与动作 */
  const renderList = (
    list: Skill[],
    key: string,
    opts: { userOnly?: boolean; withToggle?: boolean } = {},
  ) => {
    const page = Math.min(pages[key] || 1, pageCountOf(list.length, SKILL_PAGE_SIZE));
    const slice = list.slice((page - 1) * SKILL_PAGE_SIZE, page * SKILL_PAGE_SIZE);
    const itemProps = (skill: Skill) => ({
      skill,
      onToggleEnabled: opts.withToggle ? handleToggleEnabled : undefined,
      onEdit:
        opts.userOnly && skillService.isUserSkill(skill.id)
          ? (s: Skill) => void handleEdit(s.id)
          : undefined,
      onDelete:
        opts.userOnly && skillService.isUserSkill(skill.id)
          ? (s: Skill) => void handleDelete(s.id)
          : undefined,
    });
    return (
      <>
        <div className="flex-1 overflow-y-auto">
          {slice.length === 0 ? (
            <div className="px-3 py-3 text-sm text-claude-textSecondary text-center">
              这里还没有内容
            </div>
          ) : viewMode === 'card' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 content-start p-1">
              {slice.map((skill) => (
                <SkillCard key={skill.id} {...itemProps(skill)} />
              ))}
            </div>
          ) : (
            slice.map((skill) => <SkillRow key={skill.id} {...itemProps(skill)} />)
          )}
        </div>
        <ListPagination
          total={list.length}
          page={page}
          pageSize={SKILL_PAGE_SIZE}
          onPageChange={(p) => setPage(key, p)}
          emptyHint={undefined}
        />
      </>
    );
  };

  return (
    <div className="flex flex-col h-full">
      {/* 顶部：一级 Tab + 说明 + 创建 */}
      <div className="flex items-center justify-between gap-4 mb-3 flex-wrap">
        <CapabilityTabs
          testId="skill-top-tabs"
          value={topView}
          onChange={(v) => {
            setTopView(v as TopView);
            setSearch('');
            setSelectedCategory('all');
          }}
          items={[
            { value: 'all', label: '全部', count: skills.length },
            { value: 'mine', label: '我的技能' },
          ]}
        />
        <p className="text-xs text-claude-textSecondary flex-1 min-w-[180px]">
          技能是 Agent 可用的工具和能力，可以在会话中关联使用。
        </p>
        <button
          type="button"
          onClick={() => setInstallOpen(true)}
          disabled={busy}
          data-testid="skill-install-btn"
          title="从本地文件夹 / 技能包 .zip / Git 仓库安装现成的技能"
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 border border-claude-border bg-claude-surface text-claude-text rounded-lg text-sm font-medium hover:bg-claude-surface/80 disabled:opacity-50 transition-colors"
        >
          <ArrowDownTrayIcon className="w-4 h-4" />
          {t('settings.capabilities.skills.install') || '安装技能'}
        </button>
        <button
          type="button"
          onClick={handleCreate}
          disabled={busy}
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 transition-opacity"
        >
          <PlusIcon className="w-4 h-4" />
          创建新技能
        </button>
      </div>

      {/* 通知条（3 秒自动消失） */}
      {notice && (
        <div
          role="status"
          onClick={() => setNotice(null)}
          className={`mb-3 px-3 py-2 text-xs rounded-md border cursor-pointer ${
            notice.kind === 'ok'
              ? 'bg-green-500/10 border-green-500/30 text-green-700 dark:text-green-300'
              : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* 搜索框 + 浏览方式（两个一级视图共用） */}
      <div className="flex items-center gap-2 mb-3">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPages((p) => ({ ...p, all: 1, created: 1, installed: 1 }));
            }}
            placeholder={t('settings.capabilities.skills.searchPlaceholder') || '搜索技能...'}
            className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>
        <ViewModeToggle value={viewMode} onChange={setViewMode} />
      </div>

      {topView === 'all' ? (
        /* ── 一级：全部 ── */
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex flex-wrap gap-2 mb-3">
            {categories.map((cat) => (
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
                {cat.name_zh}
                {cat.id !== 'all' && (
                  <span className="ml-1 opacity-70">
                    ({skills.filter((s) => s.category === cat.id).length})
                  </span>
                )}
              </button>
            ))}
          </div>
          {renderList(filteredAll, 'all', { withToggle: true })}
        </div>
      ) : (
        /* ── 一级：我的技能 ── */
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          <div className="flex justify-end mb-3">
            <CapabilityTabs
              testId="skill-mine-tabs"
              size="secondary"
              value={mineView}
              onChange={(v) => setMineView(v as MineView)}
              items={[
                { value: 'created', label: '我创建的', count: createdSkills.length },
                { value: 'installed', label: '已安装的', count: installedSkills.length },
              ]}
            />
          </div>

          {mineView === 'created' ? (
            <div>
              {/* ⭐ 用户 2026-11-29 批注：二级 Tab 旁的「新建」与顶部「创建新技能」重复 ⇒ 删除。 */}
              <div className="flex items-center justify-between gap-3 mb-1.5">
                <h3 className="text-sm font-medium text-claude-text">我创建的</h3>
              </div>
              <p className="text-xs text-claude-textSecondary mb-2">
                存放在 ~/.clawdao/skills/ 的技能（你写的 SKILL.md）。
              </p>
              {renderList(filteredCreated, 'created', { userOnly: true })}
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between gap-3 mb-1.5">
                <h3 className="text-sm font-medium text-claude-text">已安装的</h3>
                <span className="text-xs text-claude-textSecondary">去「发现」市场可安装更多</span>
              </div>
              <p className="text-xs text-claude-textSecondary mb-2">
                当前已在本机可用、且被允许在会话中调用的技能。
              </p>
              {renderList(filteredInstalled, 'installed', { withToggle: true })}
            </div>
          )}

          {/* ⭐ 「去发布」：常驻卡片（D1 —— 不做成第三个 Tab） */}
          <PublishToMarketCard
            testId="skill-publish-card"
            description="把你写的技能发布到「发现」市场，别人一键安装即用；安装落在 ~/.clawdao/skills/<id>/SKILL.md。"
            actionLabel="发布我的技能"
            onPublish={() => setPublishPickerOpen(true)}
            checklist={[
              '名称与一句话描述 —— 决定别人搜不搜得到',
              'SKILL.md 正文 —— 随发布一起给到安装方',
              '权限清单逐项声明（安装方会再确认一次）',
              '审核：草稿 → AI 审计 → 提审',
            ]}
            aside={{
              title: '发布后的收益',
              text: '安装量 / 评分 / 收藏会回到你的技能页；可设免费或付费（由平台收款）。',
            }}
          />
        </div>
      )}

      {/* 「发布我的技能」：先选条目 + 声明权限，再进 DDN-Hub 的发布表单 */}
      <SkillPublishDialog
        open={publishPickerOpen}
        skills={createdSkills}
        onClose={() => setPublishPickerOpen(false)}
        onPublish={(snapshot) => {
          setPublishPickerOpen(false);
          setPublishSnapshot(snapshot);
        }}
      />
      <MarketplacePublishModal
        open={!!publishSnapshot}
        snapshot={publishSnapshot}
        sourceLabel="能力中心 · 技能"
        onClose={() => setPublishSnapshot(null)}
      />

      {/* 技能安装（本地文件夹 / .zip / Git 仓库·URL）—— 与「创建新技能」并列 */}
      {installOpen && (
        <InstallSkillModal
          onClose={() => setInstallOpen(false)}
          onInstalled={({ id, written, failed, registryRefreshed }) => {
            setInstallOpen(false);
            // 注册表已由 installSkillAsset 刷新（唯一一份刷新口径）——
            // 这里只把刷新后的列表读进组件状态，让列表**立刻**看到新技能。
            setSkills([...skillService.getSkills()]);
            setNotice({
              kind: failed.length > 0 || !registryRefreshed ? 'err' : 'ok',
              text:
                failed.length > 0
                  ? `已安装 ${id}，但有 ${failed.length} 个文件写入失败：${failed.join('、')}`
                  : !registryRefreshed
                    ? `已安装 ${id}，但技能列表刷新失败，请重启应用或重新加载技能后再查看`
                    : `已安装 ${id}（${written} 个文件）`,
            });
          }}
        />
      )}

      {/* 技能编辑器（创建 / 修改） */}
      {editor && (
        <SkillEditorModal
          mode={editor.mode}
          skillId={editor.mode === 'edit' ? editor.skillId : undefined}
          initialContent={editor.mode === 'create' ? NEW_SKILL_TEMPLATE : undefined}
          onClose={() => setEditor(null)}
          onSave={handleEditorSave}
          onAiCreate={() => {
            setEditor(null);
            handoffAiCreate(SKILL_CREATE_PROMPT, [SKILL_CREATOR_SKILL_ID]);
          }}
        />
      )}
    </div>
  );
};

export default SkillsTab;
