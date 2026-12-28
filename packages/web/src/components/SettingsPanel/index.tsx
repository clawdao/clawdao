import React, { useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState, AppDispatch } from '../../store';
import {
  fetchSettings,
  setActiveTab,
  clearError,
} from '../../store/settingsSlice';
import { PermissionsTab } from './PermissionsTab';
import { DataTab } from './DataTab';
import { VoiceTab } from './VoiceTab';
import { ModelTab } from './ModelTab';
import { ServiceMonitorTab } from './ServiceMonitorTab';
import { TaskExecutionTab } from './TaskExecutionTab';
import { UpdateTab } from './UpdateTab';
import { AppearanceTab } from './AppearanceTab';
import KeyboardShortcutsTab from './KeyboardShortcutsTab';
import { SecurityTab } from './SecurityTab';
import { FeedbackTab } from './FeedbackTab';
import { RuntimesTab } from './RuntimesTab';
import { SettingsSaveIndicator } from './SettingsSaveIndicator';
import GuideHelpButton from '../onboarding/GuideHelpButton';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../features/contextMenu/editOps';
// v1.0.32 / plan 065 —— 「账号与算力」页已删除。
// 它的两块内容（额度明细 / 用量明细）已搬进用户中心弹窗
// （components/account/MemberBenefitsModal.tsx），点自己头像一步可达。
// 留着这一页会同时有两处「我的账本」，而设置里的那处更深。

const SettingsPanel: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const activeTab = useSelector((state: RootState) => state.settings.activeTab);
  const error = useSelector((state: RootState) => state.settings.error);

  useEffect(() => {
    dispatch(fetchSettings());
  }, [dispatch]);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'settings',
    items: [
      {
        id: 'settings.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  const tabs = [
    { key: 'service_monitor' as const, label: '服务监控' },
    { key: 'model' as const, label: '模型管理' },
    { key: 'task_execution' as const, label: '任务执行' },
    { key: 'voice' as const, label: t('settings.voice.sttTitle') },
    { key: 'permissions' as const, label: t('settingsPermissions.title') },
    { key: 'data' as const, label: t('settingsData.title') },
    { key: 'update' as const, label: t('update.settingsTitle') },
    { key: 'appearance' as const, label: t('settingsAppearance.title', '外观主题') },
    // ⭐ v1.0.37 / plan 157 —— 快捷键设置（改键 / 恢复默认）。
    //   查阅入口在账号菜单的「快捷键」（那才是随手能打开的地方）。
    { key: 'keyboard' as const, label: '快捷键' },
    { key: 'security' as const, label: '安全' },
    // ⭐ v1.0.34 / plan 121 —— 「我的问题 / 我的贡献」搬去了「发现 › 反馈 › 我的」
    //   ⇒ 这一页只剩**隐私与数据**（体验改进计划 + 本机匿名标识），名字跟着内容走。
    { key: 'feedback' as const, label: '隐私与数据' },
    { key: 'runtimes' as const, label: '内置运行时' },
  ];

  return (
    <div ref={rootRef} className="h-full flex">
      {/* Left Sidebar Navigation */}
      <div className="w-56 border-r border-claude-border bg-claude-surface flex flex-col">
        <div className="p-4 border-b border-claude-border">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-lg font-semibold text-claude-text">系统设置</h1>
            {/* v1.0.32 — 页签引导入口。走 window bus → OnboardingGuideHost。 */}
            <GuideHelpButton featureKey="settings" />
          </div>
        </div>
        <nav data-guide-id="settings.nav" className="flex-1 overflow-y-auto py-2">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              data-guide-id={`settings.${tab.key}`}
              onClick={() => dispatch(setActiveTab(tab.key))}
              className={`w-full text-left px-4 py-2.5 text-sm font-medium transition-colors ${
                activeTab === tab.key
                  ? 'bg-claude-accent/10 text-claude-accent border-r-2 border-claude-accent'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Right Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <div className="flex items-center justify-between px-6 py-4 border-b border-claude-border bg-claude-bg">
          <h2 className="text-lg font-medium text-claude-text">
            {tabs.find((t) => t.key === activeTab)?.label}
          </h2>
          {/* ⭐ v1.0.37 / plan 150：自动保存的「已保存」提示（落盘完成闪一下）。 */}
          <SettingsSaveIndicator />
        </div>

        <div className="flex-1 overflow-auto p-6">
          {error && (
            <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
              {error}
              <button onClick={() => dispatch(clearError())} className="ml-2 underline">
                {t('common.close')}
              </button>
            </div>
          )}

          <div className="space-y-4">
            {activeTab === 'service_monitor' && <ServiceMonitorTab />}
            {activeTab === 'task_execution' && <TaskExecutionTab />}
            {activeTab === 'permissions' && <PermissionsTab />}
            {activeTab === 'voice' && <VoiceTab />}
            {activeTab === 'model' && <ModelTab />}
            {activeTab === 'appearance' && <AppearanceTab />}
            {activeTab === 'keyboard' && <KeyboardShortcutsTab />}
            {activeTab === 'security' && <SecurityTab />}
            {activeTab === 'feedback' && <FeedbackTab />}
            {activeTab === 'runtimes' && <RuntimesTab />}
            {activeTab === 'data' && <DataTab />}
            {activeTab === 'update' && <UpdateTab />}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsPanel;
