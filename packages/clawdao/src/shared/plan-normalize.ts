/**
 * src/shared/plan-normalize.ts — v1.0.33 / fix-32 W1
 *
 * **`update_plan` 计划的唯一归一化实现**（sidecar 与 web 共用）。
 *
 * ## 为什么住在核心包的 `shared/` 里
 *
 * ⭐ 本仓已有一条成熟范式：人话层（`shared/exec-summary.ts`）就是放在这里，
 * 由 **sidecar 相对引用** + **web 通过 `@clawdao/clawdao/shared/*` 别名引用**
 * ⇒ 一份实现、两个消费者、不可能漂移。
 *
 * ⛔ 不能放 `packages/shared-types`：那个包 `private: true`、从不发布到 npm，
 * 而核心包（`@clawdao/clawdao`）是**唯一发布出去的包** ⇒ 核心包一旦 import 它，
 * `npm i -g @clawdao/clawdao` 就会炸（见 `src/shared/devSeedContents.ts` 的说明）。
 *
 * ## 契约变更（fix-32 W1 的核心）
 *
 * **旧契约**：同一时间至多一个 `in_progress` —— 违反就**硬拒**（工具返回错误）。
 *
 * **新契约**：同一时间至多一个 `in_progress` —— 违反就**归一化**
 * （保留**第一个** `in_progress`，其余降级为 `pending`）+ 在工具结果里追加一句
 * 人话提示（模型读得到，能自己纠正）。
 *
 * ### 为什么必须改（2026-10-25 用户实测取证）
 *
 * 硬拒在真实模型上**必然踩**：
 * - 模型经常一次给出 2 个 `in_progress`（并行推进是它的自然写法）；
 * - 硬拒 ⇒ 工具结果是**错误** ⇒ **计划快照不落地** ⇒ 前端「计划 0/7」永远不动；
 * - 而消息流那侧渲染的是**原始 args**（不校验）⇒ 于是「消息流显示新计划、
 *   弹窗显示旧计划」= 用户截图里那个**不同步**现象。
 *
 * ⇒ 归一化之后：侧写 echo 的是**归一化后的**计划，弹窗与消息流拿到**同一份**，
 * 两个面**按构造**就一致。
 */

/** 步骤三态。 */
export const PLAN_STATUSES = ['pending', 'in_progress', 'completed'] as const;

export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** 归一化后的单步。 */
export interface NormalizedPlanItem {
  step: string;
  status: PlanStatus;
}

/** 归一化后的计划快照。 */
export interface NormalizedPlanArgs {
  explanation?: string;
  plan: NormalizedPlanItem[];
}

/**
 * 归一化结果。`warnings` = 软提示（不是错误）。
 *
 * ⭐ 判别字段用**字符串**（`kind`）而不是布尔（`ok`）：
 * 前端的 tsconfig 是 `"strict": false` ⇒ `strictNullChecks` 关闭 ⇒
 * TypeScript **不会**按布尔字面量收窄联合类型 ⇒ 跨包调用时会拿到
 * 「Property 'code' does not exist on type 'PlanNormalizeResult'」。
 * 字符串字面量判别在两种 strict 设置下都能正常收窄 ⇒ 两侧一致。
 */
export type PlanNormalizeResult =
  | { kind: 'ok'; args: NormalizedPlanArgs; warnings: string[] }
  | { kind: 'error'; code: string; error: string };

/** 归一化过程中的软提示码（模型读得到，能自己纠正）。 */
export const PLAN_WARNING_MULTIPLE_IN_PROGRESS = 'MULTIPLE_IN_PROGRESS';

/**
 * ⭐ **单一进行中**归一化（两条渲染路径共用的唯一规则）。
 *
 * 保留**第一个** `in_progress`，其余**降级为 `pending`**。
 *
 * ⭐ 为什么保留「第一个」而不是「最后一个」：模型通常按计划顺序列出步骤，
 * 第一个 `in_progress` 才是它真正在做的事。
 *
 * @returns 被降级的步数（0 = 无需归一化）
 */
