/**
 * NodeDetailPanel — 组织编排节点的详情/编辑面板
 *
 * v1.0.33 / plan 052 §0.2.4（用户 2026-10-12 实测反馈修正）
 *
 * ⚠️⚠️ **这个面板此前是「第三套员工字段」** ——
 *   它编辑的是**画布节点自己的 `data`**（岗位/角色目标/角色背景/技能/工具/行为开关），
 *   与 `CharacterSettingsModal`（员工模板/个性 Tab）**字段完全不同**，
 *   也与 `employees` 表**没有连接**：改这里只动画布节点，
 *   关掉重开、或去「员工模板」里看，那边**一个字都不会变**。
 *
 *   这正是 B-8「两套员工管理并存」的最后一处漏网。
 *
 * ⇒ 现在：**画布只管「位置 + 连线」，语义字段一律回落到真实 Employee。**
 *   · 面板读 `employees` 表里那个 employeeId 对应的员工
 *   · 编辑 ⇒ `updateEmployee` 直接落库（与员工模板走同一条路）
 *   · 画布节点只保留 `position` / `edges` / `status`（运行态）
 *
 * 字段与「员工模板 → 个性 Tab」保持一致（前 5 个高频字段）：
 * 名称 / 类别 / 角色 / 系统提示词 / 兜底员工。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import { message } from 'antd';
import {
  selectAllEmployees,
  updateEmployee,
} from '../../../store/slices/employee.slice';
import { CAPABILITY_OPTIONS } from '../../../services/employeeCapabilityOptions';
import type { Employee } from '@clawdao/shared-types';
import type { OrgNode } from '../types';

interface NodeDetailPanelProps {
  node: OrgNode | null;
  onClose: () => void;
  /** 节点位置等**画布专属**数据的回调（语义字段不再走这里） */
  onChange?: (id: string, updates: Partial<OrgNode['data']>) => void;
}

