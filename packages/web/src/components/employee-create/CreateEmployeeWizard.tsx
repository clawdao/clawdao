/**
 * Plan 052 §1.3 — CreateEmployeeWizard (3 steps).
 *
 *   Step 1: pick source — fromTemplate / fromEmployee / fromBlank
 *   Step 2: edit name + bio + systemPrompt + tags
 *   Step 3: preview → confirm
 *
 * On confirm, dispatch `createEmployee` thunk (which routes through the
 * `employee_create` IPC + auto memory sync).
 *
 * ponytail: this lives in one file because the 3 steps share form state
 * and lifting that into 3 separate components just to file-split would
 * add a Redux slice for no real win. Plan 052 §1.3 suggested 3 separate
 * files; we keep them as inline subcomponents here for now (under ~300
 * lines total).
 */

import React, { useEffect, useState, useMemo } from 'react';
import {
  Modal,
  Steps,
  Button,
  Form,
  Input,
  Select,
  message,
  Radio,
  Alert,
} from 'antd';
import type { RadioChangeEvent } from 'antd';
import { useDispatch, useSelector } from 'react-redux';
import type { Employee } from '@clawdao/shared-types';
import { createEmployee } from '../../store/slices/employee.slice';
import { listLocalTemplates, type TemplateMeta } from '../../services/employeeTemplateStorage';
import { fetchEmployees } from '../../store/slices/employee.slice';
import { selectCurrentOrg } from '../../store/slices/org.slice';
import { REGISTRY, applyTemplate, type EmployeeTemplate } from '../../employees/employee-registry';
import { deriveEmployeeInput } from '../../employees/duplicate';
import { importEmployeeFromYaml } from '../../employees/install';
import type { AppDispatch, RootState } from '../../store';
import { SparklesIcon } from '@heroicons/react/24/outline';

type SourceKind = 'template' | 'employee' | 'blank';

interface WizardForm {
  source: SourceKind;
  templateId?: string;
  templateFile?: string; // local YAML
  employeeId?: string;
  name: string;
  title?: string;
  description?: string;
  tags?: string[];
  systemPrompt?: string;
  personality?: string;
}

const DEFAULT_FORM: WizardForm = {
  source: 'template',
  name: '',
};

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated?: (employee: Employee) => void;
  /** ⭐ 用户 2026-11-29 批注「让AI帮我创建」入口（用 employee-creator 模板）。 */
  onAiCreate?: () => void;
}

