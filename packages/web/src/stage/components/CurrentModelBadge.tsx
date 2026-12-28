/**
 * CurrentModelBadge — 展示 CEO **实际在用**的 LLM，并提供修改入口。
 * v1.0.27-pi D 加入；v1.0.33 / fix-52 加铅笔弹窗。
 * v1.0.34 / plan 094 W3 加 `variant="composer"`（模型下拉搬进输入框）。
 *
 * 为什么存在：CEO 聊天以前会静默沿用 `Employee.modelProvider` / `modelName`
 * 指向的条目，即使那个条目已经被删除/替换。症状：用户改成 MiniMax，
 * CEO 却仍答「我在用 DeepSeek V4 Pro」（从陈旧的 `model_change` 读），
 * 最后因为旧条目没了 apiKey 而 404。
 *
 * 现在这颗徽标把三件事收在一处：
 *   1. **实际在调谁？** 走与聊天**同一条** `resolveModelConfig` 链 ⇒
 *      标签永远等于真实行为；解析不出来显示「未选择 LLM」。
 *   2. **是不是坏了？** 条目没有 apiKey ⇒ 标「缺失 Key」。
 *   3. **怎么改？** ⭐ fix-52：点 ✏️ 打开**共用**的 `ModelPickerPopover`
 *      （模型 + effort 档位），选中后写回 employees 两列
 *      （`modelProvider` = wire id）—— 与员工设置的「跟随 CEO」同一份真相。
 *
 * ⚠️ 这里**不再**提供「重置」按钮（2026-08-24 用户要求）：
 *   「跟随 CEO」的语义在员工设置里（清空两列），CEO 自己则必须显式选一个。
 *
 * ── v1.0.34 / plan 094 W3：模型下拉搬进**输入框** ─────────────────────
 *   用户 2026-11-06 批注 ③：「改成『模型』下拉框，放到输入框的位置吧」。
 *   ⇒ 加 `variant`：
 *     · `variant="header"`（默认）= 原来的样子：绿/黄/红健康点 + 文案 + ✏️。
 *     · `variant="composer"` = 输入框工具条里的**模型 chip**：
 *       「● deepseek-flash ⌄」，点开仍是**同一个** `ModelPickerPopover`。
 *   ⇒ **健康点必须保留**：它是「实际在调谁 / 是不是坏了」的唯一真相，
 *     搬位置不能把语义一起搬丢。
 *   ⇒ **弹窗只有一个实现**（`ModelPickerPopover`）—— 不新建第二份。
 */
import React, { useMemo, useState } from 'react';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { updateEmployee } from '../../store/slices/employee.slice';
// ⭐ v1.0.40 / plan 196 P0-2 —— 官方算力开启时「选官方模型」的唯一有效写法
// （写员工 pin 会被 resolver 第 0 步吞掉 ⇒ 假选择）。
import { selectOfficialGatewayModel } from '../../store/officialGatewayThunks';
import { isOfficialComputeOn } from '../../components/model-management/computeSource';
// ⭐ v1.0.36 / plan 143 —— 「管理模型…」= 请求打开「设置 → 模型」。
//   注意：以前这里只 `dispatch(setActiveTab('model'))`（只切设置页**内部**的 tab），
//   而设置页本身由 App.tsx 的 `activeView` 决定 ⇒ 点完设置页没打开 ⇒「点了没反应」。
import { navigateToSettings } from '../../services/navigation';
import {
  resolveModelConfig,
  resolveEntryApiKey,
  modelStateFromEntries,
} from '../../services/llm';
// ⭐ v1.0.33 / fix-52 —— 铅笔 → 共用模型弹窗（含 effort 档位）
import { ModelPickerPopover } from '../../components/chat/ModelPickerPopover';
import type { ChatThinkingLevel } from '../../services/chat/types';

import type { Employee } from '@clawdao/shared-types';
import type { ModelEntry } from '../../services/llm';

