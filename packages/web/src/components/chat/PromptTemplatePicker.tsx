/**
 * PromptTemplatePicker —— 提示词模板选择器（**组件层**）。
 *
 * ⭐ v1.0.32 / plan 071 W4：模板数据（25 条 / 9 分类）已移到
 * `./promptTemplateData.ts` ⇒ 本文件只留组件逻辑（文件长度守门）。
 *
 * ── v1.0.34 / plan 094 W3：模板面板改「单层」 ────────────────────────
 * 用户 2026-11-06 批注 ④：「默认显示『第一个类别>>』点击弹出所有类别选框」。
 *
 * 批注前：
 *   · 触发器写死「📋 模板」—— 看不出当前在哪一类；
 *   · 面板是 antd `Modal` + 9 个分类 `Tabs` ⇒ **两层**（先找 Tab，再找模板）。
 *
 * 批注后：
 *   · 触发器显示 **当前类别名 + chevron**（「📋 写作 ›」），默认 = `CATEGORY_ORDER[0]`
 *     （= 写作，与批注前的默认选中项**同一个**，不产生新旧默认割裂）；
 *   · 面板顶部 = **全部 9 个类别的选框**（带条数），下方 = 该类模板网格 ⇒ **一层**；
 *   · 搜索框保留（搜索时仍显示全库结果，并标注所属类别）。
 *
 * ⚠️ **数据一个都没加**：模板仍是 25 条 / 9 分类（`promptTemplateData.ts`），
 *    插入行为（`onPick(prompt)` → 宿主 `setInput`）也**一字未改**。
 *
 * ⚠️ **弹窗位置没动**：仍然是 antd `Modal` + `anchorBottom` 贴齐输入框顶部
 *    （那是 v1.0.34 用户自己提的诉求，不该被本轮批注顺带推翻）。
 */

/**
 * Plan 053 §3.8 — 提示词模板选择器。
 *
 * v1.0.34+ 改版（用户图3 批注）：
 *   1. 分类改成 Tab（在搜索框下面），模板以卡片网格呈现，不再是一棵
 *      默认全展开的 Tree。
 *   2. 列表页只在「搜索」时出现 —— 默认态是分类 Tab 浏览，一旦输入
 *      关键词就切成全库搜索结果。
 *   3. 弹窗底部与输入框顶部对齐（`anchorBottom`，由宿主量一次 composer
 *      的 rect 后传入；`position: absolute` 覆盖 antd 默认的
 *      `position: relative; top: 100px`，否则 `bottom` 只是相对位移）。
 *
 * ⭐ v1.0.34 / plan 094 W3 再改版（用户批注 ④）：
 *   4. Tab 改成**类别选框**（网格，9 个类别带条数）—— 一次展开就能看到全部分类，
 *      不用横向滚动找 Tab；面板由「两层」压成「一层」。
 *
 * 点选一条模板 → 回调 `onPick(prompt)` 把内容塞回输入框。
 *
 * 数据源：本地 `PROMPT_TEMPLATES` 内嵌清单（v1.0.30 起步；远程 ddn-hub
 * prompt 仓库落地后接 `loadRemoteTemplates()`）。
 *
 * @module components/chat/PromptTemplatePicker
 */

import React, { useMemo, useState } from 'react';
import { Modal, Input, Empty } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useEffect } from 'react';
import {
  listUserPrompts,
  type UserPromptTemplate,
} from '../../services/marketplace/promptLibrary';
import {
  PROMPT_TEMPLATES,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  type PromptCategory,
  type PromptTemplate,
} from './promptTemplateData';

export type { PromptCategory, PromptTemplate };

export interface PromptTemplatePickerProps {
  open: boolean;
  onClose: () => void;
  onPick: (template: PromptTemplate) => void;
  /**
   * 视口底部到「输入框顶部」的距离（px）。给了就把弹窗底边钉在那里
   * （含 8px 间隙）。不给则退回 antd 默认的居中/顶部定位。
   */
  anchorBottom?: number;
  /**
   * ⭐ v1.0.34 / plan 094 W3 —— 当前类别（**受控**）。
   *
   * 为什么必须受控：触发器按钮（宿主渲染的「📋 写作 ›」）要显示
   * **当前类别名** ⇒ 类别状态必须活在**父组件**里，触发器与面板共读同一份。
   * 不传 ⇒ 本组件自己管（内部 state），调用方不受影响（向后兼容）。
   */
  category?: PromptCategory;
  /** 当前类别变更回调（宿主要拿它去更新触发器文案）。 */
  onCategoryChange?: (category: PromptCategory) => void;
}

