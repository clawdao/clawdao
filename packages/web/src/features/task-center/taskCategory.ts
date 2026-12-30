/**
 * `features/task-center/taskCategory.ts` —— 任务类别的**唯一定义**（plan 201 §1）
 *
 * ## 为什么要有这一层
 *
 * 任务中心原来的「承接任务」是一个**视图页签**，与「列表 / 日历 / 统计」并列 ——
 * 但它们是两个正交的轴（用户 2026-12-30：「本来是 3 类，结果单独拉出来一类，看不太懂」）：
 *
 * | 轴 | 取值 | 作用 |
 * |---|---|---|
 * | 视图轴 | `列表` / `日历` / `统计` | 同一批任务的不同看法（全局操作） |
 * | 类别轴 | `全部` / `队列作业` / `定时任务` / `托管承接单` | 按来源筛任务（`source` 映射） |
 *
 * ⇒ 类别**只**是筛选，不是第四个页签。类别名与说明只在本文件定义一次
 *   （卡片行、列表分段标题、日历图例都从这里取，不各写一套）。
 *
 * @module features/task-center/taskCategory
 */
import type { UnifiedSource, UnifiedTask } from './unifiedTask';

/** 类别轴取值（`all` 不过滤；其余与 `UnifiedSource` 一一对应）。 */
export type TaskCategoryKey = 'all' | UnifiedSource;

/** 一个类别的定义（名称 / 说明 / 来源 / 空态提示）。 */
export interface TaskCategoryDef {
  key: TaskCategoryKey;
  /** 界面类别名。 */
  label: string;
  /** 对应任务来源；`all` 没有来源（`null`）。 */
  source: UnifiedSource | null;
  /** 来源说明（一句话说清这类任务是什么）。 */
  description: string;
  /** 空态补充提示（没有该类任务时告诉用户怎么产生）。 */
  emptyHint: string;
}

/** 类别轴（**顺序即 UI 顺序**）：全部 → 队列作业 → 定时任务 → 托管承接单。 */
export const TASK_CATEGORIES: readonly TaskCategoryDef[] = [
  {
    key: 'all',
    label: '全部',
    source: null,
    description: '三类执行任务都在这里',
    emptyHint: '',
  },
  {
    key: 'queue',
    label: '队列作业',
    source: 'queue',
    description: '定时/循环到点、应用安装、立即执行等运行中的作业',
    emptyHint: '定时任务到点、安装应用或立即执行任务后会出现在这里。',
  },
  {
    key: 'scheduled',
    label: '定时任务',
    source: 'scheduled',
    description: '本地调度定义，到点生成队列作业',
    emptyHint: '点右上角「+ 新建任务」创建一条定时/循环任务。',
  },
  {
    key: 'managed',
    label: '托管承接单',
    source: 'managed',
    description: '勾了「交给 ClawDao 自动处理」、已由 ClawDao 接手执行的反馈条目（创意任务、issue 修改等）',
    emptyHint: '在「发现 › 反馈」里给一条 issue 开「交给 ClawDao 自动处理」后，它会出现在这里。',
  },
];

/** 列表分段 / 日历着色只取三个真实类别（不含「全部」）。 */
export interface TaskSectionDef extends TaskCategoryDef {
  key: UnifiedSource;
  source: UnifiedSource;
}

export const TASK_SECTIONS: readonly TaskSectionDef[] = TASK_CATEGORIES.filter(
  (c): c is TaskSectionDef => c.key !== 'all' && c.source !== null,
);

/** 按 key 取类别定义（未知 key 回落「全部」）。 */
export function taskCategoryDef(key: TaskCategoryKey): TaskCategoryDef {
  return TASK_CATEGORIES.find(c => c.key === key) ?? TASK_CATEGORIES[0];
}

/** 类别 → 任务来源（`all` ⇒ `null`）。 */
export function taskSourceOfCategory(key: TaskCategoryKey): UnifiedSource | null {
  return taskCategoryDef(key).source;
}

/**
 * 按类别筛选（纯函数；`all` 原样返回同一引用 —— 不制造新数组）。
 *
 * ⚠️ 放在这里而不是组件里：`TaskCenterPanel` 的统计守卫禁止面板内出现
 *   `.filter(... .status === ...)` 形态的现算（plan 122 G11）。
 */
export function filterTasksByCategory(
  tasks: ReadonlyArray<UnifiedTask>,
  category: TaskCategoryKey,
): UnifiedTask[] {
  const source = taskSourceOfCategory(category);
  if (!source) return tasks as UnifiedTask[];
  return tasks.filter(t => t.source === source);
}

/** 把任务按来源分成三段（**固定 key 集**；空段也给空数组，供列表分段渲染）。 */
export function groupTasksBySource(
  tasks: ReadonlyArray<UnifiedTask>,
): Record<UnifiedSource, UnifiedTask[]> {
  const grouped: Record<UnifiedSource, UnifiedTask[]> = {
    queue: [],
    scheduled: [],
    managed: [],
  };
  for (const task of tasks) {
    const bucket = grouped[task.source];
    if (bucket) bucket.push(task);
  }
  return grouped;
}
