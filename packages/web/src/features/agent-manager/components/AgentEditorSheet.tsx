import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { XMarkIcon, DocumentArrowDownIcon, ExclamationCircleIcon, Cog6ToothIcon } from '@heroicons/react/24/solid';
import type { Employee, CreateEmployeeInput, UpdateEmployeeInput } from '@clawdao/shared-types';
import { IconPicker } from './IconPicker';
import { ColorPicker } from './ColorPicker';
import { CATEGORIES } from '../constants';
import { EDITOR_SHEET_WIDTH } from '../constants';
import type { AgentCategory } from '../types';
import { RoleSettingsSheet } from '../../role-settings';
import type { RoleConfig } from '../../role-settings';

interface AgentEditorSheetProps {
  mode: 'create' | 'edit';
  employee?: Employee | null;
  orgId?: string;
  onClose: () => void;
  onSave: (input: CreateEmployeeInput | UpdateEmployeeInput) => void;
}

type EditorTab = 'overview' | 'identity' | 'capability';

export const AgentEditorSheet: React.FC<AgentEditorSheetProps> = ({
  mode,
  employee,
  orgId,
  onClose,
  onSave,
}) => {
  const { t } = useTranslation();
  
  const [activeTab, setActiveTab] = useState<EditorTab>('overview');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showRoleSettings, setShowRoleSettings] = useState(false);

  // 初始化表单数据
  const [formData, setFormData] = useState({
    name: '',
    roleTitle: '',
    roleGoal: '',
    roleBackstory: '',
    icon: '',
    color: '#3B82F6',
    category: 'custom' as AgentCategory,
    skills: [] as string[],
    tools: [] as string[],
    mcpServers: [] as string[],
    identityMode: 'basic' as 'basic' | 'roleplay' | 'professional',
    memoryMode: 'short-term' as 'short-term' | 'long-term' | 'hybrid',
  });

  // 从 employee 加载数据
  useEffect(() => {
    if (mode === 'edit' && employee) {
      setFormData({
        name: employee.name || '',
        roleTitle: employee.roleTitle || '',
        roleGoal: employee.roleGoal || '',
        roleBackstory: employee.roleBackstory || '',
        icon: employee.icon || '',
        color: employee.color || '#3B82F6',
        category: (employee.category as AgentCategory) || 'custom',
        skills: employee.skills || [],
        tools: employee.tools || [],
        mcpServers: employee.mcpServers || [],
        identityMode: (employee.identityMode as 'basic' | 'roleplay' | 'professional') || 'basic',
        memoryMode: (employee.memoryMode as 'short-term' | 'long-term' | 'hybrid') || 'short-term',
      });
    }
  }, [mode, employee]);

  // 表单字段更新
  const handleFieldChange = (field: keyof typeof formData, value: any) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: '' }));
    }
  };

  // 添加技能/工具/MCP
  const handleAddItem = (field: 'skills' | 'tools' | 'mcpServers', value: string) => {
    if (!value.trim()) return;
    setFormData((prev) => ({
      ...prev,
      [field]: [...prev[field], value.trim()],
    }));
  };

  // 删除技能/工具/MCP
  const handleRemoveItem = (field: 'skills' | 'tools' | 'mcpServers', index: number) => {
    setFormData((prev) => ({
      ...prev,
      [field]: prev[field].filter((_, i) => i !== index),
    }));
  };

  // 表单验证
  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};
    
    if (!formData.name.trim()) {
      newErrors.name = t('agentManager.errors.nameRequired');
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // 提交表单
  const handleSubmit = () => {
    if (!validate()) return;

    const input = {
      ...formData,
      orgId: orgId || '',
    };

    onSave(input as CreateEmployeeInput | UpdateEmployeeInput);
  };

  // Tab 配置
  const tabs: { key: EditorTab; label: string; icon: string }[] = [
    { key: 'overview', label: t('agentManager.tabs.overview'), icon: '📋' },
    { key: 'identity', label: t('agentManager.tabs.identity'), icon: '🎭' },
    { key: 'capability', label: t('agentManager.tabs.capability'), icon: '⚡' },
  ];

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
        style={{ width: EDITOR_SHEET_WIDTH }}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <h2 className="text-lg font-semibold text-claude-text">
            {mode === 'create' ? t('agentManager.createAgent') : t('agentManager.editAgent')}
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
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-medium transition-colors relative ${
                activeTab === tab.key
                  ? 'text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              <span>{tab.icon}</span>
              {tab.label}
              {activeTab === tab.key && (
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-claude-accent" />
              )}
            </button>
          ))}
        </div>
        
        {/* Tab 内容 */}
        <div className="flex-1 overflow-auto p-4">
          {/* 概览 Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* 图标和颜色选择 */}
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setShowIconPicker(!showIconPicker)}
                  className="w-20 h-20 rounded-xl flex items-center justify-center text-4xl bg-claude-surfaceInset hover:bg-claude-surfaceMuted transition-colors border-2 border-dashed border-claude-border"
                  style={{ backgroundColor: `${formData.color}15` }}
                >
                  {formData.icon || '👤'}
                </button>
                <button
                  onClick={() => setShowColorPicker(!showColorPicker)}
                  className="w-20 h-20 rounded-xl border-2 border-dashed border-claude-border hover:border-claude-accent transition-colors relative"
                  style={{ backgroundColor: formData.color }}
                >
                  <span className="absolute inset-0 flex items-center justify-center text-white font-bold text-xs">
                    {formData.color}
                  </span>
                </button>
              </div>
              
              {/* 图标选择器弹窗 */}
              {showIconPicker && (
                <div className="bg-claude-surfaceInset rounded-xl p-4">
                  <IconPicker
                    selectedIcon={formData.icon}
                    onChange={(icon) => {
                      handleFieldChange('icon', icon);
                      setShowIconPicker(false);
                    }}
                    onClose={() => setShowIconPicker(false)}
                  />
                </div>
              )}
              
              {/* 颜色选择器弹窗 */}
              {showColorPicker && (
                <div className="bg-claude-surfaceInset rounded-xl p-4">
                  <ColorPicker
                    selectedColor={formData.color}
                    onChange={(color) => {
                      handleFieldChange('color', color);
                      setShowColorPicker(false);
                    }}
                    onClose={() => setShowColorPicker(false)}
                  />
                </div>
              )}
              
              {/* 姓名 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('agentManager.fields.name')}
                  <span className="text-red-500 ml-1">*</span>
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => handleFieldChange('name', e.target.value)}
                  placeholder={t('agentManager.placeholders.name')}
                  className={`w-full px-3 py-2 bg-claude-surfaceInset border rounded-lg text-sm text-claude-text focus:outline-none transition-colors ${
                    errors.name ? 'border-red-500' : 'border-claude-border focus:border-claude-accent'
                  }`}
                />
                {errors.name && (
                  <p className="mt-1 text-xs text-red-500 flex items-center gap-1">
                    <ExclamationCircleIcon className="w-3 h-3" />
                    {errors.name}
                  </p>
                )}
              </div>
              
              {/* 岗位名称 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('agentManager.fields.roleTitle')}
                </label>
                <input
                  type="text"
                  value={formData.roleTitle}
                  onChange={(e) => handleFieldChange('roleTitle', e.target.value)}
                  placeholder={t('agentManager.placeholders.roleTitle')}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                />
              </div>
              
              {/* 岗位目标 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('agentManager.fields.roleGoal')}
                </label>
                <textarea
                  value={formData.roleGoal}
                  onChange={(e) => handleFieldChange('roleGoal', e.target.value)}
                  placeholder={t('agentManager.placeholders.roleGoal')}
                  rows={3}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>
              
              {/* 角色背景 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  {t('agentManager.fields.roleBackstory')}
                </label>
                <textarea
                  value={formData.roleBackstory}
                  onChange={(e) => handleFieldChange('roleBackstory', e.target.value)}
                  placeholder={t('agentManager.placeholders.roleBackstory')}
                  rows={3}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>
              
              {/* 分类 */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('agentManager.fields.category')}
                </label>
                <div className="flex flex-wrap gap-2">
                  {CATEGORIES.map((category) => (
                    <button
                      key={category.id}
                      onClick={() => handleFieldChange('category', category.id)}
                      className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                        formData.category === category.id
                          ? `${category.bgColor} ${category.color} ring-2 ring-offset-1 ring-current`
                          : 'bg-claude-surfaceInset text-claude-text hover:bg-claude-surfaceMuted'
                      }`}
                    >
                      {category.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          
          {/* 身份 Tab */}
          {activeTab === 'identity' && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('agentManager.fields.identityMode')}
                </label>
                <div className="space-y-2">
                  {([
                    { value: 'basic', label: t('agentManager.identityModes.basic'), desc: t('agentManager.identityModes.basicDesc') },
                    { value: 'roleplay', label: t('agentManager.identityModes.roleplay'), desc: t('agentManager.identityModes.roleplayDesc') },
                    { value: 'professional', label: t('agentManager.identityModes.professional'), desc: t('agentManager.identityModes.professionalDesc') },
                  ] as const).map((mode) => (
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
                        onChange={(e) => handleFieldChange('identityMode', e.target.value)}
                        className="w-4 h-4 accent-claude-accent"
                      />
                      <div className="flex-1">
                        <div className="font-medium text-claude-text">{mode.label}</div>
                        <div className="text-xs text-claude-textSecondary">{mode.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  {t('agentManager.fields.memoryMode')}
                </label>
                <div className="space-y-2">
                  {([
                    { value: 'short-term', label: t('agentManager.memoryModes.shortTerm'), desc: t('agentManager.memoryModes.shortTermDesc') },
                    { value: 'long-term', label: t('agentManager.memoryModes.longTerm'), desc: t('agentManager.memoryModes.longTermDesc') },
                    { value: 'hybrid', label: t('agentManager.memoryModes.hybrid'), desc: t('agentManager.memoryModes.hybridDesc') },
                  ] as const).map((mode) => (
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
                        onChange={(e) => handleFieldChange('memoryMode', e.target.value)}
                        className="w-4 h-4 accent-claude-accent"
                      />
                      <div className="flex-1">
                        <div className="font-medium text-claude-text">{mode.label}</div>
                        <div className="text-xs text-claude-textSecondary">{mode.desc}</div>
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
                  {t('agentManager.fields.skills')}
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
                    placeholder={t('agentManager.placeholders.skill')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // TODO: 从预设技能列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.skills.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.skills.map((skill, index) => (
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
                  {t('agentManager.fields.tools')}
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
                    placeholder={t('agentManager.placeholders.tool')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // TODO: 从预设工具列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.tools.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.tools.map((tool, index) => (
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
                  {t('agentManager.fields.mcpServers')}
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
                    placeholder={t('agentManager.placeholders.mcpServer')}
                    className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={() => {
                      // TODO: 从已配置的 MCP 列表选择
                    }}
                    className="px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                  >
                    {t('common.select')}
                  </button>
                </div>
                {formData.mcpServers.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.mcpServers.map((server, index) => (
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
            onClick={() => setShowRoleSettings(true)}
            className="flex items-center gap-2 px-4 py-2 bg-claude-surfaceInset hover:bg-claude-surfaceMuted text-claude-text rounded-lg text-sm transition-colors"
          >
            <Cog6ToothIcon className="w-4 h-4" />
            {t('agentManager.roleSettings')}
          </button>
          <div className="flex items-center gap-2">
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
        
        {/* 角色设置面板 */}
        <RoleSettingsSheet
          isOpen={showRoleSettings}
          onClose={() => setShowRoleSettings(false)}
          initialData={{
            id: formData.name,
            name: formData.name,
            roleTitle: formData.roleTitle,
            roleGoal: formData.roleGoal,
            roleBackstory: formData.roleBackstory,
            identityMode: formData.identityMode as any,
            memoryMode: formData.memoryMode as any,
            skills: formData.skills,
            tools: formData.tools,
            mcpServers: formData.mcpServers,
          }}
          onSave={(config: RoleConfig) => {
            setFormData((prev) => ({
              ...prev,
              name: config.name,
              roleTitle: config.roleTitle ?? prev.roleTitle,
              roleGoal: config.roleGoal ?? prev.roleGoal,
              roleBackstory: config.roleBackstory ?? prev.roleBackstory,
              identityMode: (config.identityMode ?? prev.identityMode) as typeof prev.identityMode,
              memoryMode: (config.memoryMode ?? prev.memoryMode) as typeof prev.memoryMode,
              skills: config.skills,
              tools: config.tools,
              mcpServers: config.mcpServers,
            }));
          }}
        />
      </div>
    </div>
  );
};