export const PromptTemplatePicker: React.FC<PromptTemplatePickerProps> = ({
  open,
  onClose,
  onPick,
  anchorBottom,
  category,
  onCategoryChange,
}) => {
  // 受控 / 非受控两条路都留着：宿主传 `category` ⇒ 用它；不传 ⇒ 用内部 state。
  const [innerCat, setInnerCat] = useState<PromptCategory>(CATEGORY_ORDER[0]);
  const activeCat = category ?? innerCat;
  const setActiveCat = (c: PromptCategory) => {
    setInnerCat(c);
    onCategoryChange?.(c);
  };
  const [query, setQuery] = useState('');
  const searching = query.trim().length > 0;

  // ⭐ 用户提示词库（v1.0.32 / plan 069）
  //
  //   市场导入的提示词存在这里。**每次打开都重读**而不是只在挂载时读一次 ——
  //   用户很可能刚从市场导了一条再点开模板，不重读就看不到那条，
  //   等于「存了但没有」—— 比不存更让人困惑。
  const [userTemplates, setUserTemplates] = useState<UserPromptTemplate[]>([]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void listUserPrompts().then((list) => {
      if (!cancelled) setUserTemplates(list);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  /** 内置 + 我的，合成一张可搜索的清单 */
  const allTemplates = useMemo(
    () => [...PROMPT_TEMPLATES, ...userTemplates] as PromptTemplate[],
    [userTemplates],
  );

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return allTemplates.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.prompt.toLowerCase().includes(q),
    );
  }, [query, allTemplates]);

  /** 每个类别的条数（含用户导入的）。 */
  const countByCategory = useMemo(() => {
    const m = {} as Record<string, number>;
    for (const t of allTemplates) m[t.category] = (m[t.category] ?? 0) + 1;
    return m;
  }, [allTemplates]);

  const handlePick = (tpl: PromptTemplate) => {
    onPick(tpl);
    onClose();
  };

  /** 卡片网格 —— 分类浏览与搜索结果共用同一张卡片。 */
  const renderGrid = (templates: PromptTemplate[], showCategory = false) =>
    templates.length === 0 ? (
      <Empty description="未找到匹配的模板" image={Empty.PRESENTED_IMAGE_SIMPLE} />
    ) : (
      <div className="grid grid-cols-2 gap-2">
        {templates.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => handlePick(t)}
            data-testid={`prompt-template-${t.id}`}
            className="group text-left p-3 rounded-xl border border-claude-border bg-claude-surface hover:border-claude-accent/60 hover:bg-claude-accent/5 transition-colors"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-sm font-medium text-claude-text truncate">{t.title}</span>
              <span className="text-[11px] text-claude-accent opacity-0 group-hover:opacity-100 shrink-0">
                插入 →
              </span>
            </div>
            <div className="text-xs text-claude-textSecondary line-clamp-2">{t.description}</div>
            {showCategory && (
              <div className="mt-1.5">
                <span className="text-[10px] px-1.5 py-px rounded bg-claude-surfaceInset text-claude-textTertiary">
                  {CATEGORY_LABELS[t.category]}
                </span>
              </div>
            )}
          </button>
        ))}
      </div>
    );

  // 分类**选框**（不是 Tab）—— 9 个类别一屏可见，点了就换下面的模板网格。
  const renderCategoryPicker = () => (
    <div
      className="grid grid-cols-3 gap-1.5"
      data-testid="prompt-template-category-picker"
    >
      {CATEGORY_ORDER.map((cat) => {
        const on = cat === activeCat;
        return (
          <button
            key={cat}
            type="button"
            onClick={() => setActiveCat(cat)}
            data-testid={`prompt-template-category-${cat}`}
            className={`text-left px-2 py-1.5 rounded-lg border transition-colors ${
              on
                ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                : 'border-claude-border bg-claude-surface text-claude-textSecondary hover:border-claude-accent/40'
            }`}
          >
            <span className="block text-xs truncate">{CATEGORY_LABELS[cat]}</span>
            <span className="block text-[10px] opacity-70">{countByCategory[cat] ?? 0} 条</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="提示词模板"
      width={680}
      footer={null}
      // 底部钉在输入框顶部：antd 的 .ant-modal 默认 `position: relative;
      // top: 100px`，`bottom` 在那套定位下只是相对位移 —— 必须换成
      // absolute 才真正贴到视口底部锚点。padding-bottom 归零，免得盒子
      // 底边比可见内容低 24px。
      style={
        anchorBottom != null
          ? {
              position: 'absolute',
              top: 'auto',
              bottom: anchorBottom,
              left: 0,
              right: 0,
              paddingBottom: 0,
            }
          : undefined
      }
    >
      <Input
        allowClear
        prefix={<SearchOutlined />}
        placeholder="搜索标题、描述或正文…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        data-testid="prompt-template-search"
      />

      <div className="mt-3 max-h-[52vh] overflow-y-auto pr-1">
        {searching ? (
          renderGrid(results, true)
        ) : (
          <>
            {renderCategoryPicker()}
            <div className="mt-3 mb-1.5 text-[11px] text-claude-textTertiary">
              当前类别：{CATEGORY_LABELS[activeCat]}
            </div>
            {renderGrid(allTemplates.filter((t) => t.category === activeCat))}
          </>
        )}
      </div>

      <div className="mt-3 text-xs text-claude-textTertiary">
        点击模板插入到输入框。远程市场接入留待 ddn-hub prompt 仓库上线（v1.0.31+）。
      </div>
    </Modal>
  );
};

export default PromptTemplatePicker;
export { PROMPT_TEMPLATES, CATEGORY_LABELS };