export const CreateEmployeeWizard: React.FC<Props> = ({ open, onClose, onCreated, onAiCreate }) => {
  const dispatch = useDispatch<AppDispatch>();
  const currentOrg = useSelector(selectCurrentOrg);
  const employees = useSelector((s: RootState) => s.employee.items);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<WizardForm>(DEFAULT_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [localTemplates, setLocalTemplates] = useState<TemplateMeta[]>([]);

  useEffect(() => {
    if (!open) return;
    void dispatch(fetchEmployees(currentOrg?.id ?? 'default'));
    void listLocalTemplates()
      .then(setLocalTemplates)
      .catch(() => setLocalTemplates([]));
  }, [open, dispatch, currentOrg?.id]);

  const reset = () => {
    setStep(0);
    setForm(DEFAULT_FORM);
    setSubmitting(false);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const update = <K extends keyof WizardForm>(k: K, v: WizardForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const handleConfirm = async () => {
    if (!form.name) {
      void message.warning('请填写员工名');
      return;
    }
    setSubmitting(true);
    try {
      let input: Parameters<typeof createEmployee>[0];
      if (form.source === 'template') {
        if (form.templateFile) {
          // Local YAML
          const list = await listLocalTemplates();
          const meta = list.find((t) => t.name === form.templateFile);
          if (!meta) throw new Error(`template ${form.templateFile} not found`);
          const { readEmployeeTemplate } = await import('../../employees/install');
          const manifest = await readEmployeeTemplate(meta.path);
          const text = JSON.stringify(manifest);
          const employee = await importEmployeeFromYaml(text, { name: form.name });
          void message.success(`已创建员工：${employee.name}`);
          onCreated?.(employee);
          handleClose();
          return;
        }
        if (!form.templateId) throw new Error('未选模板');
        const baseInput = applyTemplate(form.templateId, form.name, currentOrg?.id ?? 'default');
        if (!baseInput) throw new Error(`未找到模板 ${form.templateId}`);
        input = {
          ...baseInput,
          ...(form.title ? { title: form.title } : {}),
          ...(form.description ? { bio: form.description } : {}),
          ...(form.systemPrompt ? { systemPrompt: form.systemPrompt } : {}),
          ...(form.personality ? { personality: form.personality } : {}),
          capabilities: baseInput.capabilities,
        } as Parameters<typeof createEmployee>[0];
      } else if (form.source === 'employee') {
        if (!form.employeeId) throw new Error('未选源员工');
        const src: Employee | undefined = employees.find((e: Employee) => e.id === form.employeeId);
        if (!src) throw new Error(`源员工 ${form.employeeId} 不存在`);
        const derived = deriveEmployeeInput(src, {
          name: form.name,
          title: form.title,
          bio: form.description,
          systemPrompt: form.systemPrompt,
          personality: form.personality,
        });
        input = derived as Parameters<typeof createEmployee>[0];
      } else {
        input = {
          name: form.name,
          title: form.title,
          bio: form.description,
          systemPrompt: form.systemPrompt,
          personality: form.personality,
          role: 'member',
          orgId: currentOrg?.id ?? 'default',
          status: 'inactive',
          avatarType: 'none',
          capabilities: [],
          knowledgeBaseIds: [],
          channels: [],
        } as Parameters<typeof createEmployee>[0];
      }

      const result = await dispatch(createEmployee(input));
      if (createEmployee.fulfilled.match(result)) {
        void message.success(`已创建员工：${result.payload.name}`);
        onCreated?.(result.payload);
        handleClose();
      } else {
        throw new Error(String(result.payload ?? '创建失败'));
      }
    } catch (e) {
      void message.error(`创建失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={
        <div className="flex items-center justify-between w-full gap-4 pr-2">
          <span>新建员工</span>
          {/* ⭐ 2026-11-29 图3批注：标题栏醒目入口（与技能弹窗一致） */}
          {onAiCreate && (
            <button
              type="button"
              onClick={onAiCreate}
              data-testid="wizard-ai-create"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors"
              title="跳到 CEO 对话，用 employee-creator 模板让 AI 创建"
            >
              <SparklesIcon className="w-3.5 h-3.5" />
              让AI帮我创建
            </button>
          )}
        </div>
      }
      onCancel={handleClose}
      width={640}
      footer={
        <>
          {step > 0 && <Button onClick={() => setStep((s) => s - 1)}>上一步</Button>}
          {step < 2 && (
            <Button type="primary" onClick={() => setStep((s) => s + 1)}>
              下一步
            </Button>
          )}
          {step === 2 && (
            <Button type="primary" loading={submitting} onClick={handleConfirm}>
              确认创建
            </Button>
          )}
        </>
      }
    >
      <Steps
        current={step}
        items={[
          { title: '选择来源' },
          { title: '填写信息' },
          { title: '预览' },
        ]}
      />
      <div className="mt-6">
        {step === 0 && (
          <SourceStep
            form={form}
            update={update}
            employees={employees}
            localTemplates={localTemplates}
          />
        )}
        {step === 1 && <FieldsStep form={form} update={update} />}
        {step === 2 && <PreviewStep form={form} employees={employees} localTemplates={localTemplates} />}
      </div>
    </Modal>
  );
};

// ── Step 1 — Source ─────────────────────────────────────────────────

const SourceStep: React.FC<{
  form: WizardForm;
  update: <K extends keyof WizardForm>(k: K, v: WizardForm[K]) => void;
  employees: Employee[];
  localTemplates: TemplateMeta[];
}> = ({ form, update, employees, localTemplates }) => {
  return (
    <div className="space-y-4">
      <Radio.Group
        value={form.source}
        onChange={(e: RadioChangeEvent) => update('source', e.target.value as SourceKind)}
      >
        <Radio value="template">基于模板（内置 4 个 + 本地 YAML）</Radio>
        <Radio value="employee">基于已有员工派生</Radio>
        <Radio value="blank">从空白开始</Radio>
      </Radio.Group>

      {form.source === 'template' && (
        <div className="space-y-3 pl-6 border-l-2 border-claude-border">
          <div>
            <div className="text-xs text-claude-textSecondary mb-2">内置模板</div>
            <div className="grid grid-cols-2 gap-2">
              {REGISTRY.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => update('templateId', t.id)}
                  className={`text-left p-3 rounded-lg border text-sm ${
                    form.templateId === t.id
                      ? 'border-claude-accent bg-claude-accent/10'
                      : 'border-claude-border hover:bg-claude-surfaceInset'
                  }`}
                >
                  <div className="font-medium">{t.title}</div>
                  <div className="text-xs text-claude-textSecondary mt-1">{t.bio}</div>
                </button>
              ))}
            </div>
          </div>
          {localTemplates.length > 0 && (
            <div>
              <div className="text-xs text-claude-textSecondary mb-2">本地 YAML</div>
              <Select
                className="w-full"
                placeholder="选择一个本地模板"
                value={form.templateFile || undefined}
                onChange={(v) => update('templateFile', v)}
                options={localTemplates.map((t) => ({ value: t.name, label: t.name }))}
                allowClear
              />
            </div>
          )}
        </div>
      )}

      {form.source === 'employee' && (
        <div className="pl-6 border-l-2 border-claude-border">
          {employees.length === 0 ? (
            <Alert type="info" message="还没有员工可供派生" showIcon />
          ) : (
            <Select
              className="w-full"
              placeholder="选择源员工"
              value={form.employeeId || undefined}
              onChange={(v) => update('employeeId', v)}
              options={employees.map((e) => ({ value: e.id, label: `${e.name} (${e.role})` }))}
            />
          )}
        </div>
      )}

      {form.source === 'blank' && (
        <div className="pl-6 border-l-2 border-claude-border text-sm text-claude-textSecondary">
          空白启动，所有字段在下一步填写。
        </div>
      )}
    </div>
  );
};

// ── Step 2 — Fields ────────────────────────────────────────────────

const FieldsStep: React.FC<{
  form: WizardForm;
  update: <K extends keyof WizardForm>(k: K, v: WizardForm[K]) => void;
}> = ({ form, update }) => (
  <Form layout="vertical">
    <Form.Item label="员工名" required>
      <Input
        value={form.name}
        onChange={(e) => update('name', e.target.value)}
        placeholder="例如：销售助理"
      />
    </Form.Item>
    <Form.Item label="职位">
      <Input
        value={form.title}
        onChange={(e) => update('title', e.target.value)}
        placeholder="例如：销售工程师"
      />
    </Form.Item>
    <Form.Item label="描述">
      <Input.TextArea
        rows={2}
        value={form.description}
        onChange={(e) => update('description', e.target.value)}
        placeholder="这个员工的职责"
      />
    </Form.Item>
    <Form.Item label="系统提示词">
      <Input.TextArea
        rows={4}
        value={form.systemPrompt}
        onChange={(e) => update('systemPrompt', e.target.value)}
        placeholder="定义员工的行为和风格"
      />
    </Form.Item>
    <Form.Item label="性格 / 语气">
      <Input
        value={form.personality}
        onChange={(e) => update('personality', e.target.value)}
        placeholder="例如：耐心细致、善于沟通"
      />
    </Form.Item>
  </Form>
);

// ── Step 3 — Preview ───────────────────────────────────────────────

const PreviewStep: React.FC<{
  form: WizardForm;
  employees: Employee[];
  localTemplates: TemplateMeta[];
}> = ({ form, employees, localTemplates }) => {
  const sourceLabel = useMemo(() => {
    if (form.source === 'blank') return '空白';
    if (form.source === 'template') {
      if (form.templateId) {
        const t: EmployeeTemplate | undefined = REGISTRY.find((r) => r.id === form.templateId);
        return `内置模板 · ${t?.title ?? form.templateId}`;
      }
      if (form.templateFile) return `本地 YAML · ${form.templateFile}`;
      return '模板（未选）';
    }
    const src = employees.find((e) => e.id === form.employeeId);
    return src ? `派生自 ${src.name}` : '已有员工（未选）';
  }, [form, employees, localTemplates]);

  return (
    <div className="space-y-3 text-sm">
      <Row label="来源" value={sourceLabel} />
      <Row label="员工名" value={form.name || '（未填）'} />
      <Row label="职位" value={form.title || '—'} />
      <Row label="描述" value={form.description || '—'} />
      <Row label="系统提示词" value={form.systemPrompt || '—'} />
      <Row label="性格" value={form.personality || '—'} />
    </div>
  );
};

const Row: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div>
    <div className="text-xs text-claude-textSecondary">{label}</div>
    <div className="whitespace-pre-wrap">{value}</div>
  </div>
);
