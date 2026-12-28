import React from 'react';
import { XMarkIcon, QuestionMarkCircleIcon } from '@heroicons/react/24/solid';

interface HelpSection {
  title: string;
  icon: string;
  content: string;
}

const SECTIONS: Record<string, HelpSection[]> = {
  employees: [
    {
      title: '员工列表',
      icon: '👤',
      content:
        '已创建的具体 Agent 实例。每个员工有独立的配置、运行状态和技能，可直接参与任务执行与会话对话。相当于团队中的"具体人员"。',
    },
    {
      title: '员工与角色的关系',
      icon: '🔄',
      content:
        '员工基于"员工模板"创建。模板是角色蓝图（岗位 JD），员工是实际入职的"人"。一个模板可创建多个员工。',
    },
    {
      title: '编辑与删除',
      icon: '✏️',
      content:
        '悬停卡片可显示编辑/删除按钮。编辑会打开员工配置面板，删除将永久移除该员工及其数据。',
    },
  ],
  templates: [
    {
      title: '员工模板',
      icon: '📋',
      content:
        '预设的角色配置蓝图，包含默认技能、能力、背景故事等。用于快速创建同类员工，避免重复配置。',
    },
    {
      title: '导入/导出',
      icon: '📤',
      content:
        '可将常用角色导出为 JSON 文件备份，或在其他工作区导入复用。支持跨团队共享角色配置。',
    },
    {
      title: '使用模板',
      icon: '➕',
      content:
        '点击"使用模板"即可基于该角色快速创建一名新员工。创建后可进一步个性化调整。',
    },
  ],
  'org-chart': [
    {
      title: '组织画布',
      icon: '📊',
      content:
        '可视化的组织流程图。定义员工之间的协作关系：层级上报、平行协作、任务升级、咨询求助等。',
    },
    {
      title: '员工与组织的关系',
      icon: '🔗',
      content:
        '组织画布中的节点可关联具体员工（通过节点详情面板绑定），也可仅作为占位角色。未绑定时使用默认演示数据。',
    },
    {
      title: '连线类型',
      icon: '➡️',
      content:
        '层级（上下级汇报）、协作（平级合作）、升级（问题上报）、咨询（寻求建议）。不同连线决定任务流转路径。',
    },
    {
      title: '如何使用',
      icon: '🚀',
      content:
        '在 CEO Chat 或任务中心触发委派时，系统会按照组织画布中的连线关系自动路由任务给相关员工。',
    },
  ],
  monitor: [
    {
      title: '运行监控',
      icon: '📈',
      content:
        '实时查看所有员工的运行状态、活跃任务队列和委派链执行情况。可快速发现异常和瓶颈。',
    },
    {
      title: '状态说明',
      icon: '🟢',
      content:
        '在线（可接收任务）、忙碌（正在处理）、离线（未启动）。组织状态反映整体运转情况。',
    },
  ],
};

interface HelpDrawerProps {
  page: 'employees' | 'templates' | 'org-chart' | 'monitor';
  isOpen: boolean;
  onClose: () => void;
}

export const HelpDrawer: React.FC<HelpDrawerProps> = ({ page, isOpen, onClose }) => {
  const sections = SECTIONS[page] ?? [];

  if (!isOpen) return null;

  return (
    <>
      {/* 遮罩 */}
      <div
        className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm"
        onClick={onClose}
      />
      {/* 抽屉 */}
      <div className="fixed right-0 top-0 bottom-0 w-96 bg-claude-surface border-l border-claude-border z-50 flex flex-col shadow-2xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border"
        >
          <div className="flex items-center gap-2"
          >
            <QuestionMarkCircleIcon className="w-5 h-5 text-claude-accent" />
            <h3 className="text-sm font-semibold text-claude-text"
            >使用帮助</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4"
        >
          {sections.map((section) => (
            <div
              key={section.title}
              className="bg-claude-bg rounded-lg border border-claude-border p-3"
            >
              <div className="flex items-center gap-2 mb-2"
              >
                <span className="text-lg">{section.icon}</span>
                <h4 className="text-sm font-medium text-claude-text"
                >{section.title}</h4>
              </div>
              <p className="text-xs text-claude-textSecondary leading-relaxed"
              >{section.content}</p>
            </div>
          ))}
        </div>
      </div>
    </>
  );
};

export default HelpDrawer;