interface Props {
  /** The director / CEO employee whose model binding we display. */
  ceo: Employee | null;
  /** When set, show the spotlight member's model instead of CEO's. */
  spotlightEmployee?: Employee | null;
  /** Available ModelEntry rows from Redux `state.model.entries`. */
  modelEntries: ModelEntry[];
  /**
   * ⭐ fix-52 —— 当前会话的推理强度（只对 CEO 头部有意义）。
   * 不传 ⇒ 弹窗不渲染 effort 区（员工设置里就不传）。
   */
  thinkingLevel?: ChatThinkingLevel;
  onChangeThinkingLevel?: (level: ChatThinkingLevel) => void;
  /**
   * ⭐ v1.0.34 / plan 094 W3 ——
   * · `header`（默认）：头像行里的徽标（健康点 + 文案 + ✏️）。
   * · `composer`：输入框工具条里的模型 chip（健康点 + 模型名 + ⌄）。
   */
  variant?: 'header' | 'composer';
}

export const CurrentModelBadge: React.FC<Props> = ({
  ceo,
  spotlightEmployee,
  modelEntries,
  thinkingLevel,
  onChangeThinkingLevel,
  variant = 'header',
}) => {
  const dispatch = useAppDispatch();
  const [pickerOpen, setPickerOpen] = useState(false);

  /**
   * ⭐ v1.0.40 / plan 196 P0-2 —— 算力来源（与 resolver 第 0 步同源）。
   *
   * ⚠️ 之前这里用 `modelStateFromEntries(modelEntries)`（**不带** activeModelIds）
   *   ⇒ `activeModelIds.llm` 恒为 `null` ⇒ resolver 第 0 步**永不触发**
   *   ⇒ 官方算力开着时徽标仍显示 CEO 自己那条自定义绑定，
   *   而实际请求走的是官方网关 ⇒ 「标签永远等于真实行为」这条本文件自己的
   *   承诺被打破（UI 在撒谎）。
   * ⚠️ 可选链是**故意**的：部分单测只挂 `settings` reducer（见
   *   `currentModelBadgeManage.test.tsx`）⇒ 读不到就按自定义算力处理。
   */
  const activeLlmId = useAppSelector((s) => s.model?.activeModelIds?.llm ?? null);
  const officialOn = isOfficialComputeOn(activeLlmId);

  const subject = spotlightEmployee ?? ceo;

  const resolved = useMemo(() => {
    if (!subject) return null;
    return resolveModelConfig('llm', {
      ceo: subject,
      employees: [],
      modelState: modelStateFromEntries(modelEntries, { llm: activeLlmId }) as any,
    });
  }, [subject, modelEntries, activeLlmId]);

  if (!subject) {
    return null;
  }

  const hasProvider = !!subject.modelProvider;
  // D-1 (Plan 037 v3 §3.2) — the key check reads auth.json via the
  // registry cache; the deprecated entry field is only a fallback.
  const stale = hasProvider && (!resolved || !resolveEntryApiKey(resolved.entry));
  const missing = !hasProvider;

  const label = resolved
    ? `${resolved.entry.name} / ${resolved.model || '—'}`
    : hasProvider
      ? `(已删除：${subject.modelProvider})`
      : '未选择 LLM';

  /** composer 形态只显示**模型名**（`entry.name / model` 太长，工具条放不下）。 */
  const compactLabel = resolved ? resolved.model || resolved.entry.name : label;

  /**
   * ⭐ fix-52 —— 弹窗选中 ⇒ 把 **wire id + model** 写进员工记录（一份真值）。
   *
   * ⭐ v1.0.40 / plan 196 P0-2 —— **官方算力开启时不能走这条路**：
   *   `resolver.ts` 第 0 步会吞掉员工 pin（只认 `activeModelIds.llm`），
   *   写进去等于没写 ⇒ 用户看到「改了」，实际请求仍用官方条目的默认模型。
   *   ⇒ 官方开启时改写官方条目的 `defaultModel`（`selectOfficialGatewayModel`，
   *   它同时校验白名单 + 落盘），这才是**真的生效**的那一条。
   */
  const handlePick = async (sel: { providerId: string; model: string }) => {
    if (!subject) return;
    try {
      if (officialOn) {
        await dispatch(selectOfficialGatewayModel(sel.model)).unwrap();
      } else {
        await dispatch(
          updateEmployee({
            id: subject.id,
            modelProvider: sel.providerId,
            modelName: sel.model,
          } as any),
        ).unwrap();
      }
      setPickerOpen(false);
    } catch (e) {
      console.warn('[CurrentModelBadge] update model failed:', e);
    }
  };

  // Tiny color cue: green = healthy, amber = stale, red = missing.
  const dotClass = missing
    ? 'bg-red-500'
    : stale
      ? 'bg-amber-500'
      : 'bg-green-500';
  const textClass = missing || stale ? 'text-amber-700' : 'text-claude-textSecondary';

  // ── composer 形态：输入框工具条里的「模型」chip ────────────────────
  if (variant === 'composer') {
    return (
      <div className="relative" data-testid="composer-model-chip">
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          className="h-8 px-2.5 rounded-full flex items-center gap-1.5 transition-colors text-[12px] font-medium border border-claude-border text-claude-textSecondary hover:text-claude-text hover:border-claude-accent/50"
          title={
            spotlightEmployee
              ? `该员工当前模型：${compactLabel} · 点击修改`
              : `CEO 当前实际使用的 LLM：${label} · 点击修改`
          }
          aria-label="修改模型"
          aria-expanded={pickerOpen}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${dotClass} shrink-0`} aria-hidden="true" />
          <span className="max-w-[140px] truncate">{compactLabel}</span>
          <span className="text-[10px] opacity-70" aria-hidden="true">⌄</span>
        </button>
        {pickerOpen && subject && (
          <ModelPickerPopover
            title={spotlightEmployee ? '选择该员工的模型' : '选择 CEO 的模型'}
            entries={modelEntries}
            current={{ entryId: resolved?.entry.id, model: resolved?.model }}
            onSelect={handlePick}
            onClose={() => setPickerOpen(false)}
            effort={thinkingLevel}
            onEffortChange={onChangeThinkingLevel}
            onManage={() => {
              setPickerOpen(false);
              navigateToSettings('model');
            }}
            /* ⭐ 输入框在**底部** ⇒ 弹窗必须**向上**弹（默认是向下，
               那是给「贴在头像行下方」的位置用的）。
               用 `!` 覆盖 ModelPickerPopover 的默认 `top-[calc(100%+6px)]`。 */
            className="!top-auto !bottom-full !mb-2 !left-auto !right-0"
          />
        )}
      </div>
    );
  }

  return (
    // ⭐ v1.0.33 / fix-52 —— 铅笔入口（用户 2026-10-31 批注：加一个 ✏️ icon
    // 按钮，点击弹出模型列表）。弹窗是**共用组件**（与员工设置同一份），
    // 只负责收集选择；落库在这里（CEO 的默认模型 = employees 两列）。
    <div
      className="relative flex items-center gap-1 min-w-0"
      title="CEO 当前实际使用的 LLM · 点 ✏️ 修改"
    >
      <span className={`w-1.5 h-1.5 rounded-full ${dotClass} shrink-0`} aria-hidden="true" />
      <span className={`text-[11px] ${textClass} truncate`}>
        {label}
      </span>
      {subject && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPickerOpen((v) => !v);
          }}
          className="p-0.5 rounded text-claude-textSecondary hover:text-claude-accent hover:bg-claude-accent/10 transition-colors shrink-0"
          title={spotlightEmployee ? '修改该员工的模型' : '修改 CEO 的模型'}
          aria-label="修改模型"
          aria-expanded={pickerOpen}
        >
          <PencilSquareIcon className="w-3 h-3" />
        </button>
      )}
      {pickerOpen && subject && (
        <ModelPickerPopover
          title={spotlightEmployee ? '选择该员工的模型' : '选择 CEO 的模型'}
          entries={modelEntries}
          current={{ entryId: resolved?.entry.id, model: resolved?.model }}
          onSelect={handlePick}
          onClose={() => setPickerOpen(false)}
          effort={thinkingLevel}
          onEffortChange={onChangeThinkingLevel}
          onManage={() => {
            setPickerOpen(false);
            navigateToSettings('model');
          }}
        />
      )}
    </div>
  );
};
