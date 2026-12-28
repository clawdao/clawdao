/**
 * `components/chat/ModelPickerPopover.tsx` —— 「铅笔 → 模型弹窗」的**唯一实现**。
 *
 * ⭐ v1.0.33 / fix-52（用户 2026-10-31 批注）：
 *   「加一个 ✏️ icon 按钮，点击弹出模型列表，用以修改 CEO 的模型」
 *   「除了模型，还有 effort 从低到高、xhigh、max 多个档次」
 *
 * ## 和 `ModelPicker.tsx` 的关系
 *
 * `ModelPicker`（v1.0.27，零生产引用、用户明确保留）是「per-session 切换器」：
 * 选中后**自己**回写 `/api/sessions/:key/model`，把「改模型」和「改会话 JSONL」
 * 耦合在一起。而本次的两个调用方要写的是**不同东西**：
 *
 *   · CEO 头部 …… 写 `employees` 表（CEO 的默认模型）+ 当前会话 thinkingLevel
 *   · 员工设置 …… 写该员工的 `model_provider / model_name`
 *
 * ⇒ 本组件只负责**收集选择**（受控、无副作用），落库由调用方决定。
 *   这才是「一个弹窗、两处复用」的正确切法（`ModelPicker` 那套无法复用）。
 *
 * ## effort 档位
 *
 * 与 Pi SDK 的 `ThinkingLevel` 对齐：`off|minimal|low|medium|high|xhigh|max`。
 * ⚠️ `xhigh` / `max` 只有部分模型族支持；不支持时 SDK 会
 *    `clampThinkingLevel` 自动降级（不会报错）。UI 文案如实标注。
 *
 * @module components/chat/ModelPickerPopover
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { ModelEntry } from '../../services/llm';
// ⭐ v1.0.34 —— 「图像生成 / 嵌入」类模型（Ollama capabilities 已知非对话）
// 不得出现在候选里。过滤只有一份实现（`filterChatCapableEntries`），
// 放在**这个共用组件**内部 ⇒ 任何调用点都不可能漏掉（CEO 徽标 / 员工设置
// 都渲染本组件）。未知能力 fail-open：没探测到能力的模型照常显示。
import { filterChatCapableEntries } from '../../services/llm/ollamaCapabilities';
// ⭐ v1.0.40 / plan 196 P0-2 —— 「算力来源」过滤同样**只有一份实现**，且同样
// 放在这个共用组件内部（理由与上面那条完全相同：调用点漏不掉）。
// 判据 `isOfficialComputeOn` 与 resolver 第 0 步 / 总开关同源。
import {
  filterEntriesByComputeSource,
  isOfficialComputeOn,
} from '../model-management/computeSource';
import { useAppSelector } from '../../store/hooks';
import { wireProviderIdOfEntry } from '../../services/llm/employeeBinding';
import type { ChatThinkingLevel } from '../../services/chat/types';

export interface ModelPickerSelection {
  entry: ModelEntry;
  /** wire provider id（落库/下发用这一个）。 */
  providerId: string;
  /** 选中的模型 id。 */
  model: string;
}

export interface ModelPickerPopoverProps {
  /** 标题（如「选择 CEO 的模型」）。 */
  title: string;
  /** 模型目录（`state.model.entries`，调用方自己过滤 type==='llm'）。 */
  entries: ModelEntry[];
  /** 当前选中（用于打勾）。 */
  current?: { entryId?: string; model?: string };
  /**
   * 选中模型的回调。
   *
   * ⭐ v1.0.35 / plan 133 —— **可选**：`effortOnly` 模式下不渲染模型列表
   *   ⇒ 没有「选模型」这回事 ⇒ 调用方不必传（员工会话的「思考」芯片）。
   */
  onSelect?: (selection: ModelPickerSelection) => void;
  onClose: () => void;
  /** 可选：底部「管理模型…」入口。 */
  onManage?: () => void;
  /** 可选的 effort 当前值（不传 = 不渲染 effort 区）。 */
  effort?: ChatThinkingLevel;
  /** 可选：effort 变更（不传 = 不渲染 effort 区）。 */
  onEffortChange?: (level: ChatThinkingLevel) => void;
  /**
   * ⭐ v1.0.35 / plan 133 —— **只显示 effort 区**（不渲染模型列表 / 搜索框）。
   *
   * 为什么需要：员工会话（`SessionPanel`）的 composer 里**没有模型 chip**
   *   （模型归员工自己）⇒ 思考档位若也收进「＋更多」（2026-11-19 之前），
   *   删掉那个入口后就会**无处可调**。
   * ⇒ 这里给宿主一个「只开 effort」的用法 ⇒ 仍然是**同一个组件 / 同一份档位表**
   *   ⇒ 思考档位全仓**只有一个落点**（单一机制）。
   */
  effortOnly?: boolean;
  /** 定位：默认贴右下（父容器需 relative）。 */
  className?: string;
}

