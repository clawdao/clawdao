import React, { useState, useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { updateEmployee, selectEmployeeById } from '../../store/slices/employee.slice';
import type { AvatarType, EmployeeRole, EmployeeStatus, IMChannel } from '@clawdao/shared-types';
import { AVATAR_TYPES, normalizeAvatarType } from '@clawdao/shared-types';

interface EmployeeDetailProps {
  employeeId: string;
  onClose?: () => void;
}

// v1.0.33 / plan 052 B-8：这份 8 项候选表原本在
// `stage/components/CharacterSettingsModal.tsx` **重复定义了一份** ⇒ 必然漂移。
// 现统一从 services 取唯一实现。
// ⚠️ 标签不是门禁，真正的语义在 systemPrompt（plan 052 §0.2.1）。
import { CAPABILITY_OPTIONS } from '../../services/employeeCapabilityOptions';

export const EmployeeDetail: React.FC<EmployeeDetailProps> = ({
  employeeId,
  onClose,
}) => {
  const dispatch = useAppDispatch();
  const employee = useAppSelector(selectEmployeeById(employeeId));
  const [isEditing, setIsEditing] = useState(false);

  // Edit state
  const [editName, setEditName] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editRole, setEditRole] = useState<EmployeeRole>('member');
  const [editStatus, setEditStatus] = useState<EmployeeStatus>('created');
  const [editAvatarType, setEditAvatarType] = useState<AvatarType>('none');
  const [editVoiceProvider, setEditVoiceProvider] = useState('');
  const [editVoiceId, setEditVoiceId] = useState('');
  const [editModelProvider, setEditModelProvider] = useState('');
  const [editModelName, setEditModelName] = useState('');
  const [editCapabilities, setEditCapabilities] = useState<string[]>([]);

  const initEdit = useCallback(() => {
    if (!employee) return;
    setEditName(employee.name);
    setEditTitle(employee.title || '');
    setEditRole(employee.role);
    setEditStatus(employee.status);
    setEditAvatarType(normalizeAvatarType(employee.avatarType));
    setEditVoiceProvider(employee.voiceProvider || '');
    setEditVoiceId(employee.voiceId || '');
    setEditModelProvider(employee.modelProvider || '');
    setEditModelName(employee.modelName || '');
    setEditCapabilities([...employee.capabilities]);
    setIsEditing(true);
  }, [employee]);

  const handleSave = useCallback(() => {
    if (!employee) return;
    dispatch(
      updateEmployee({
        id: employee.id,
        name: editName,
        title: editTitle,
        role: editRole,
        status: editStatus,
        avatarType: editAvatarType,
        voiceProvider: editVoiceProvider,
        voiceId: editVoiceId,
        modelProvider: editModelProvider,
        modelName: editModelName,
        capabilities: editCapabilities,
      })
    );
    setIsEditing(false);
  }, [employee, dispatch, editName, editTitle, editRole, editStatus, editAvatarType, editVoiceProvider, editVoiceId, editModelProvider, editModelName, editCapabilities]);

  const toggleCap = useCallback((capId: string) => {
    setEditCapabilities((prev) =>
      prev.includes(capId) ? prev.filter((c) => c !== capId) : [...prev, capId]
    );
  }, []);

  if (!employee) {
    return (
      <div className="p-4 text-center text-claude-textSecondary text-sm">
        员工未找到
      </div>
    );
  }

  return (
    <div className="bg-claude-surface border border-claude-border rounded-lg p-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-full bg-claude-accent/10 flex items-center justify-center text-lg font-medium text-claude-accent">
            {employee.name.charAt(0).toUpperCase()}
          </div>
          <div>
            <h3 className="text-base font-semibold text-claude-text">
              {employee.name}
            </h3>
            <p className="text-xs text-claude-textSecondary">
              {employee.title || employee.role}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isEditing ? (
            <button
              onClick={initEdit}
              className="text-xs bg-claude-accent text-white rounded px-3 py-1.5 hover:opacity-90 transition-opacity"
            >
              编辑
            </button>
          ) : (
            <>
              <button
                onClick={() => setIsEditing(false)}
                className="text-xs bg-claude-surfaceInset border border-claude-border rounded px-3 py-1.5 text-claude-textSecondary"
              >
                取消
              </button>
              <button
                onClick={handleSave}
                className="text-xs bg-claude-accent text-white rounded px-3 py-1.5 hover:opacity-90 transition-opacity"
              >
                保存
              </button>
            </>
          )}
          <button
            onClick={onClose}
            className="text-xs text-claude-textSecondary hover:text-claude-text"
          >
            关闭
          </button>
        </div>
      </div>

      {isEditing ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">姓名</label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">职位</label>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">角色</label>
              <select
                value={editRole}
                onChange={(e) => setEditRole(e.target.value as EmployeeRole)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              >
                <option value="director">CEO</option>
                <option value="manager">经理</option>
                <option value="member">成员</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">状态</label>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as EmployeeStatus)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              >
                <option value="created">已创建</option>
                <option value="ready">就绪</option>
                <option value="working">工作中</option>
                <option value="idle">空闲</option>
                <option value="error">错误</option>
                <option value="offline">离线</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-claude-textSecondary mb-1">形象类型</label>
            <div className="flex gap-2">
              {AVATAR_TYPES.map((type) => (
                <button
                  key={type}
                  onClick={() => setEditAvatarType(type)}
                  className={`px-3 py-1.5 rounded border text-xs ${
                    editAvatarType === type
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                      : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary'
                  }`}
                >
                  {type}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">语音提供商</label>
              <input
                type="text"
                value={editVoiceProvider}
                onChange={(e) => setEditVoiceProvider(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">语音 ID</label>
              <input
                type="text"
                value={editVoiceId}
                onChange={(e) => setEditVoiceId(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">模型提供商</label>
              <input
                type="text"
                value={editModelProvider}
                onChange={(e) => setEditModelProvider(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">模型名称</label>
              <input
                type="text"
                value={editModelName}
                onChange={(e) => setEditModelName(e.target.value)}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded px-2 py-1.5 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-claude-textSecondary mb-2">能力绑定</label>
            <div className="flex flex-wrap gap-2">
              {CAPABILITY_OPTIONS.map((cap) => (
                <button
                  key={cap.id}
                  onClick={() => toggleCap(cap.id)}
                  className={`px-2 py-1 rounded border text-xs ${
                    editCapabilities.includes(cap.id)
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                      : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary'
                  }`}
                >
                  {cap.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-xs text-claude-textSecondary block">角色</span>
              <span className="text-claude-text">{employee.role}</span>
            </div>
            <div>
              <span className="text-xs text-claude-textSecondary block">状态</span>
              <span
                className={`text-xs px-2 py-0.5 rounded-full ${
                  employee.status === 'working' || employee.status === 'ready'
                    ? 'bg-green-500/10 text-green-500'
                    : 'bg-gray-500/10 text-gray-500'
                }`}
              >
                {employee.status}
              </span>
            </div>
          </div>
          {employee.department && (
            <div>
              <span className="text-xs text-claude-textSecondary block">部门</span>
              <span className="text-claude-text">{employee.department}</span>
            </div>
          )}
          <div>
            <span className="text-xs text-claude-textSecondary block">形象类型</span>
            <span className="text-claude-text">{employee.avatarType}</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-xs text-claude-textSecondary block">语音</span>
              <span className="text-claude-text">
                {employee.voiceProvider ? `${employee.voiceProvider} / ${employee.voiceId || '-'}` : '未配置'}
              </span>
            </div>
            <div>
              <span className="text-xs text-claude-textSecondary block">模型</span>
              <span className="text-claude-text">
                {employee.modelProvider ? `${employee.modelProvider} / ${employee.modelName || '-'}` : '未配置'}
              </span>
            </div>
          </div>
          <div>
            <span className="text-xs text-claude-textSecondary block">能力</span>
            <div className="flex flex-wrap gap-1 mt-1">
              {employee.capabilities.length > 0
                ? employee.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="text-xs bg-claude-accent/10 text-claude-accent px-2 py-0.5 rounded"
                    >
                      {cap}
                    </span>
                  ))
                : <span className="text-xs text-claude-textSecondary">未配置</span>}
            </div>
          </div>
          <div>
            <span className="text-xs text-claude-textSecondary block">渠道</span>
            <div className="flex flex-wrap gap-1 mt-1">
              {employee.channels && employee.channels.length > 0
                ? employee.channels.map((ch: IMChannel) => (
                    <span
                      key={ch.type}
                      className={`text-xs px-2 py-0.5 rounded ${
                        ch.enabled
                          ? 'bg-green-500/10 text-green-500'
                          : 'bg-gray-500/10 text-gray-500'
                      }`}
                    >
                      {ch.type}
                    </span>
                  ))
                : <span className="text-xs text-claude-textSecondary">未绑定</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
