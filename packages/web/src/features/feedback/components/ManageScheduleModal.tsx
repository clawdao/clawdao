/**
 * `features/feedback/components/ManageScheduleModal.tsx` —— **托管排期弹窗**（plan 122 W6 / 设计底稿 §10.13.4 + demo F 节）
 *
 * ## 形态（用户验收过的三档）
 *
 * - **紧急插队**（`mgMode='urgent'`）—— 插到第 1 位 · 占紧急预留槽
 * - **正常排队**（`mgMode='normal'`）—— 排到队尾
 * - **定时排期**（`mgMode='scheduled'`）—— 指定时刻（才带出时间输入）
 *
 * ## ⭐ 两条硬约束
 *
 * 1. **勾选开关不直接托管** ⇒ 先弹这个弹窗；**取消 ⇒ 开关复位**（不残留勾选态）。
 * 2. **执行人清单只能来自本机 sidecar 的 employees**；调不到就**不给选**
 *    （显示原因，`assigneeId` 不传 ⇒ 编排器自选）。**绝不伪造**名字。
 *
 * ## ⚠️ G8/G9：界面不出现端点 / 字段名 / JSON；错误只显示人话。
 *
 * @module features/feedback/components/ManageScheduleModal
 */
import { useEffect, useMemo, useState } from 'react';

import { toUserFacingError } from '../../../services/gatewayError';
import { loadEmployeeOptions, type EmployeeOption } from '../employeeOptions';
import type { ManageMode, ManageRequest } from '../manageClient';
import { Alert } from './parts';

/** 三档策略的展示定义（**唯一**一份）。 */
export const MANAGE_MODE_OPTIONS: Array<{
  value: ManageMode;
  label: string;
  description: string;
}> = [
  {
    value: 'urgent',
    label: '紧急插队',
    description: '插到队首，占本机的紧急预留槽，可以不排队直接开始',
  },
  {
    value: 'normal',
    label: '正常排队',
    description: '排到队尾，按顺序执行',
  },
  {
    value: 'scheduled',
    label: '定时排期',
    description: '指定一个时刻开始执行（不是立刻）',
  },
];

/** 把 `Date` 格式化成 `datetime-local` 需要的本地串。 */
function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 输入串 ⇒ ISO（解析失败返回 `null` —— 不猜）。 */
export function parseLocalInput(value: string): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export interface ManageScheduleModalProps {
  open: boolean;
  publicNo: string;
  title: string;
  /** 当前组织（取员工清单用）；为空 ⇒ 不给选执行人。 */
  orgId?: string | null;
  /** 本机实例 id（拿不到就不传）。 */
  instanceId?: string | null;
  /**
   * ⭐ v1.0.35 / plan 123 —— **本机实例没在 ddn-hub 注册成功**的人话提示。
   *
   * 背景：服务端 `setManaged` 的 `instanceId` 判据要求实例注册在当前账号名下，
   *   否则 403「只能托管到你自己注册过的机器上」⇒ 提交前就说清楚，别等报错。
   */
  instanceWarning?: string | null;
  onCancel: () => void;
  onConfirm: (request: ManageRequest) => void | Promise<void>;
}