/**
 * effort 档位（顺序 = 从低到高；`off` 单列，因为它是「关闭」不是「更低」）。
 *
 * ⭐ v1.0.35 / plan 133 —— **导出**给宿主（员工会话的「思考」芯片）显示当前档位。
 *   ⇒ 全仓的思考档位表**只有这一份**（此前「＋更多」菜单里还有一份 `THINK_LEVELS`
 *   —— 2026-11-19 用户批注③删除该入口后，这处重复也一并消失）。
 */
export const EFFORT_LEVELS: Array<{ level: ChatThinkingLevel; label: string; hint: string }> = [
  { level: 'off', label: '关闭', hint: '不进行扩展思考' },
  { level: 'minimal', label: '极低', hint: '约 1k token' },
  { level: 'low', label: '低', hint: '约 2k token' },
  { level: 'medium', label: '中', hint: '约 8k token' },
  { level: 'high', label: '高', hint: '约 16k token' },
  { level: 'xhigh', label: 'xHigh', hint: '约 32k（部分模型）' },
  { level: 'max', label: 'Max', hint: '最大（部分模型）' },
];

export const ModelPickerPopover: React.FC<ModelPickerPopoverProps> = ({
  title,
  entries,
  current,
  onSelect,
  onClose,
  onManage,
  effort,
  onEffortChange,
  effortOnly = false,
  className,
}) => {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  /**
   * ⭐ v1.0.40 / plan 196 P0-2 —— 算力来源（**读**，无副作用）。
   *
   * ⚠️ 组件契约从「纯 props」放宽成「props + 读一次 store」：过滤必须住在
   * **共用组件内部**才可能「调用点漏不掉」（与 `filterChatCapableEntries`
   * 同款理由）。若改成由调用方传 `activeLlmId`，任何新调用点忘了传 ⇒
   * 假选择静默复活，而没有任何测试会红。
   *
   * ⚠️ 可选链是**故意**的：部分单测用只挂 `settings` reducer 的最小 store
   * 渲染本组件（见 `currentModelBadgeManage.test.tsx`）⇒ `state.model` 不存在
   * ⇒ 读不到就按「自定义算力」处理（fail-open 到旧行为，不炸渲染）。
   */
  const activeLlmId = useAppSelector((s) => s.model?.activeModelIds?.llm ?? null);
  const officialOn = isOfficialComputeOn(activeLlmId);

  useEffect(() => {
    // 打开即聚焦搜索框（与 Codex 的模型弹窗一致）
    // ⚠️ effortOnly 模式没有搜索框 ⇒ 不聚焦（否则焦点落到 null 上）。
    if (effortOnly) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [effortOnly]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    // ⭐ v1.0.40 / plan 196 P0-2 —— **先**按算力来源过滤（官方开 ⇒ 只剩官方
    // 条目；官方关 ⇒ 官方条目不列），再按能力过滤（只作用于 Ollama 系；
    // 未知能力保留），最后按搜索词分组。
    return filterChatCapableEntries(filterEntriesByComputeSource(entries, activeLlmId))
      .map((entry) => {
        const hitProvider = !q || entry.name.toLowerCase().includes(q);
        const models = (entry.models ?? []).filter(
          (m) => !q || hitProvider || m.toLowerCase().includes(q),
        );
        return { entry, models };
      })
      .filter(({ models }) => models.length > 0);
  }, [entries, q, activeLlmId]);

  return (
    <div
      className={
        'absolute right-0 top-[calc(100%+6px)] z-50 w-[340px] rounded-xl border border-claude-border ' +
        'bg-claude-surface shadow-xl overflow-hidden ' +
        (className ?? '')
      }
      // 冒泡到文档的「点空白关闭」不该把弹窗内部点击当成外部点击
      onClick={(e) => e.stopPropagation()}
      role="dialog"
      aria-label={title}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-border">
        <span className="text-xs font-semibold text-claude-text truncate">{title}</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto p-0.5 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset"
          aria-label="关闭"
        >
          <XMarkIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      {!effortOnly && (
        <div className="px-3 pt-2.5 pb-1.5">
          <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-claude-surfaceInset border border-claude-border">
            <MagnifyingGlassIcon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索服务商或模型…"
              className="w-full bg-transparent text-xs text-claude-text outline-none placeholder:text-claude-textTertiary"
            />
          </div>
        </div>
      )}

      {!effortOnly && (
      <div className="max-h-[260px] overflow-auto px-1.5 pb-1.5">
        {officialOn && (
          <div className="px-2 pt-2 pb-1 text-[10px] leading-relaxed text-claude-textTertiary">
            官方算力开启中 · 只列官方白名单模型（对全体员工生效）
          </div>
        )}
        {groups.length === 0 && (
          <div className="px-2 py-3 text-[11px] text-claude-textSecondary">
            {officialOn && !q
              // ⚠️ 官方开启却一个模型都没有 ⇒ **不是**「没有匹配项」（那会让人
              // 以为搜错了词），而是目录还没同步 / 白名单为空 —— 直说。
              ? '官方算力模型列表尚未同步（设置 → 模型 里可重新同步）'
              : '没有匹配项'}
          </div>
        )}
        {groups.map(({ entry, models }) => (
          <div key={entry.id}>
            <div className="px-2 pt-2 pb-1 text-[10px] text-claude-textTertiary truncate">
              {entry.name}
              <span className="ml-1 opacity-60">· {wireProviderIdOfEntry(entry)}</span>
            </div>
            {models.map((model) => {
              const active =
                current?.entryId === entry.id && (current?.model ?? '') === model;
              return (
                <button
                  key={`${entry.id}::${model}`}
                  type="button"
                  onClick={() =>
                    onSelect?.({ entry, providerId: wireProviderIdOfEntry(entry), model })
                  }
                  className={
                    'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-xs ' +
                    (active
                      ? 'bg-claude-accent/10 text-claude-accent font-medium'
                      : 'text-claude-text hover:bg-claude-surfaceInset')
                  }
                >
                  <span className="w-3 text-[11px] shrink-0">{active ? '●' : '○'}</span>
                  <span className="truncate">{model}</span>
                  {active && <span className="ml-auto text-[10px] shrink-0">当前</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      )}

      {onEffortChange && (
        <div className={`border-t border-claude-border px-2.5 py-2 ${effortOnly ? 'border-t-0' : ''}`}>
          <div className="text-[10px] text-claude-textTertiary mb-1.5">
            推理强度（effort）· 模型不支持时自动降级
          </div>
          <div className="flex flex-wrap gap-1">
            {EFFORT_LEVELS.map((lvl) => {
              const active = (effort ?? 'off') === lvl.level;
              return (
                <button
                  key={lvl.level}
                  type="button"
                  title={lvl.hint}
                  onClick={() => onEffortChange(lvl.level)}
                  className={
                    'px-2 py-0.5 rounded-md border text-[10.5px] ' +
                    (active
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent font-semibold'
                      : 'border-claude-border text-claude-textSecondary hover:border-claude-accent/40')
                  }
                >
                  {lvl.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {onManage && (
        <button
          type="button"
          onClick={onManage}
          className="w-full text-left px-3 py-2 border-t border-claude-border text-[11.5px] text-claude-accent hover:bg-claude-surfaceInset"
        >
          管理模型…（设置 → 模型）
        </button>
      )}
    </div>
  );
};

export default ModelPickerPopover;
