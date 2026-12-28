/**
 * v2.10 统一任务创建弹窗
 * ClawDao 任务中心 — 创建任务弹窗
 * 基于内部 SchedulerView 设计稿实现。
 */
import React, { useState, useMemo, useCallback, useRef } from 'react';
import { XMarkIcon, ChevronDownIcon } from '@heroicons/react/24/solid';
import { useAppSelector } from '../../store/hooks';
import { selectNodes } from '../../store/slices/orgEditor.slice';
import { enqueueTask } from '../../store/slices/taskQueue.slice';
import { pushActivity } from '../../store/slices/teamRuntime.slice';
import { createScheduledTask, updateScheduledTask, loadScheduledTasks } from './taskCenter.thunks';
import type { ScheduledTask } from './taskCenter.thunks';
import { MarkdownField } from '../../components/common/MarkdownField';
// ⭐ v1.0.35 / plan 133 —— **能力选择器复用会话输入框那一份**
//   （`CapabilityDropdown`，受控组件 ⇒ 同一套 UI / 同一份技能注册表），
//   ⇒ 定时任务与交互会话对「技能」的理解**逐字一致**（单一机制）。
import { CapabilityDropdown } from '../capabilities/components/CapabilityDropdown';
import type { ChatRuntimePrefs } from '../../services/chat/types';
import { store } from '../../store';

/** 触发模式：instant=立即执行，once=一次性，interval=间隔，cron=Cron表达式 */
export type TriggerMode = 'instant' | 'once' | 'interval' | 'cron';

interface CreateTaskModalProps {
  mode?: TriggerMode;
  assigneeId?: string;
  assigneeName?: string;
  /** 预设任务名称，自动填入任务内容字段（用于知识 App 的 title + description 映射） */
  title?: string;
  /** 编辑模式：传入已有任务则自动填充所有字段 */
  editTask?: ScheduledTask;
  onClose: () => void;
}

// ── 常量 ──────────────────────────────────────────────────────────────────────

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => i);
const MINUTE_OPTIONS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
const INTERVAL_UNITS = [
  { label: '秒', value: 'seconds' },
  { label: '分钟', value: 'minutes' },
  { label: '小时', value: 'hours' },
  { label: '天', value: 'days' },
] as const;

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function nowPlusHour(h = 1): { year: number; month: number; day: number; hour: number; minute: number } {
  const d = new Date(Date.now() + h * 3600000);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: Math.floor(d.getMinutes() / 5) * 5,
  };
}

// ── 时间选择器组件 ───────────────────────────────────────────────────────────

