/**
 * SettingsPanel/TaskExecutionTab — P0 follow-up to "一次只能运行 1 个任务".
 *
 * Lets the user configure how many tasks can run in parallel in the task
 * queue. The default used to be 1 (strictly sequential), which made the
 * 3-task list shown in the user's screenshot feel painfully slow. With
 * maxParallel=3, all 3 tasks fire at the same time and the user sees
 * parallel progress in the task panel.
 *
 * The actual enforcement lives in `processNextTask` thunk
 * (`store/slices/taskQueue.slice.ts`) — the gate
 * `if (isProcessing) return;` is replaced with
 * `if (runningCount >= maxParallel) return;`, and the body is
 * launched as a fire-and-forget IIFE so the thunk can pick up the
 * next task on the same tick.
 */

import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';

const MIN_PARALLEL = 1;
const MAX_PARALLEL = 16;
const MIN_TIMEOUT = 0; // 0 = no timeout
const MAX_TIMEOUT = 3600; // 1h

const PARALLEL_PRESETS: Array<{ value: number; label: string; hint: string }> = [
  { value: 1, label: '1 · 严格串行', hint: '一次只跑一个任务（旧行为，最保守）' },
  { value: 3, label: '3 · 平衡（推荐）', hint: '一次最多并行 3 个，覆盖大多数用例' },
  { value: 6, label: '6 · 较高吞吐', hint: '本地多 agent + 多个 LLM 任务时' },
  { value: 12, label: '12 · 激进', hint: '大量轻量任务（web 搜索、KB 检索等）' },
];

export const TaskExecutionTab: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);

  if (!settings) return null;

  // Tolerate older persisted settings that predate the taskExecution field.
  const cfg = settings.taskExecution ?? { maxParallel: 3, timeoutSecs: 600 };
  // 旧数据没有这个字段 ⇒ 视为关闭。
  const preventSleep = cfg.preventSleep === true;

  const setMaxParallel = (n: number) => {
    const clamped = Math.max(MIN_PARALLEL, Math.min(MAX_PARALLEL, Math.floor(n) || 1));
    dispatch(updateSettings({ taskExecution: { ...cfg, maxParallel: clamped } }));
  };

  const setTimeoutSecs = (n: number) => {
    const clamped = Math.max(MIN_TIMEOUT, Math.min(MAX_TIMEOUT, Math.floor(n) || 0));
    dispatch(updateSettings({ taskExecution: { ...cfg, timeoutSecs: clamped } }));
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <p className="text-sm text-claude-textSecondary">
        控制任务队列一次可以并行运行多少个任务。提升并行度可以显著减少批量任务的总耗时。
      </p>

      <section className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-medium text-claude-text">最大并行任务数</h3>
            <p className="text-xs text-claude-textSecondary mt-1">
              同时处于「执行中」状态的任务上限。系统会保持 ≤ 该值的任务并发执行，其余任务排队等待。
            </p>
          </div>
          <div className="text-2xl font-semibold text-claude-accent tabular-nums">
            {cfg.maxParallel}
          </div>
        </div>

        {/* Preset chips */}
        <div className="flex flex-wrap gap-2">
          {PARALLEL_PRESETS.map((p) => {
            const active = cfg.maxParallel === p.value;
            return (
              <button
                key={p.value}
                onClick={() => setMaxParallel(p.value)}
                title={p.hint}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  active
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surfaceInset text-claude-textSecondary hover:bg-claude-surfaceInset/80 hover:text-claude-text'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Manual input */}
        <div className="flex items-center gap-2">
          <label className="text-xs text-claude-textSecondary w-24">自定义：</label>
          <input
            type="number"
            min={MIN_PARALLEL}
            max={MAX_PARALLEL}
            value={cfg.maxParallel}
            onChange={(e) => setMaxParallel(Number(e.target.value))}
            className="w-20 px-2 py-1 rounded bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
          <span className="text-xs text-claude-textSecondary">（范围 1 – {MAX_PARALLEL}）</span>
        </div>
      </section>

      <section className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <div>
          <h3 className="text-sm font-medium text-claude-text">单任务超时（秒）</h3>
          <p className="text-xs text-claude-textSecondary mt-1">
            一个任务执行超过该时长会被自动标记为失败。设为 0 表示不超时。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={MIN_TIMEOUT}
            max={MAX_TIMEOUT}
            value={cfg.timeoutSecs}
            onChange={(e) => setTimeoutSecs(Number(e.target.value))}
            className="w-28 px-2 py-1 rounded bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
          <span className="text-xs text-claude-textSecondary">
            {cfg.timeoutSecs === 0
              ? '不超时'
              : cfg.timeoutSecs >= 60
                ? `= ${Math.floor(cfg.timeoutSecs / 60)} 分${cfg.timeoutSecs % 60 ? ` ${cfg.timeoutSecs % 60} 秒` : ''}`
                : '秒'}
          </span>
        </div>
      </section>

      {/* ⭐ v1.0.39 / plan 189 —— 任务运行时防止系统休眠 */}
      <section className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-medium text-claude-text">任务运行时防止系统休眠</h3>
            <p className="text-xs text-claude-textSecondary mt-1 leading-relaxed">
              有任务在执行时（对话、派工、定时任务），让电脑保持唤醒；全部结束后恢复系统默认的休眠行为。
              只阻止「空闲休眠」—— 合盖或手动让电脑睡眠仍会照常休眠。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={preventSleep}
            onClick={() => dispatch(updateSettings({ taskExecution: { ...cfg, preventSleep: !preventSleep } }))}
            className={`relative shrink-0 w-10 h-[22px] rounded-full transition-colors ${
              preventSleep ? 'bg-claude-accent' : 'bg-claude-surfaceInset'
            }`}
          >
            <span
              className={`absolute top-[2px] w-[18px] h-[18px] rounded-full bg-white shadow transition-transform ${
                preventSleep ? 'translate-x-[20px]' : 'translate-x-[2px]'
              }`}
            />
          </button>
        </div>
      </section>

      <section className="p-4 rounded-lg bg-blue-500/5 border border-blue-500/20 space-y-2">
        <h3 className="text-sm font-medium text-blue-700 dark:text-blue-300">运行时</h3>
        <p className="text-xs text-claude-textSecondary leading-relaxed">
          • 并行任务会共享本地 LLM / 工具的并发限制。如果遇到「429 Too Many Requests」或模型端限流，请调低并行数。<br />
          • 调度策略保持 FIFO（先入先出），按入队顺序逐个进入「执行中」。<br />
          • <code className="text-[11px] bg-claude-surfaceInset px-1 rounded">dependsOn</code> 字段仍然生效 —— 有依赖的任务会等所有依赖完成后才进入并行池。<br />
          • 设置修改后对**已入队**任务立即生效，无需重启。
        </p>
      </section>
    </div>
  );
};