export function applySingleInProgress(
  items: NormalizedPlanItem[],
): { items: NormalizedPlanItem[]; demoted: number } {
  let seenInProgress = false;
  let demoted = 0;
  const out = items.map((item) => {
    if (item.status !== 'in_progress') return item;
    if (!seenInProgress) {
      seenInProgress = true;
      return item;
    }
    demoted += 1;
    return { ...item, status: 'pending' as PlanStatus };
  });
  return { items: out, demoted };
}

/**
 * **严格**归一化（sidecar 的 `update_plan` 扩展 + web 的镜像校验都用它）。
 *
 * 硬错误（仍然拒绝）：
 * - 参数不是对象
 * - `plan` 不是数组 / 空数组
 * - 某步 `step` 不是非空字符串
 * - 某步 `status` 不在三态内
 * - `explanation` 存在但不是字符串
 *
 * 软归一化（不再拒绝）：
 * - 多个 `in_progress` ⇒ 保留第一个，其余降级为 `pending` + 一条 warning
 */
export function normalizePlanArgs(raw: unknown): PlanNormalizeResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'error', code: 'INVALID_PLAN', error: 'update_plan 参数必须是对象' };
  }
  const obj = raw as Record<string, unknown>;
  const rawPlan = obj['plan'];
  if (!Array.isArray(rawPlan) || rawPlan.length === 0) {
    return { kind: 'error', code: 'INVALID_PLAN', error: 'plan 必须包含至少 1 个步骤' };
  }

  const items: NormalizedPlanItem[] = [];
  for (const [index, item] of rawPlan.entries()) {
    if (typeof item !== 'object' || item === null) {
      return { kind: 'error', code: 'INVALID_STEP', error: `plan[${index}].step 必须是非空字符串` };
    }
    const { step, status } = item as { step?: unknown; status?: unknown };
    if (typeof step !== 'string' || step.trim().length === 0) {
      return { kind: 'error', code: 'INVALID_STEP', error: `plan[${index}].step 必须是非空字符串` };
    }
    if (typeof status !== 'string' || !PLAN_STATUSES.includes(status as PlanStatus)) {
      return {
        kind: 'error',
        code: 'INVALID_STATUS',
        error: `plan[${index}].status 必须是 ${PLAN_STATUSES.join(' / ')} 之一`,
      };
    }
    items.push({ step: step.trim(), status: status as PlanStatus });
  }

  const explanation = obj['explanation'];
  if (explanation !== undefined && typeof explanation !== 'string') {
    return { kind: 'error', code: 'INVALID_EXPLANATION', error: 'explanation must be a string' };
  }

  const { items: normalized, demoted } = applySingleInProgress(items);
  const warnings: string[] = [];
  if (demoted > 0) {
    warnings.push(
      `同一时间最多只能有一个 in_progress 步骤；已把 ${demoted} 个多余的 in_progress 降级为 pending。`,
    );
  }

  const args: NormalizedPlanArgs = { plan: normalized };
  if (typeof explanation === 'string') args.explanation = explanation;
  return { kind: 'ok', args, warnings };
}

/**
 * **宽松**归一化（纯展示路径用：消息流里的计划块）。
 *
 * ⭐ 与严格版的差别只有两点：
 * 1. 非法 `status` 退化成 `pending`（而不是整份拒绝）—— 展示层不该因为
 *    模型写错一个状态就整块消失；
 * 2. 空 `step` 的项直接丢弃。
 *
 * ⭐ 但**「单一进行中」的降级规则与严格版逐字一致** ⇒ 消息流与弹窗
 * 对同一份原始 args 渲染出**同一个**计划（这正是 fix-32 W1 要修的「不同步」）。
 */
export function coercePlanItems(rawItems: unknown): {
  items: NormalizedPlanItem[];
  demoted: number;
} {
  if (!Array.isArray(rawItems)) return { items: [], demoted: 0 };
  const items: NormalizedPlanItem[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { step, status } = raw as { step?: unknown; status?: unknown };
    const text = typeof step === 'string' ? step.trim() : '';
    if (!text) continue;
    const st =
      typeof status === 'string' && PLAN_STATUSES.includes(status as PlanStatus)
        ? (status as PlanStatus)
        : 'pending';
    items.push({ step: text, status: st });
  }
  return applySingleInProgress(items);
}
