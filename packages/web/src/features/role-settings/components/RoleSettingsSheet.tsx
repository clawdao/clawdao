import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { XMarkIcon, DocumentArrowDownIcon, UserIcon, CpuChipIcon, WrenchIcon } from '@heroicons/react/24/solid';
import type { RoleConfig, IdentityMode, MemoryMode } from '../types';
import { IDENTITY_MODES, MEMORY_MODES, SHEET_WIDTH } from './constants';

interface RoleSettingsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  initialData?: Partial<RoleConfig>;
  onSave: (config: RoleConfig) => void;
}

export const RoleSettingsSheet: React.FC<RoleSettingsSheetProps> = ({
  isOpen,
  onClose,
  initialData = {},
  onSave,
}) => {
  const { t } = useTranslation();
  
  const [activeTab, setActiveTab] = useState<'overview' | 'identity' | 'capability'>('overview');
  const [formData, setFormData] = useState<RoleConfig>({
    id: initialData.id || '',
    name: initialData.name || '',
    roleTitle: initialData.roleTitle,
    roleGoal: initialData.roleGoal,
    roleBackstory: initialData.roleBackstory,
    identityMode: initialData.identityMode || 'basic',
    memoryMode: initialData.memoryMode || 'short-term',
    skills: initialData.skills || [],
    tools: initialData.tools || [],
    mcpServers: initialData.mcpServers || [],
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  const tabs = [
    { key: 'overview' as const, label: '概览', icon: UserIcon },
    { key: 'identity' as const, label: '身份', icon: CpuChipIcon },
    { key: 'capability' as const, label: '能力', icon: WrenchIcon },
  ];

  const handleFieldChange = <K extends keyof RoleConfig>(key: K, value: RoleConfig[K]) => {
    setFormData((prev: RoleConfig) => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors((prev: Record<string, string>) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleAddItem = (field: 'skills' | 'tools' | 'mcpServers', value: string) => {
    const trimmedValue = value.trim();
    if (!trimmedValue) return;
    if (formData[field].includes(trimmedValue)) return;

    setFormData((prev: RoleConfig) => ({
      ...prev,
      [field]: [...prev[field], trimmedValue],
    }));
  };

  const handleRemoveItem = (field: 'skills' | 'tools' | 'mcpServers', index: number) => {
    setFormData((prev: RoleConfig) => ({
      ...prev,
      [field]: prev[field].filter((_item: string, i: number) => i !== index),
    }));
  };

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};
    if (!formData.name.trim()) {
      newErrors.name = '请输入角色名称';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    onSave(formData);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* 背景遮罩 */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      
      {/* Sheet 内容 */}
      <div
        className="relative w-full max-w-[480px] bg-white h-full shadow-2xl flex flex-col animate-slide-in"
        style={{ width: SHEET_WIDTH }}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <h2 className="text-lg font-semibold text-claude-text">
            {t('roleSettings.title')}
          </h2>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
        
        {/* Tab 导航 */}
        <div className="flex border-b border-claude-border">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-medium transition-colors relative ${
                  activeTab === tab.key
                    ? 'text-claude-accent'
                    : 'text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
                {activeTab === tab.key && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-claude-accent" />
                )}
              </button>
            );
          })}
        </div>
        
        {/* Tab 内容 */}
        <div className="flex-1 overflow-auto p-4">
          {/* 概览 Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* 角色名称 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('roleSettings.fields.name')}
                  <span className="text-red-500 ml-1">*</span>
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => handleFieldChange('name', e.target.value)}
                  placeholder={t('roleSettings.placeholders.name')}
                  className={`w-full px-3 py-2 bg-claude-surfaceInset border rounded-lg text-sm text-claude-text focus:outline-none transition-colors ${
                    errors.name ? 'border-red-500' : 'border-claude-border focus:border-claude-accent'
                  }`}
                />
                {errors.name && (
                  <p className="mt-1 text-xs text-red-500">{errors.name}</p>
                )}
              </div>
              
              {/* 岗位名称 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('roleSettings.fields.roleTitle')}
                </label>
                <input
                  type="text"
                  value={formData.roleTitle || ''}
                  onChange={(e) => handleFieldChange('roleTitle', e.target.value)}
                  placeholder={t('roleSettings.placeholders.roleTitle')}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                />
              </div>
              
              {/* 岗位目标 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('roleSettings.fields.roleGoal')}
                </label>
                <textarea
                  value={formData.roleGoal || ''}
                  onChange={(e) => handleFieldChange('roleGoal', e.target.value)}
                  placeholder={t('roleSettings.placeholders.roleGoal')}
                  rows={3}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>
              
              {/* 角色背景 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('roleSettings.fields.roleBackstory')}
                </label>
                <textarea
                  value={formData.roleBackstory || ''}
                  onChange={(e) => handleFieldChange('roleBackstory', e.target.value)}
                  placeholder={t('roleSettings.placeholders.roleBackstory')}
                  rows={3}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>
            </div>
          )}
          
          {/* 身份 Tab */}
          {activeTab === 'identity' && (
            <div className="space-y-6">
              {/* 身份模式选择 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('roleSettings.fields.identityMode')}
                </label>
                <div className="space-y-2">
                  {IDENTITY_MODES.map((mode) => (
                    <label
                      key={mode.value}
                      className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                        formData.identityMode === mode.value
                          ? 'border-claude-accent bg-claude-accent/5'
                          : 'border-claude-border hover:border-claude-accent/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="identityMode"
                        value={mode.value}
                        checked={formData.identityMode === mode.value}
                        onChange={(e) => handleFieldChange('identityMode', e.target.value as IdentityMode)}
                        className="w-4 h-4 accent-claude-accent"
                      />
                      <div className="flex-1">
                        <div className="font-medium text-claude-text">{mode.label}</div>
                        <div className="text-xs text-claude-textSecondary">{mode.description}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
              
              {/* 记忆模式选择 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('roleSettings.fields.memoryMode')}
                </label>
                <div className="space-y-2">
                  {MEMORY_MODES.map((mode) => (
                    <label
                      key={mode.value}
                      className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                        formData.memoryMode === mode.value
                          ? 'border-claude-accent bg-claude-accent/5'
                          : 'border-claude-border hover:border-claude-accent/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="memoryMode"
                        value={mode.value}
                        checked={formData.memoryMode === mode.value}
                        onChange={(e) => handleFieldChange('memoryMode', e.target.value as MemoryMode)}
                        className="w-4 h-4 accent-claude-accent"
                      />
                      <div className="flex-1">
                        <div className="font-medium text-claude-text">{mode.label}</div>
                        <div className="text-xs text-claude-textSecondary">{mode.description}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
          
          {/* 能力 Tab */}
          {activeTab === 'capability' && (
            <div className="space-y-6">
              {/* 技能 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('roleSettings.fields.skills')}
                </label>
                <div className="flex gap-2 mb-2">
                  <input
                    type="text"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddItem('skills', e.currentTarget.value);
                        e.currentTarget.value = '';
                      }
                    }}
                    placeholder={t('roleSettings.placeholders.skill')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // 从预设技能列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.skills.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.skills.map((skill: string, index: number) => (
                      <span
                        key={index}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-claude-surfaceInset rounded-md text-sm text-claude-text"
                      >
                        {skill}
                        <button
                          onClick={() => handleRemoveItem('skills', index)}
                          className="hover:text-red-500 transition-colors"
                        >
                          <XMarkIcon className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              
              {/* 工具 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('roleSettings.fields.tools')}
                </label>
                <div className="flex gap-2 mb-2">
                  <input
                    type="text"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddItem('tools', e.currentTarget.value);
                        e.currentTarget.value = '';
                      }
                    }}
                    placeholder={t('roleSettings.placeholders.tool')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // 从预设工具列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.tools.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.tools.map((tool: string, index: number) => (
                      <span
                        key={index}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-claude-surfaceInset rounded-md text-sm text-claude-text"
                      >
                        {tool}
                        <button
                          onClick={() => handleRemoveItem('tools', index)}
                          className="hover:text-red-500 transition-colors"
                        >
                          <XMarkIcon className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              
              {/* MCP 服务器 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('roleSettings.fields.mcpServers')}
                </label>
                <div className="flex gap-2 mb-2">
                  <input
                    type="text"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddItem('mcpServers', e.currentTarget.value);
                        e.currentTarget.value = '';
                      }
                    }}
                    placeholder={t('roleSettings.placeholders.mcpServer')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // 从已配置的 MCP 列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.mcpServers.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.mcpServers.map((server: string, index: number) => (
                      <span
                        key={index}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-claude-surfaceInset rounded-md text-sm text-claude-text"
                      >
                        {server}
                        <button
                          onClick={() => handleRemoveItem('mcpServers', index)}
                          className="hover:text-red-500 transition-colors"
                        >
                          <XMarkIcon className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        
        {/* 底部操作栏 */}
        <div className="flex items-center justify-between p-4 border-t border-claude-border">
          <button
            onClick={onClose}
            className="px-4 py-2 text-claude-text hover:text-claude-textSecondary transition-colors"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={handleSubmit}
            className="flex items-center gap-2 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
          >
            <DocumentArrowDownIcon className="w-4 h-4" />
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
};