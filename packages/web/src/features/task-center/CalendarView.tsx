/**
 * `features/task-center/CalendarView.tsx` —— 任务中心「日历」视图（**复活** plan 122 W6）
 *
 * ## 这个组件曾经是**孤儿**
 *
 * 它 215 行、全仓零引用（`grep CalendarView` 只命中自身），且自身有两个真 bug：
 * - `:62` 上月填充用 `String(viewMonth).padStart(2,'0')`，而 `viewMonth` 是 0-indexed
 *   ⇒ 1 月算出 `2026-00-xx`（**非法月份**）；
 * - 同上，跨年**不减年** ⇒ 1 月的「上月」仍填成当年 12 月（未来日期）。
 *
 * ⇒ plan 122 的判据是「**不重写，复活 + 修 bug + 换数据源**」：
 *   1. 日期语义与网格生成下沉到 `calendarModel.ts`（纯函数，可单测）；
 *   2. 数据源 `ScheduledTask[]` → `UnifiedTask[]`（定时 / 运行时 / 托管承接单都覆盖）；
 *   3. 顶部给**图例 + 口径说明**（三类日期语义必须区分）。
 *
 * @module features/task-center/CalendarView
 */
import React, { useMemo, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/solid';

import {
  buildMonthGrid,
  DATE_SEMANTIC_LEGEND,
  dateKeyOf,
  groupTasksByDate,
  navigateMonth,
  resolveTaskDate,
  type DateSemantic,
} from './calendarModel';
import { CANONICAL_STATUS_LABEL, type UnifiedSource, type UnifiedTask } from './unifiedTask';

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

/** 日期语义 → 圆点颜色（图例与格子共用**同一张表**）。 */
const SEMANTIC_DOT: Record<DateSemantic, string> = {
  once: 'bg-claude-accent',
  'next-run': 'bg-claude-blue',
  started: 'bg-claude-warning',
  'not-before': 'bg-claude-purple',
};

/** ⭐ plan 201 —— 类别 → 圆点颜色（与类别卡片同一套色系）。 */
const SOURCE_DOT: Record<UnifiedSource, string> = {
  queue: 'bg-claude-blue',
  scheduled: 'bg-claude-warning',
  managed: 'bg-claude-purple',
};

/** 类别顺序（与类别轴一致：队列作业 → 定时任务 → 托管承接单）。 */
const SOURCE_ORDER: UnifiedSource[] = ['queue', 'scheduled', 'managed'];

const SOURCE_LABEL: Record<UnifiedSource, string> = {
  queue: '队列作业',
  scheduled: '定时任务',
  managed: '托管承接单',
};

export interface CalendarViewProps {
  tasks: UnifiedTask[];
  /** 点一条任务 ⇒ 交给列表/编辑入口处理（托管承接单没有本地定义，回调方自行决定）。 */
  onOpenTask: (task: UnifiedTask) => void;
  /** 注入「今天」（测试可控；缺省用真实时间）。 */
  today?: Date;
  /**
   * ⭐ plan 201 —— 按**类别**着色（不改变日期落点语义）：格子按当天出现的类别画色点，
   * 图例多一行「类别颜色」，选中日列表行带类别徽章。缺省 `false` ⇒ 保持按日期语义着色。
   */
  colorBySource?: boolean;
}

export function CalendarView({ tasks, onOpenTask, today, colorBySource }: CalendarViewProps) {
  const todayDate = today ?? new Date();
  const [viewYear, setViewYear] = useState(todayDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(todayDate.getMonth());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const tasksByDate = useMemo(() => groupTasksByDate(tasks), [tasks]);
  const grid = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
  const todayKey = dateKeyOf(todayDate);

  const navigate = (delta: number) => {
    const next = navigateMonth(viewYear, viewMonth, delta);
    setViewYear(next.year);
    setViewMonth(next.monthIndex);
    setSelectedDate(null);
  };

  const goToToday = () => {
    setViewYear(todayDate.getFullYear());
    setViewMonth(todayDate.getMonth());
    setSelectedDate(null);
  };

  const selectedTasks = selectedDate ? tasksByDate[selectedDate] || [] : [];

  return (
    <div className="p-3" data-testid="task-calendar">
      {/* 头部：月份导航 */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="上个月"
            data-testid="calendar-prev-month"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          >
            <ChevronLeftIcon className="w-4 h-4" />
          </button>
          <span className="text-sm font-medium text-claude-text tabular-nums" data-testid="calendar-month-label">
            {viewYear}年{viewMonth + 1}月
          </span>
          <button
            type="button"
            onClick={() => navigate(1)}
            aria-label="下个月"
            data-testid="calendar-next-month"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          >
            <ChevronRightIcon className="w-4 h-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={goToToday}
          data-testid="calendar-today"
          className="text-xs px-2 py-1 rounded bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text"
        >
          今天
        </button>
      </div>

      {/* ⭐ 图例 + 口径说明：同一天的两类条目语义不同，必须说清 */}
      <div
        className="mb-2 rounded-lg border border-claude-border bg-claude-surface px-2.5 py-1.5 text-[11px] text-claude-textSecondary"
        data-testid="calendar-legend"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-claude-textTertiary">日期含义：</span>
          {DATE_SEMANTIC_LEGEND.map(entry => (
            <span key={entry.key} className="inline-flex items-center gap-1" title={entry.description}>
              <span className={`w-1.5 h-1.5 rounded-full ${SEMANTIC_DOT[entry.key]}`} />
              {entry.label}
              <span className="text-claude-textTertiary">· {entry.description}</span>
            </span>
          ))}
        </div>
        {colorBySource ? (
          <div
            className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"
            data-testid="calendar-category-legend"
          >
            <span className="text-claude-textTertiary">类别颜色：</span>
            {SOURCE_ORDER.map(source => (
              <span key={source} className="inline-flex items-center gap-1">
                <span className={`w-1.5 h-1.5 rounded-full ${SOURCE_DOT[source]}`} />
                {SOURCE_LABEL[source]}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-7 mb-1">
        {WEEKDAY_LABELS.map(label => (
          <div key={label} className="text-center text-[10px] text-claude-textSecondary py-1">
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-0.5">
        {grid.map(({ dateKey, day, inMonth }) => {
          const dayTasks = tasksByDate[dateKey] || [];
          const selected = selectedDate === dateKey;
          const isToday = dateKey === todayKey;
          // 一天里最「靠前」的那条任务的语义决定圆点颜色（多类并存时取第一条）
          const firstSemantic = dayTasks.length > 0 ? resolveTaskDate(dayTasks[0])?.semantic : null;
          return (
            <button
              type="button"
              key={dateKey}
              data-testid={`calendar-day-${dateKey}`}
              data-in-month={inMonth ? 'true' : 'false'}
              data-task-count={dayTasks.length}
              onClick={() => setSelectedDate(selected ? null : dateKey)}
              className={[
                'relative flex flex-col items-center py-1 rounded-lg text-xs transition-colors',
                !inMonth ? 'text-claude-textSecondary/40' : '',
                selected ? 'bg-claude-accent text-white' : '',
                !selected && isToday ? 'bg-claude-accent/10 text-claude-accent font-bold' : '',
                !selected && !isToday && inMonth ? 'hover:bg-claude-surfaceInset text-claude-text' : '',
              ].join(' ')}
            >
              <span>{day}</span>
              {dayTasks.length > 0 && inMonth ? (
                <span className="mt-0.5 flex items-center gap-0.5">
                  {colorBySource ? (
                    SOURCE_ORDER.filter(source => dayTasks.some(task => task.source === source)).map(
                      source => (
                        <span
                          key={source}
                          data-testid={`calendar-dot-${dateKey}-${source}`}
                          className={`w-1 h-1 rounded-full ${selected ? 'bg-white' : SOURCE_DOT[source]}`}
                        />
                      ),
                    )
                  ) : (
                    <span
                      className={`w-1 h-1 rounded-full ${
                        selected ? 'bg-white' : SEMANTIC_DOT[firstSemantic || 'started']
                      }`}
                    />
                  )}
                  {dayTasks.length > 1 ? (
                    <span className={`text-[9px] leading-none ${selected ? 'text-white' : 'text-claude-textTertiary'}`}>
                      {dayTasks.length}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {selectedDate ? (
        <div className="mt-3 pt-3 border-t border-claude-border" data-testid="calendar-selected">
          <p className="text-xs font-medium text-claude-text mb-2">
            {selectedDate} · {selectedTasks.length} 个任务
          </p>
          {selectedTasks.length === 0 ? (
            <div className="text-center text-xs text-claude-textSecondary">这一天没有任务</div>
          ) : (
            <div className="space-y-1">
              {selectedTasks.map(task => {
                const semantic = resolveTaskDate(task);
                return (
                  <button
                    type="button"
                    key={`${task.source}:${task.id}`}
                    data-testid={`calendar-task-${task.id}`}
                    onClick={() => onOpenTask(task)}
                    className="w-full text-left px-2 py-1.5 rounded-lg bg-claude-surfaceInset hover:bg-claude-border transition-colors"
                  >
                    <div className="flex items-center gap-1.5 text-xs">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          task.status === 'failed'
                            ? 'bg-claude-error'
                            : task.enabled === false
                              ? 'bg-claude-textTertiary'
                              : 'bg-claude-accent'
                        }`}
                      />
                      <span
                        data-source={task.source}
                        className={`shrink-0 rounded px-1 py-0.5 text-[9px] ${
                          task.source === 'managed'
                            ? 'bg-claude-purple/10 text-claude-purple'
                            : task.source === 'queue'
                              ? 'bg-claude-blue/10 text-claude-blue'
                              : 'bg-claude-warning/10 text-claude-warning'
                        }`}
                      >
                        {SOURCE_LABEL[task.source]}
                      </span>
                      <span className="font-medium text-claude-text truncate">{task.name}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-claude-textTertiary">
                        {CANONICAL_STATUS_LABEL[task.status]}
                      </span>
                    </div>
                    <p className="text-[10px] text-claude-textSecondary mt-0.5 truncate">
                      {semantic
                        ? `${DATE_SEMANTIC_LEGEND.find(e => e.key === semantic.semantic)?.label ?? ''} · `
                        : ''}
                      {task.content.slice(0, 48)}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default CalendarView;