function TimePicker({
  value,
  onChange,
}: {
  value: { hour: number; minute: number };
  onChange: (v: { hour: number; minute: number }) => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <select
        value={value.hour}
        onChange={(e) => onChange({ ...value, hour: parseInt(e.target.value) })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white"
      >
        {HOUR_OPTIONS.map((h) => (
          <option key={h} value={h}>{pad2(h)}</option>
        ))}
      </select>
      <span className="text-sm text-claude-text font-medium">:</span>
      <select
        value={value.minute}
        onChange={(e) => onChange({ ...value, minute: parseInt(e.target.value) })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white"
      >
        {MINUTE_OPTIONS.map((m) => (
          <option key={m} value={m}>{pad2(m)}</option>
        ))}
      </select>
    </div>
  );
}

// ── 触发配置字段 ───────────────────────────────────────────────────────────────

function OnceFields({
  value,
  onChange,
}: {
  value: { year: number; month: number; day: number; hour: number; minute: number };
  onChange: (v: typeof value) => void;
}) {
  const now = new Date();
  const curYear = now.getFullYear();
  const years = Array.from({ length: 5 }, (_, i) => curYear + i);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const days = Array.from({ length: 31 }, (_, i) => i + 1);

  return (
    <div className="flex items-center gap-1 flex-wrap">
      <select
        value={value.year || curYear}
        onChange={(e) => onChange({ ...value, year: parseInt(e.target.value) })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white w-[90px]"
      >
        {years.map((y) => <option key={y} value={y}>{y}年</option>)}
      </select>
      <select
        value={value.month || now.getMonth() + 1}
        onChange={(e) => onChange({ ...value, month: parseInt(e.target.value) })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white w-[70px]"
      >
        {months.map((m) => <option key={m} value={m}>{pad2(m)}月</option>)}
      </select>
      <select
        value={value.day || now.getDate()}
        onChange={(e) => onChange({ ...value, day: parseInt(e.target.value) })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white w-[65px]"
      >
        {days.map((d) => <option key={d} value={d}>{pad2(d)}日</option>)}
      </select>
      <TimePicker
        value={{ hour: value.hour, minute: value.minute }}
        onChange={({ hour, minute }) => onChange({ ...value, hour, minute })}
      />
    </div>
  );
}

function IntervalFields({
  value,
  onChange,
}: {
  value: { intervalValue: number; intervalUnit: 'seconds' | 'minutes' | 'hours' | 'days' };
  onChange: (v: typeof value) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        value={value.intervalValue}
        min={1}
        onChange={(e) => onChange({ ...value, intervalValue: Math.max(1, parseInt(e.target.value) || 1) })}
        className="w-20 px-3 py-1.5 border border-claude-border rounded-lg text-sm"
      />
      <select
        value={value.intervalUnit}
        onChange={(e) => onChange({ ...value, intervalUnit: e.target.value as typeof value.intervalUnit })}
        className="px-2 py-1.5 border border-claude-border rounded-lg text-sm bg-white"
      >
        {INTERVAL_UNITS.map(({ label, value: v }) => (
          <option key={v} value={v}>{label}</option>
        ))}
      </select>
    </div>
  );
}

function CronFields({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const presets = [
    { label: '每分钟', expr: '* * * * *' },
    { label: '每小时整点', expr: '0 * * * *' },
    { label: '每天0点', expr: '0 0 * * *' },
    { label: '每周一', expr: '0 0 * * 1' },
  ];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0 9 * * 1-5"
          className="flex-1 px-3 py-1.5 border border-claude-border rounded-lg text-sm font-mono"
        />
        <ChevronDownIcon className="w-4 h-4 text-claude-textSecondary shrink-0" />
      </div>
      <div className="flex flex-wrap gap-1">
        {presets.map(({ label, expr }) => (
          <button
            key={expr}
            type="button"
            onClick={() => onChange(expr)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              value === expr
                ? 'bg-claude-blue text-white'
                : 'bg-claude-surfaceInset text-claude-textSecondary hover:bg-claude-border'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-claude-textSecondary">
        格式：<span className="font-mono">分 时 日 月 周</span> — 5字段，示例：<span className="font-mono">0 9 * * 1-5</span> 工作日9点
      </p>
    </div>
  );
}

/**
 * 从 Redux store **可选**读「当前组织 id」（plan 122 W6 · 修 orgId 硬编码）。
 *
 * ⚠️ 刻意不用 `useAppSelector`：`CreateTaskModal` 在若干测试里被**裸渲染**（无 Provider）
 *   ⇒ hook 版会抛「could not find react-redux context value」⇒ 炸掉不相关的用例。
 *   store 是模块单例，读得到就用，读不到（或为空）就**不猜**。
 */
function resolveOrgIdFromStore(): string | undefined {
  try {
    const state = store.getState() as any;
    const id = state?.orgEditor?.currentOrgId;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

// ── 主组件 ───────────────────────────────────────────────────────────────────

export const CreateTaskModal: React.FC<CreateTaskModalProps> = ({
  mode: defaultMode = 'instant',
  assigneeId: propAssigneeId,
  assigneeName: propAssigneeName,
  title,
  editTask,
  onClose,
}) => {
  const isEditing = !!editTask;
  const nodes = useAppSelector(selectNodes);

  // Initialize from editTask if editing, else default
  const initTriggerMode = editTask ? (editTask.triggerType as TriggerMode) : defaultMode;
  const [triggerMode, setTriggerMode] = useState<TriggerMode>(initTriggerMode);
  const [taskName, setTaskName] = useState(editTask?.name || '');
  const [content, setContent] = useState(editTask?.content ?? title ?? '');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>((editTask?.priority as 'low' | 'normal' | 'high') || 'normal');
  const [assigneeId, setAssigneeId] = useState<string>(editTask?.assigneeId ?? propAssigneeId ?? '');
  const [channel, setChannel] = useState<string>('');

  // ── ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 技能）────────────────────
  //
  // 定时任务是**无人值守**的 ⇒ 到点时没有人能点审批弹窗 ⇒ 审批门每次等满 60s
  // ⇒ 连续 3 次熔断 ⇒ 任务停在「授权超时」（真机取证 2026-11-19：
  // `task_executions.result` 原文「连续两次授权超时（各 60 秒）」）。
  //
  // ⇒ 这两个值是**任务定义的一部分**：随任务落库、随任务下发、随任务执行。
  // ⇒ 语义与会话输入框的「始终授权 🔓 / 能力 ∨」**完全一致**（同一份契约）。
  //
  // ⚠️ 默认「始终授权 = 开」：新建的定时任务默认就能自己跑完（否则它什么也干不了）；
  //   用户可以在这里关掉（关掉后仍走审批门 ⇒ 到点会等一个没人点的弹窗）。
  const [alwaysApprove, setAlwaysApprove] = useState<boolean>(
    editTask?.runtimePrefs?.alwaysApprove ?? true,
  );
  const [capabilityIds, setCapabilityIds] = useState<string[]>(
    editTask?.runtimePrefs?.capabilityIds ?? [],
  );
  // ⭐ v1.0.35 / plan 134 —— 表单级错误（执行员工必填等）。
  const [formError, setFormError] = useState<string | null>(null);

  // Parse trigger config for edit mode
  const initOnceTime = editTask?.triggerType === 'once' && editTask.triggerConfig.onceAt
    ? (() => { const d = new Date(editTask.triggerConfig.onceAt!); return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() }; })()
    : nowPlusHour(1);
  // 把 intervalSeconds 拆成 (数值, 单位) 形式：选最大的能整除的单位
  // 例：300s→(300, 'seconds')、60s→(1, 'minutes')、7200s→(2, 'hours')、86400s→(1, 'days')
  const splitIntervalSeconds = (total: number): { value: number; unit: 'seconds' | 'minutes' | 'hours' | 'days' } => {
    if (total >= 86400 && total % 86400 === 0) return { value: total / 86400, unit: 'days' };
    if (total >= 3600 && total % 3600 === 0) return { value: total / 3600, unit: 'hours' };
    if (total >= 60 && total % 60 === 0) return { value: total / 60, unit: 'minutes' };
    return { value: Math.max(1, total), unit: 'seconds' };
  };
  const initInterval = editTask?.triggerType === 'interval'
    ? splitIntervalSeconds(editTask.triggerConfig.intervalSeconds ?? 30)
    : { value: 30, unit: 'minutes' as const };
  const [onceTime, setOnceTime] = useState(initOnceTime);
  const [intervalValue, setIntervalValue] = useState(initInterval.value);
  const [intervalUnit, setIntervalUnit] = useState<'seconds' | 'minutes' | 'hours' | 'days'>(initInterval.unit);
  const [cronExpr, setCronExpr] = useState(editTask?.triggerConfig.cronExpression || '');
  const [submitting, setSubmitting] = useState(false);

  // ⭐ v1.0.35 / plan 124 —— 弹窗宽度可被「任务内容」右下角的拖拽把手带动。
  // Markdown 编辑器在窄栏里挤得慌（对照模式左右两栏各 200 多 px）⇒
  // 拖右下角 ⇒ 编辑器变宽 ⇒ **弹窗也跟着放宽**（否则放大只是把内容推到可视区外）。
  const CARD_WIDTH_MIN = 540;
  const CARD_WIDTH_DEFAULT = 540;
  const [cardWidth, setCardWidth] = useState(CARD_WIDTH_DEFAULT);
  const cardWidthAtDragStart = useRef(CARD_WIDTH_DEFAULT);

  const clampCardWidth = useCallback((w: number) => {
    const viewportMax = Math.floor(window.innerWidth * 0.9);
    return Math.max(CARD_WIDTH_MIN, Math.min(viewportMax, Math.round(w)));
  }, []);

  const handleFieldResizeStart = useCallback(() => {
    cardWidthAtDragStart.current = cardWidth;
  }, [cardWidth]);

  const handleFieldResize = useCallback((delta: { deltaX: number }) => {
    setCardWidth(clampCardWidth(cardWidthAtDragStart.current + delta.deltaX));
  }, [clampCardWidth]);

  // 当前选中的员工名称
  const currentAssigneeName = useMemo(() => {
    if (propAssigneeName) return propAssigneeName;
    const node = nodes.find((n: { id: string }) => n.id === assigneeId);
    return node?.data.name ?? '';
  }, [assigneeId, propAssigneeName, nodes]);

  // 计算 once 的显示时间
  const onceDisplay = onceTime
    ? `${onceTime.year}-${pad2(onceTime.month)}-${pad2(onceTime.day)} ${pad2(onceTime.hour)}:${pad2(onceTime.minute)}`
    : '';

  const intervalDisplay = `${intervalValue} ${
    intervalUnit === 'seconds' ? '秒' :
    intervalUnit === 'minutes' ? '分钟' :
    intervalUnit === 'hours' ? '小时' : '天'
  }`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;

    setSubmitting(true);
    setFormError(null);
    try {
      // ⭐ v1.0.35 / plan 134 —— **定时任务必须指定执行员工**。
      //
      // 旧行为：留空 ⇒ `resolveTargetEmployeeId` 静默兜底到 CEO ⇒
      //   用户以为「这活儿是小王做的」，实际是 CEO 做的 ⇒ **静默错配**
      //   （本机取证 2026-11-19：两条 cron 任务的 `assignee_id` 都是 NULL
      //     ⇒ 实际执行人一直是 CEO「Alex」）。
      //
      // ⚠️ 只在**新建**时拦：编辑存量任务（原本就没指定）不该被拦住
      //   ⇒ 存量任务继续跑，UI 上标注「未指定执行员工（由 CEO 代跑）」。
      // ⚠️ **即时执行**（instant）不拦：那本来就是「派给谁都行」的即时派工。
      if (!isEditing && triggerMode !== 'instant' && !assigneeId) {
        setFormError('定时任务必须指定执行员工 —— 否则到点时会由 CEO 代跑（不是你以为的那个人）。');
        setSubmitting(false);
        return;
      }
      // ⭐ v1.0.35 / plan 133 —— 执行参数随任务**一起**下发。
      //   `alwaysApprove` 显式给 true / false（不省略）⇒ 语义无歧义：
      //   false = 到点仍走审批门（会等一个没人点的弹窗 ⇒ 任务会超时失败）。
      //   `capabilityIds` 空 = **不限能力**（与会话输入框一致：空数组 = 不限制）。
      const runtimePrefs: ChatRuntimePrefs = {
        alwaysApprove,
        ...(capabilityIds.length > 0 ? { capabilityIds } : {}),
      };
      // ── Edit mode ──
      if (isEditing && editTask) {
        const runAt = `${onceTime.year}-${pad2(onceTime.month)}-${pad2(onceTime.day)} ${pad2(onceTime.hour)}:${pad2(onceTime.minute)}`;

        let intervalSeconds = intervalValue;
        if (intervalUnit === 'hours') intervalSeconds *= 3600;
        else if (intervalUnit === 'days') intervalSeconds *= 86400;
        else if (intervalUnit === 'minutes') intervalSeconds *= 60;

        const triggerType = triggerMode === 'once' ? 'once' : triggerMode === 'interval' ? 'interval' : 'cron';
        const triggerConfig = triggerMode === 'once'
          ? { onceAt: runAt }
          : triggerMode === 'interval'
          ? { intervalSeconds }
          : { cronExpression: cronExpr };

        const result = await store.dispatch(updateScheduledTask({
          id: editTask.id,
          name: taskName || content.slice(0, 30),
          content,
          triggerType: triggerType as 'once' | 'interval' | 'cron',
          triggerConfig,
          assigneeId: assigneeId || undefined,
          priority,
          runtimePrefs,
        }));
        if (updateScheduledTask.fulfilled.match(result)) {
          store.dispatch(loadScheduledTasks({}));
        }
        setSubmitting(false);
        onClose();
        return;
      }

      // ⭐ plan 122 W6 —— **不再硬编码 `'default-org'`**：
      //   原来固定写死 ⇒ 从任意组织里新建的任务都落进 `default-org`，
      //   而 `OrgTaskPanel` 是按「当前组织」过滤的（`loadScheduledTasks({ orgId })`）
      //   ⇒ 用户以为建成功了，列表里却看不见（任务「消失」）。
      //   现在跟「当前组织」同源（`selectCurrentOrgId`，与 `OrgTaskPanel:32` 一致）。
      //   注意：本组件可能被裸渲染（无 Provider），`useAppSelector` 会抛
      //   ⇒ 这里在**事件处理里**可选读一次，失败就退化成 `undefined`（不猜组织）。
      const orgId = resolveOrgIdFromStore() ?? '';

      if (triggerMode === 'instant') {
        store.dispatch(enqueueTask({
          content: taskName ? `${taskName}: ${content}` : content,
          assignerId: 'user',
          assigneeId: assigneeId ?? 'ceo',
          priority,
          dependsOn: [],
          delegationChain: assigneeId ? [assigneeId] : [],
          source: 'direct',
        }));
        store.dispatch(pushActivity({
          id: `assign-${Date.now()}`,
          title: currentAssigneeName ? `分配任务给 ${currentAssigneeName}` : '创建任务',
          detail: content.slice(0, 60),
          level: 'info',
          nodeId: assigneeId,
        }));
      } else {
        const runAt = `${onceTime.year}-${pad2(onceTime.month)}-${pad2(onceTime.day)} ${pad2(onceTime.hour)}:${pad2(onceTime.minute)}`;

        let intervalSeconds = intervalValue;
        if (intervalUnit === 'hours') intervalSeconds *= 3600;
        else if (intervalUnit === 'days') intervalSeconds *= 86400;
        else if (intervalUnit === 'minutes') intervalSeconds *= 60;

        const triggerType = triggerMode === 'once' ? 'once' : triggerMode === 'interval' ? 'interval' : 'cron';
        const triggerConfig = triggerMode === 'once'
          ? { onceAt: runAt }
          : triggerMode === 'interval'
          ? { intervalSeconds }
          : { cronExpression: cronExpr };

        const result = await store.dispatch(createScheduledTask({
          orgId,
          name: taskName || content.slice(0, 30),
          content,
          triggerType: triggerType as 'once' | 'interval' | 'cron',
          triggerConfig,
          assigneeId,
          priority,
          channel,
          runtimePrefs,
        }));

        if (createScheduledTask.fulfilled.match(result)) {
          store.dispatch(loadScheduledTasks({}));
        }

        store.dispatch(pushActivity({
          id: `scheduled-${Date.now()}`,
          title: '创建定时任务',
          detail: `${triggerMode === 'once' ? '一次性' : triggerMode === 'interval' ? '间隔' : 'Cron'}: ${content.slice(0, 60)}`,
          level: 'info',
        }));
      }

      onClose();
    } catch (err) {
      console.error('Failed to create task:', err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Card — 图1 样式：圆角 16px */}
      <div
        className="bg-white rounded-[16px] shadow-2xl max-h-[85vh] flex flex-col overflow-hidden"
        style={{ width: cardWidth, maxWidth: '90vw' }}
        data-testid="task-modal-card"
      >
        {/* Left accent border */}
        <div className="h-1 bg-claude-blue shrink-0" />

        {/* Header */}
        <div className="flex items-start justify-between px-6 py-4 pb-3">
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-claude-text">
              {isEditing ? '编辑任务' : (title ? '新建任务' : '新建计划任务')}
            </h2>
            {isEditing && (
              <p className="text-xs text-claude-textSecondary">
                你也可以通过会话修改这里的任务
              </p>
            )}
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-claude-surfaceInset">
            <XMarkIcon className="w-4 h-4 text-claude-textSecondary" />
          </button>
        </div>

        {/* Body — ⭐ v1.0.35 / plan 124 顺序：名称 → 内容 → 执行方式 → 触发说明 → 优先级 → 员工 → 通道 */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-auto px-6 pb-4 space-y-4">
          {/* ⭐ v1.0.35 / plan 134 —— 表单级错误（执行员工必填等）。 */}
          {formError ? (
            <div
              className="rounded-lg border border-claude-error/40 bg-claude-error/10 px-3 py-2 text-[12px] text-claude-error"
              data-testid="task-form-error"
              role="alert"
            >
              {formError}
            </div>
          ) : null}
          {/* 1. 任务名称 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">任务名称</label>
            <input
              type="text"
              value={taskName}
              onChange={(e) => setTaskName(e.target.value)}
              placeholder="给任务起个名字"
              className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm
                         focus:outline-none focus:ring-2 focus:ring-claude-blue/50 focus:border-claude-blue"
            />
          </div>

          {/* 2. 任务内容 —— ⭐ v1.0.35 / plan 124：
                用户批注「任务内容放到任务名称和执行方式之间」，并要**支持 Markdown
                可视化编辑**（复用右侧栏那个 Markdown 编辑器）+ **右下角拖拽放大**。
                ⇒ 这里挂 `MarkdownField`（内部就是 `RichEditor`，不是另造一套）。 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">
              任务内容 <span className="text-red-500">*</span>
            </label>
            <MarkdownField
              value={content}
              onChange={setContent}
              placeholder="描述任务内容或 Prompt…支持 Markdown"
              ariaLabel="任务内容"
              onResizeStart={handleFieldResizeStart}
              onResize={handleFieldResize}
            />
          </div>

          {/* 2.5 执行设置 —— ⭐ v1.0.35 / plan 133
                用户批注（2026-11-19 图2）：「应该使用会话输入框，用户撰写提示词，
                **选择授权和技能**」⇒ 这里直接挂会话输入框的**同款**控件：
                「能力 ∨」（`CapabilityDropdown`）+「始终授权 🔓」。
                ⇒ 定时任务与交互会话对「带哪些技能 / 要不要审批」的理解**逐字一致**。 */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-claude-text">执行设置</label>
            <div className="flex items-center gap-2 flex-wrap">
              <CapabilityDropdown
                selectedIds={capabilityIds}
                onChange={setCapabilityIds}
                scope="chat-input"
              />
              {/* 始终授权 —— 与会话输入框「更多 › 始终授权」同一语义 */}
              <button
                type="button"
                onClick={() => setAlwaysApprove((v) => !v)}
                className={`px-2.5 py-1.5 flex items-center gap-2 rounded-lg border text-sm transition-colors ${
                  alwaysApprove
                    ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                    : 'border-claude-border text-claude-textSecondary hover:border-claude-accent/50'
                }`}
                aria-pressed={alwaysApprove}
                data-testid="task-modal-always-approve"
              >
                {alwaysApprove ? (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <rect x="3" y="11" width="18" height="11" rx="2" />
                    <path d="M7 11V7a5 5 0 0 1 9.9-1" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <rect x="3" y="11" width="18" height="11" rx="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                )}
                <span className="flex-1 text-left">
                  <span className="block">始终授权</span>
                  <span className="block text-[11px] opacity-70">
                    {alwaysApprove ? '到点自动执行，不再等人点授权' : '到点仍需人点授权（无人值守会超时失败）'}
                  </span>
                </span>
              </button>
            </div>
            <p className="text-[11px] text-claude-textSecondary">
              定时任务<strong className="text-claude-text">无人值守</strong>运行：到点时没有人能点审批弹窗
              ⇒ 默认已开启「始终授权」（否则会卡在「授权超时」）。「能力」决定它能调用哪些技能。
            </p>
          </div>

          {/* 3. 执行方式 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">执行方式</label>
            <div className="relative">
              <select
                value={triggerMode}
                onChange={(e) => setTriggerMode(e.target.value as TriggerMode)}
                className="w-full appearance-none px-3 py-2 pr-8 border border-claude-border rounded-lg text-sm bg-white cursor-pointer
                           focus:outline-none focus:ring-2 focus:ring-claude-blue/50 focus:border-claude-blue"
              >
                <option value="instant">⚡ 立即执行</option>
                <option value="once">📅 一次性</option>
                <option value="interval">🔄 间隔循环</option>
                <option value="cron">⏱️ Cron 表达式</option>
              </select>
              <ChevronDownIcon className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary pointer-events-none" />
            </div>
          </div>

          {/* 触发配置（根据模式动态显示） */}
          {triggerMode !== 'instant' && (
            <div className="space-y-1">
              <label className="text-sm font-medium text-claude-text">
                {triggerMode === 'once' ? '执行时间' : triggerMode === 'interval' ? '循环间隔' : 'Cron 表达式'}
              </label>
              {triggerMode === 'once' && (
                <OnceFields value={onceTime} onChange={setOnceTime} />
              )}
              {triggerMode === 'interval' && (
                <IntervalFields
                  value={{ intervalValue, intervalUnit }}
                  onChange={({ intervalValue: v, intervalUnit: u }) => {
                    setIntervalValue(v);
                    setIntervalUnit(u);
                  }}
                />
              )}
              {triggerMode === 'cron' && (
                <CronFields value={cronExpr} onChange={setCronExpr} />
              )}
            </div>
          )}

          {/* 4. 触发说明条 */}
          {(triggerMode === 'once' || triggerMode === 'interval' || triggerMode === 'cron') && (
            <div className="flex items-start gap-2 px-3 py-2 bg-[#EFF6FF] rounded-lg text-xs text-blue-600">
              <span>⏱</span>
              <span>
                {triggerMode === 'once' && `将在 ${onceDisplay} 执行一次`}
                {triggerMode === 'interval' && `每隔 ${intervalDisplay} 自动执行`}
                {triggerMode === 'cron' && `按 Cron 表达式执行：${cronExpr}`}
              </span>
            </div>
          )}

          {/* 5. 优先级 — 三列按钮布局 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">优先级</label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { key: 'low' as const, label: '🟡 低', activeBg: 'bg-yellow-400 text-gray-800', inactiveBg: 'bg-gray-50 hover:bg-yellow-50 text-gray-600' },
                { key: 'normal' as const, label: '🔵 普通', activeBg: 'bg-claude-blue text-white', inactiveBg: 'bg-gray-50 hover:bg-blue-50 text-gray-600' },
                { key: 'high' as const, label: '🔴 高', activeBg: 'bg-red-500 text-white', inactiveBg: 'bg-gray-50 hover:bg-red-50 text-gray-600' },
              ] as const).map(({ key, label, activeBg, inactiveBg }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPriority(key)}
                  className={`px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                    priority === key ? activeBg : inactiveBg
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 6. 执行团队 — 员工 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">执行员工</label>
            <div className="relative">
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                data-testid="task-assignee-select"
                className="w-full appearance-none px-3 py-2 pr-8 border border-claude-border rounded-lg text-sm bg-white cursor-pointer
                           focus:outline-none focus:ring-2 focus:ring-claude-blue/50 focus:border-claude-blue"
              >
                {/* ⭐ v1.0.35 / plan 134 —— 文案写清后果（不留「不指定 = 悄悄换人」的坑）。 */}
                <option value="">不指定员工（由 CEO 代跑）</option>
                {nodes.map((node: { id: string; data: { name?: string; roleTitle?: string } }) => (
                  <option key={node.id} value={node.id}>
                    {node.data.name || node.id}
                    {node.data.roleTitle ? ` (${node.data.roleTitle})` : ''}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary pointer-events-none" />
            </div>
            <p className="text-[11px] text-claude-textSecondary">指定任务由哪个员工执行</p>
          </div>

          {/* 7. 通知通道 */}
          <div className="space-y-1">
            <label className="text-sm font-medium text-claude-text">通知通道</label>
            <div className="relative">
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className="w-full appearance-none px-3 py-2 pr-8 border border-claude-border rounded-lg text-sm bg-white cursor-pointer
                           focus:outline-none focus:ring-2 focus:ring-claude-blue/50 focus:border-claude-blue"
              >
                <option value="">不通知</option>
                <option value="dingtalk">钉钉</option>
                <option value="feishu">飞书</option>
                <option value="wechat">微信</option>
                <option value="telegram">Telegram</option>
                <option value="slack">Slack</option>
                <option value="email">邮件</option>
              </select>
              <ChevronDownIcon className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary pointer-events-none" />
            </div>
           <p className="text-[11px] text-claude-textSecondary">任务执行完成后发送通知到指定通道</p>
          </div>
        </form>

        {/* Footer — 蓝色渐变按钮 */}
        <div className="px-6 py-3 border-t border-claude-border flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm text-claude-textSecondary border border-claude-border rounded-lg hover:bg-claude-surfaceInset transition-colors"
          >
            取消
          </button>
          <button
            type="submit"
            onClick={handleSubmit as any}
            disabled={!content.trim() || submitting}
            className="px-5 py-2 text-sm text-white rounded-lg
                       bg-gradient-to-br from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600
                       disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-md shadow-indigo-500/20"
          >
            {submitting
              ? (isEditing ? '提交中...' : '创建中...')
              : isEditing
                ? '提交'
                : (triggerMode === 'instant' ? '立即创建' : '创建定时任务')}
          </button>
        </div>
      </div>
    </div>
  );
};