export function ManageScheduleModal({
  open,
  publicNo,
  title,
  orgId,
  instanceId,
  instanceWarning = null,
  onCancel,
  onConfirm,
}: ManageScheduleModalProps) {
  const [mode, setMode] = useState<ManageMode>('normal');
  /** 默认排期：一小时后（与 `CreateTaskModal` 的默认一致）。 */
  const [notBeforeLocal, setNotBeforeLocal] = useState(() =>
    toLocalInputValue(new Date(Date.now() + 3_600_000)),
  );
  const [assigneeId, setAssigneeId] = useState<string>('');
  const [employees, setEmployees] = useState<{ options: EmployeeOption[]; available: boolean; reason?: string }>({
    options: [],
    available: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 打开时拉一次本机员工清单（**调不到就不给选**）
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void loadEmployeeOptions(orgId).then(result => {
      if (alive) setEmployees(result);
    });
    return () => {
      alive = false;
    };
  }, [open, orgId]);

  // 关闭 ⇒ 复位（不残留勾选态）
  useEffect(() => {
    if (open) return;
    setMode('normal');
    setAssigneeId('');
    setError(null);
    setPending(false);
  }, [open]);

  const scheduledValid = useMemo(
    () => mode !== 'scheduled' || parseLocalInput(notBeforeLocal) !== null,
    [mode, notBeforeLocal],
  );

  if (!open) return null;

  const submit = async () => {
    if (!scheduledValid) {
      setError('请选择一个有效的开始时刻');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onConfirm({
        publicNo,
        mode,
        notBefore: mode === 'scheduled' ? parseLocalInput(notBeforeLocal) : null,
        assigneeId: assigneeId || null,
        instanceId: instanceId || null,
        title,
      });
    } catch (err) {
      setError(toUserFacingError(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={e => {
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
    >
      <div
        className="w-[520px] max-w-[92vw] max-h-[86vh] flex flex-col overflow-hidden rounded-[16px] bg-claude-surface shadow-2xl"
        data-testid="manage-schedule-modal"
        role="dialog"
        aria-modal="true"
        aria-label="托管排期"
      >
        <div className="h-1 bg-claude-accent shrink-0" />
        <header className="px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-claude-text">交给 ClawDao 自动处理</h2>
          <p className="mt-1 text-[11.5px] text-claude-textSecondary">
            {publicNo} · {title}
          </p>
        </header>

        <div className="flex-1 overflow-auto px-5 pb-4 space-y-4">
          {/* ① 三档策略 */}
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-claude-text">什么时候开始</div>
            <div className="space-y-1.5" data-testid="manage-mode-options">
              {MANAGE_MODE_OPTIONS.map(option => (
                <label
                  key={option.value}
                  data-testid={`manage-mode-${option.value}`}
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                    mode === option.value
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border hover:border-claude-accent/60'
                  }`}
                >
                  <input
                    type="radio"
                    name="manage-mode"
                    value={option.value}
                    checked={mode === option.value}
                    onChange={() => setMode(option.value)}
                    className="mt-0.5 shrink-0"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[12.5px] text-claude-text">{option.label}</span>
                    <span className="block text-[11px] text-claude-textSecondary">{option.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {/* ② 定时排期时刻（只有选「定时排期」才出现） */}
          {mode === 'scheduled' ? (
            <div>
              <label className="mb-1 block text-[12px] font-medium text-claude-text" htmlFor="manage-not-before">
                计划开始时刻
              </label>
              <input
                id="manage-not-before"
                type="datetime-local"
                value={notBeforeLocal}
                onChange={e => setNotBeforeLocal(e.target.value)}
                data-testid="manage-not-before"
                className="w-full rounded-lg border border-claude-border bg-claude-surface px-3 py-2 text-[12.5px] text-claude-text outline-none focus:border-claude-accent"
              />
            </div>
          ) : null}

          {/* ③ 执行人（可选；清单只来自本机 sidecar） */}
          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label className="text-[12px] font-medium text-claude-text" htmlFor="manage-assignee">
                指定执行人（可选）
              </label>
              {!employees.available ? (
                <span className="text-[10.5px] text-claude-textTertiary">读不到本机员工清单 ⇒ 不能指定</span>
              ) : null}
            </div>
            <select
              id="manage-assignee"
              value={assigneeId}
              onChange={e => setAssigneeId(e.target.value)}
              disabled={!employees.available || employees.options.length === 0}
              data-testid="manage-assignee"
              className="w-full rounded-lg border border-claude-border bg-claude-surface px-3 py-2 text-[12.5px] text-claude-text outline-none focus:border-claude-accent disabled:opacity-60"
            >
              <option value="">由编排器自选（按能力匹配）</option>
              {employees.options.map(option => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            {!employees.available && employees.reason ? (
              <p className="mt-1 text-[10.5px] text-claude-textTertiary" data-testid="manage-assignee-unavailable">
                {employees.reason}
              </p>
            ) : null}
          </div>

          {/* ⭐ plan 123 —— 本机实例没注册成功 ⇒ 托管单没法定向到这台电脑（提前说清） */}
          {instanceWarning ? (
            <div
              className="rounded-lg border border-claude-warning/40 bg-claude-warning/5 px-3 py-2 text-[11px] text-claude-textSecondary leading-relaxed"
              data-testid="manage-instance-warning"
            >
              {instanceWarning}
            </div>
          ) : null}

          {/* ④ 说明：托管事实在服务端（三端共享）+ 进度不上报 */}
          <div className="rounded-lg bg-claude-surfaceInset px-3 py-2 text-[11px] text-claude-textSecondary leading-relaxed">
            托管关系存在服务端 ⇒ <b>网站端与手机端立即可见</b>。
            ⭐ <b>执行进度（排队 / 百分比 / 产物）不上报服务端</b> —— 它是本机执行侧的事实，
            不是这台机器的客户端都看不到百分比（手机只看得到「已托管 / 排期 / 已下发 / 终态」）。
            <b>公共承接单与私有 issue 在这一点上完全一样</b>。
          </div>

          {error ? <Alert tone="error" title="没能开始托管">{error}</Alert> : null}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-claude-border px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            data-testid="manage-cancel"
            className="rounded-lg border border-claude-border px-3 py-1.5 text-[12px] text-claude-textSecondary hover:text-claude-text disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pending || !scheduledValid}
            data-testid="manage-confirm"
            className="rounded-lg bg-claude-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-claude-accentHover disabled:opacity-50"
          >
            {pending ? '提交中…' : '交给 ClawDao'}
          </button>
        </footer>
      </div>
    </div>
  );
}

export default ManageScheduleModal;