export const NodeDetailPanel: React.FC<NodeDetailPanelProps> = ({
  node,
  onClose,
  onChange,
}) => {
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const employees = useSelector(selectAllEmployees) as Employee[];
  const [saving, setSaving] = useState(false);

  // ⭐ 节点的 employeeId 就是真实员工 id（保存时已改为原样透传）
  const employee = useMemo(
    () => employees.find((e) => e.id === node?.data?.employeeId) ?? null,
    [employees, node?.data?.employeeId],
  );

  // 节点切换时重置「取消编辑」的保护态
  useEffect(() => {
    setSaving(false);
  }, [node?.id]);

  if (!node) return null;

  /** 语义字段 → 真实 employees 表 */
  const saveEmployee = async (patch: Partial<Employee>) => {
    if (!employee) {
      message.warning(
        '该节点没有绑定真实员工（可能是早期保存的旧数据）。' +
          '请删除该节点后，用「＋」从员工列表重新添加。',
      );
      return;
    }
    setSaving(true);
    try {
      await dispatch(updateEmployee({ id: employee.id, ...patch }) as any);
      message.success('已保存到员工资料（与「员工模板」是同一份数据）');
    } catch (err) {
      message.error(
        `保存失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  /** 仅画布专属：节点位置/颜色等 */
  const saveNodeOnly = (patch: Partial<OrgNode['data']>) => {
    onChange?.(node.id, patch);
  };

  return (
    <aside className="absolute top-0 right-0 h-full w-[380px] bg-white border-l border-claude-border shadow-xl flex flex-col z-20">
      <header className="px-4 py-3 border-b border-claude-border flex items-center gap-3">
        <span
          className="w-9 h-9 rounded-lg flex items-center justify-center text-lg"
          style={{ backgroundColor: `${employee?.color || node.data.color || '#3B82F6'}15` }}
        >
          {employee?.icon || node.data.icon || '👤'}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold text-claude-text truncate">
            {employee?.name || node.data.name || '未命名节点'}
          </div>
          <div className="text-[11px] text-claude-textSecondary truncate">
            {employee?.title || employee?.roleTitle || '—'}
          </div>
        </div>
        <button
          onClick={onClose}
          className="w-7 h-7 rounded-lg text-claude-textSecondary hover:bg-claude-surfaceInset"
          aria-label="关闭"
        >
          ✕
        </button>
      </header>

      {!employee ? (
        // ⭐ 没有真实员工时**如实告知**，而不是拿节点 data 冒充
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-3xl">⚠️</div>
          <div className="text-sm font-medium text-claude-text">
            该节点未绑定真实员工
          </div>
          <div className="text-xs text-claude-textSecondary leading-relaxed">
            画布节点必须对应一名真实员工，才能在这里编辑她的资料。<br />
            请删除该节点后，用左上角「＋」从员工列表重新添加。
          </div>
          <div className="text-[11px] text-claude-textSecondary mt-1 px-3 py-2 bg-claude-surfaceInset rounded-lg">
            节点 ID：{node.id.slice(0, 18)}…
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-4 space-y-4 text-sm">
          {saving && (
            <div className="text-[11px] text-claude-textSecondary">保存中…</div>
          )}

          <Field label="名称">
            <input
              value={employee.name ?? ''}
              onChange={(e) => saveEmployee({ name: e.target.value })}
              className="w-full px-3 py-2 border border-claude-border rounded-lg"
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="类别">
              <select
                value={employee.category ?? 'general'}
                onChange={(e) => saveEmployee({ category: e.target.value })}
                className="w-full px-3 py-2 border border-claude-border rounded-lg"
              >
                {['general', 'content', 'enterprise', 'development', 'marketing', 'support']
                  .map((c) => (
                    <option key={c} value={c}>
                      {{ general: '通用', content: '内容', enterprise: '企业',
                         development: '开发', marketing: '营销', support: '支持' }[c] ?? c}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="角色">
              <select
                value={employee.role ?? 'member'}
                onChange={(e) =>
                  saveEmployee({ role: e.target.value as Employee['role'] })
                }
                className="w-full px-3 py-2 border border-claude-border rounded-lg"
              >
                <option value="director">主管</option>
                <option value="manager">经理</option>
                <option value="member">成员</option>
              </select>
            </Field>
          </div>

          <Field label="职位">
            <input
              value={employee.title ?? ''}
              onChange={(e) => saveEmployee({ title: e.target.value })}
              className="w-full px-3 py-2 border border-claude-border rounded-lg"
            />
          </Field>

          <Field label="系统提示词">
            <textarea
              value={employee.systemPrompt ?? ''}
              onChange={(e) => saveEmployee({ systemPrompt: e.target.value })}
              rows={5}
              placeholder="这个员工擅长什么、会用什么工具、遇到要动手的事该怎么办"
              className="w-full px-3 py-2 border border-claude-border rounded-lg"
            />
            <div className="mt-1 text-[10px] text-claude-textSecondary">
              ⭐ CEO 派工时读的就是这段 —— 它决定谁能接什么活。
            </div>
          </Field>

          <Field label="兜底员工">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={!!employee.isFallback}
                onChange={(e) => saveEmployee({ isFallback: e.target.checked })}
              />
              <span className="text-xs">
                无精确匹配时由她接单（全局至多 1 名）
              </span>
            </label>
          </Field>

          <Field label="工具权限">
            <select
              value={employee.toolAccess ?? 'readwrite'}
              onChange={(e) =>
                saveEmployee({
                  toolAccess: e.target.value as 'none' | 'read' | 'readwrite',
                })
              }
              className="w-full px-3 py-2 border border-claude-border rounded-lg"
            >
              <option value="readwrite">可读写 + 可执行命令</option>
              <option value="read">只读</option>
              <option value="none">无工具</option>
            </select>
          </Field>

          <Field label="能力标签（可选）">
            <div className="flex flex-wrap gap-1.5">
              {CAPABILITY_OPTIONS.map((c) => {
                const on = (employee.capabilities ?? []).includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      const cur = employee.capabilities ?? [];
                      saveEmployee({
                        capabilities: on
                          ? cur.filter((x) => x !== c.id)
                          : [...cur, c.id],
                      });
                    }}
                    className={`px-2 py-1 rounded-full text-[11px] border ${
                      on
                        ? 'bg-claude-accent/10 border-claude-accent text-claude-accent'
                        : 'bg-claude-surfaceInset border-claude-border text-claude-textSecondary'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </Field>

          {/* v1.0.33 / plan 052 D-9：用户拍板**两个开关都保留在员工面板**。
              *
              * 2026-10-12 实测更正（写在这里免得下一个人又去删）：
              * · `canEscalate` 此前**零消费** —— 上报走 `<<escalate>>` 标签，
              *   标签解析出来的 EscalateCommand 只带 {to, reason, taskId}，
              *   从不查这个开关 ⇒「不允许上报」形同虚设。
              *   已接线：`escalateTask` 在入队前检查源员工的 canEscalate
              *   （taskQueue.slice.ts），false ⇒ 直接拒绝并说明原因。
              * · `canDelegate` 此前读的是 Pi agent registry（CEO 档案），
              *   **不在 employees 表里** ⇒ 判据 `=== false` 永远读到 undefined，
              *   派工闸门形同虚设。现已补 `can_delegate` 列并落库，
              *   闸门改为读真实员工档案。
              */}
          <div className="pt-3 border-t border-claude-border space-y-3">
            <h4 className="text-[11px] font-semibold text-claude-textSecondary uppercase tracking-wide">
              调度开关
            </h4>
            <Field label="允许向下级委派">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={employee.canDelegate !== false}
                  onChange={(e) => saveEmployee({ canDelegate: e.target.checked })}
                />
                <span className="text-xs">CEO 可以把任务派给她</span>
              </label>
            </Field>
            <Field label="允许向上级上报">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={employee.canEscalate !== false}
                  onChange={(e) => saveEmployee({ canEscalate: e.target.checked })}
                />
                <span className="text-xs">她遇到阻塞时可以上报给上级</span>
              </label>
              <div className="mt-1 text-[10px] text-claude-textSecondary">
                关闭后，她的 <code>{"<<escalate>>"}</code> 上报会被拒绝。
              </div>
            </Field>
          </div>

          <div className="pt-3 border-t border-claude-border space-y-3">
            <h4 className="text-[11px] font-semibold text-claude-textSecondary uppercase tracking-wide">
              画布专属
            </h4>
            <div className="grid grid-cols-2 gap-3">
              <Field label="图标">
                <input
                  value={employee.icon ?? ''}
                  maxLength={4}
                  onChange={(e) => saveEmployee({ icon: e.target.value })}
                  className="w-full px-3 py-2 border border-claude-border rounded-lg"
                />
              </Field>
              <Field label="颜色">
                <input
                  type="color"
                  value={employee.color ?? '#3B82F6'}
                  onChange={(e) => saveEmployee({ color: e.target.value })}
                  className="w-full h-9 border border-claude-border rounded-lg"
                />
              </Field>
            </div>
            <Field label="运行状态（只读）">
              {/* ⚠️ 2026-10-12 用户反馈：原来直接显示裸值 `idle`，
                  用户看不懂。走 i18n；查不到时回退中文，避免又露英文。 */}
              <div className="px-3 py-2 bg-claude-surfaceInset rounded-lg text-claude-textSecondary">
                {t(
                  `orgEditor.nodeStatuses.${node.data.status ?? 'idle'}`,
                  {
                    defaultValue:
                      ({
                        idle: '空闲', busy: '忙碌', waiting: '等待中',
                        error: '异常', offline: '离线', frozen: '已冻结',
                      } as Record<string, string>)[node.data.status ?? 'idle'] ??
                      '空闲',
                  },
                )}
              </div>
            </Field>
            <div className="text-[10px] text-claude-textSecondary leading-relaxed">
              上面的名称/类别/角色/提示词/兜底/权限改的是**员工资料**，
              与「员工模板 → 个性」是同一份数据；只有本区是画布自己的。
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="space-y-1">
    <label className="block text-[11px] font-medium text-claude-textSecondary">{label}</label>
    {children}
  </div>
);