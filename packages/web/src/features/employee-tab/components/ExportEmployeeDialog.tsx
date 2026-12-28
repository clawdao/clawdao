/**
 * ExportEmployeeDialog — Plan 052 §1.1 (W2.1)
 *
 * 3-destination template export for an Employee or AgentPreset:
 *   1. Save to local  → ~/.clawdao/employee-templates/<name>.yaml
 *   2. Copy YAML      → clipboard
 *   3. Copy base64    → clipboard (single-line portable format for IM/email)
 *   4. QR code        → scan + paste into another machine
 *
 * Reuses plan 051 W1.1's `exportEmployeeToYaml` + `writeEmployeeTemplate`.
 * `qrcode.react` is already shipped in desktop (used by NimQrPanel etc).
 */

import React, { useMemo, useState } from 'react';
import { Modal, Button, Form, Input, Select, message, Tabs } from 'antd';
import { QRCodeSVG } from 'qrcode.react';
import type { AgentPreset, Employee } from '@clawdao/shared-types';
import {
  exportEmployeeToYaml,
  writeEmployeeTemplate,
} from '../../../employees/publish';

const TAG_OPTIONS = [
  { value: 'chat', label: '对话' },
  { value: 'live-stream', label: '直播' },
  { value: 'code-review', label: '代码评审' },
  { value: 'data-analysis', label: '数据分析' },
  { value: 'custom', label: '自定义' },
];

export type ExportEmployeeInput =
  | { kind: 'employee'; employee: Employee }
  | { kind: 'preset'; preset: AgentPreset };

interface Props {
  input: ExportEmployeeInput | null;
  onClose: () => void;
}

function toEmployee(input: ExportEmployeeInput): Employee {
  if (input.kind === 'employee') return input.employee;
  // AgentPreset → Employee shim (preset has no avatar/channels/etc, fill blanks).
  const p = input.preset;
  return {
    id: p.identifier ?? p.id,
    name: p.name,
    title: p.roleTitle ?? p.defaultRoleTitle,
    role: 'preset',
    orgId: 'preset',
    status: 'inactive',
    avatarType: 'none',
    capabilities: p.defaultCapabilities ?? p.skills ?? [],
    knowledgeBaseIds: [],
    channels: [],
    bio: p.description,
    systemPrompt: p.systemPrompt ?? p.defaultSystemPrompt,
    personality: p.personality,
    extensions: {
      presetCategory: p.category,
      presetIcon: p.icon,
      presetColor: p.color,
      presetTools: p.tools ?? p.defaultTools ?? [],
    },
  } as unknown as Employee;
}

export const ExportEmployeeDialog: React.FC<Props> = ({ input, onClose }) => {
  const [form] = Form.useForm();
  const [tags, setTags] = useState<string[]>([]);
  const [yamlText, setYamlText] = useState<string>('');
  const [savedPath, setSavedPath] = useState<string>('');

  const employee = useMemo(() => (input ? toEmployee(input) : null), [input]);

  const visible = !!input;

  const ensureYaml = (): string => {
    if (yamlText) return yamlText;
    if (!employee) return '';
    // ponytail: tags are attached as a synthetic metadata tag entry so the
    // install path can re-hydrate them; YAML round-trip via the same manifest.
    const enriched = { ...employee, tags: tags.length ? tags : employee.tags };
    const text = exportEmployeeToYaml(enriched as Employee);
    setYamlText(text);
    return text;
  };

  const handleSaveLocal = async () => {
    if (!employee) return;
    try {
      ensureYaml();
      const path = await writeEmployeeTemplate(employee, form.getFieldValue('fileName') || undefined);
      setSavedPath(path);
      void message.success(`已保存到 ${path}`);
    } catch (e) {
      void message.error(`保存失败: ${String(e)}`);
    }
  };

  const handleCopyYaml = async () => {
    const text = ensureYaml();
    try {
      await navigator.clipboard.writeText(text);
      void message.success('YAML 已复制');
    } catch (e) {
      void message.error(`复制失败: ${String(e)}`);
    }
  };

  const handleCopyBase64 = async () => {
    const text = ensureYaml();
    const b64 = btoa(encodeURIComponent(text));
    try {
      await navigator.clipboard.writeText(b64);
      void message.success('Base64 已复制');
    } catch (e) {
      void message.error(`复制失败: ${String(e)}`);
    }
  };

  return (
    <Modal
      open={visible}
      onCancel={onClose}
      title="导出员工模板"
      footer={null}
      width={640}
    >
      {employee && (
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            fileName: `${employee.name.replace(/\s+/g, '-').toLowerCase()}.yaml`,
          }}
        >
          <Form.Item label="模板名" name="fileName" rules={[{ required: true }]}>
            <Input placeholder="例如：sales-bot.yaml" />
          </Form.Item>

          <Form.Item label="标签">
            <Select
              mode="multiple"
              options={TAG_OPTIONS}
              value={tags}
              onChange={setTags}
              placeholder="选择适用场景"
            />
          </Form.Item>

          {savedPath && (
            <div className="mb-3 text-xs text-green-400 break-all">
              ✓ 已保存：{savedPath}
            </div>
          )}

          <Tabs
            defaultActiveKey="local"
            items={[
              {
                key: 'local',
                label: '保存到本地',
                children: (
                  <div className="space-y-3">
                    <p className="text-sm text-claude-textSecondary">
                      写入 <code>~/.clawdao/employee-templates/</code>，可在「设置 → 模板」重新导入。
                    </p>
                    <Button type="primary" onClick={handleSaveLocal}>
                      保存
                    </Button>
                  </div>
                ),
              },
              {
                key: 'yaml',
                label: '复制 YAML',
                children: (
                  <div className="space-y-3">
                    <p className="text-sm text-claude-textSecondary">
                      复制文本到剪贴板，可粘到 IM / 邮件 / GitHub。
                    </p>
                    <Button onClick={handleCopyYaml}>复制</Button>
                  </div>
                ),
              },
              {
                key: 'base64',
                label: '复制 Base64',
                children: (
                  <div className="space-y-3">
                    <p className="text-sm text-claude-textSecondary">
                      单行 base64 适合内嵌到 URL / 短消息。
                    </p>
                    <Button onClick={handleCopyBase64}>复制</Button>
                  </div>
                ),
              },
              {
                key: 'qr',
                label: '二维码',
                children: (
                  <div className="space-y-3 flex flex-col items-center">
                    <p className="text-sm text-claude-textSecondary">
                      扫描后即可在另一台机器粘贴还原。
                    </p>
                    <QRCodeSVG value={ensureYaml()} size={200} />
                  </div>
                ),
              },
            ]}
          />
        </Form>
      )}
    </Modal>
  );
};
