/**
 * employeeImport.ts — 把市场里的「数字员工」资产落成 employees 表的行
 *
 * v1.0.32 / plan 069
 *
 * 复用既有链路，**不新写一条导入**：
 * · 正文解析 → `marketplaceTransfer` 的信封 + `presetTransfer.parsePresetsFile` 同构
 * · preset → employee 的字段映射 → `employeeTemplateMapping.presetToEmployeeInput`
 * · 落库 → `employee.slice` 的 `createEmployee` thunk
 *
 * 为什么要单独抽出来：市场导入与「员工模板」弹窗导入**必须得到同一个结果**。
 * 两处各写一份映射，迟早漂移（plan 052 B-8 记的就是这类重复）。
 */

import { presetToEmployeeInput } from '../employeeTemplateMapping';
import type { CreateEmployeeInput } from '@clawdao/shared-types';
import type { MarketplaceSnapshot } from './marketplaceTransfer';

export type EmployeeImportResult =
  | { ok: true; message: string; created: number }
  | { ok: false; message: string };

/** 依赖注入：真正落库要 redux dispatch，这里只声明需要什么，便于单测 */
export interface EmployeeImportDeps {
  createEmployee: (input: CreateEmployeeInput) => Promise<unknown>;
  /** ⚠️ `presetToEmployeeInput` 要 orgId（员工是组织内的）——
   *  由调用方从当前组织取，不在服务里猜，否则会把员工挂到错的组织。 */
  orgId: string;
}

/**
 * 从 snapshot 里取出 presets。
 *
 * ⚠️ 先校验再取：市场正文是**别人做的**，不能因为 `presets` 是数组就直接信。
 * 这里只要求它是数组且非空 —— 单个 preset 的字段完整性交给
 * `presetToEmployeeInput`，它对缺字段有既有处理。
 */
export function readPresets(
  snapshot: MarketplaceSnapshot,
): { presets: unknown[]; problems: string[] } {
  if (snapshot.assetType !== 'employee') {
    return { presets: [], problems: [`这是个「${snapshot.assetType}」资产，不是数字员工`] };
  }
  const payload = snapshot.payload as { presets?: unknown } | null;
  if (!payload || typeof payload !== 'object') {
    return { presets: [], problems: ['正文不是对象'] };
  }
  if (!Array.isArray(payload.presets)) {
    return { presets: [], problems: ['正文里没有 presets 数组'] };
  }
  if (payload.presets.length === 0) {
    return { presets: [], problems: ['这个资产里没有任何员工模板'] };
  }
  return { presets: payload.presets, problems: [] };
}

/**
 * 落地：把资产里的每个员工模板落成 1 个员工。
 *
 * ⚠️ **逐个落地而不是事务**：中途失败时已建的那几个**保留**并在结果里说清楚，
 * 而不是整批回滚 —— 用户已经看到「建了 2 个」，悄悄回滚比报错更困惑。
 */
export async function importEmployeeTemplateSnapshot(
  snapshot: MarketplaceSnapshot,
  name: string,
  deps: EmployeeImportDeps,
): Promise<EmployeeImportResult> {
  const { presets, problems } = readPresets(snapshot);
  if (problems.length > 0) {
    return { ok: false, message: `无法导入「${name}」：${problems[0]}` };
  }
  if (!deps.orgId) {
    return { ok: false, message: '当前没有组织，无法导入员工模板' };
  }

  let created = 0;
  const failed: string[] = [];

  for (const raw of presets) {
    let input: CreateEmployeeInput;
    try {
      input = presetToEmployeeInput(raw as any, deps.orgId);
    } catch (err: any) {
      failed.push(`${(raw as any)?.name || '未命名'}（字段不合法：${err?.message || '未知'}）`);
      continue;
    }
    try {
      await deps.createEmployee(input);
      created += 1;
    } catch (err: any) {
      failed.push(`${input.name || '未命名'}（${err?.message || '创建失败'}）`);
    }
  }

  if (created === 0) {
    return {
      ok: false,
      message: `「${name}」一个员工都没建成：${failed[0] || '未知原因'}`,
    };
  }
  if (failed.length > 0) {
    return {
      ok: true,
      message: `已从「${name}」建成 ${created} 个员工；${failed.length} 个失败：${failed[0]}`,
      created,
    };
  }
  return {
    ok: true,
    message: `已从「${name}」建成 ${created} 个员工，可在「员工」页改名或删除`,
    created,
  };
}