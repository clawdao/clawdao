/**
 * `features/feedback/employeeOptions.ts` —— 排期弹窗的**执行人清单**（plan 122 W6）
 *
 * ## ⭐ 红线（Lead 裁决：「执行人清单只能来自本机 sidecar 的 employees，调不到就不给选，不要伪造」）
 *
 * - 清单**只**来自本机 sidecar 的 `employee_list`（`employees` 表，本机真源）；
 * - 调不到（无 sidecar / 未配对 / 无组织）⇒ **不给选**（`options: []` + 人话原因），
 *   **绝不**用 mock / 演示名字（原型里的「李工 / 王工 / 赵工」是 demo 数据，不是产品数据）；
 * - 空清单本身也是**合法状态**（编排器自选执行人 ⇒ `assigneeId` 不传）。
 *
 * @module features/feedback/employeeOptions
 */
import { invoke, isTauriMode } from '../../services/tauri';
import { toUserFacingError } from '../../services/gatewayError';

/** 一个可选执行人。 */
export interface EmployeeOption {
  id: string;
  name: string;
}

/** 取执行人清单的结果。 */
export interface EmployeeOptionsResult {
  options: EmployeeOption[];
  /** `false` ⇒ 调不到（界面显示原因，且**不给选**）。 */
  available: boolean;
  /** 人话原因（`available === false` 时有值）。 */
  reason?: string;
}

/** sidecar 员工行的最小形状（只取 id / name，别的一概不要）。 */
interface RawEmployee {
  id?: unknown;
  name?: unknown;
}

/**
 * 取本机 sidecar 的员工清单。
 *
 * @param orgId 当前组织 id（`employee_list` 按 org 过滤）。为空 ⇒ 调不到（不猜组织）。
 */
export async function loadEmployeeOptions(orgId?: string | null): Promise<EmployeeOptionsResult> {
  if (!isTauriMode()) {
    return { options: [], available: false, reason: '当前不在桌面端环境，读不到本机员工清单' };
  }
  if (!orgId) {
    return { options: [], available: false, reason: '当前没有组织上下文，读不到本机员工清单' };
  }
  try {
    const raw = await invoke<RawEmployee[]>('employee_list', { orgId });
    const list = Array.isArray(raw) ? raw : [];
    const options: EmployeeOption[] = [];
    for (const row of list) {
      const id = typeof row?.id === 'string' ? row.id : '';
      if (!id) continue;
      options.push({ id, name: typeof row?.name === 'string' && row.name ? row.name : id });
    }
    return { options, available: true };
  } catch (error) {
    return { options: [], available: false, reason: toUserFacingError(error) };
  }
}
