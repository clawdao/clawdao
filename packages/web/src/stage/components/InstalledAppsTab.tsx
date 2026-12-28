/**
 * InstalledAppsTab — 「应用」Tab 的简化版（v1.0.33 / plan 052 D-4）
 *
 * ⚠️ **替换掉原来的 367 行 `ApplicationsTab`**。原版要求用户为每个员工
 * 手填应用类型 / Base URL / API Key / 端口 / 环境变量。
 * 问题不是"复杂"，而是**这份配置本就不该在员工侧存在**：
 * 10 个员工 = 10 份重复的连接配置，改一次应用地址要挨个改。
 *
 * 新版只做一件事：**关联本机已安装的应用**（下拉多选），
 * 只存引用（projectId），连接信息由应用自己管。
 *
 * 老数据里的 `CharacterCard.applications`（LIMS/DDN 那套）
 * **保留不迁、不删**，只是不再展示那套表单 —— 它运行时零消费，
 * 删了反而可能踩到别的读方。
 *
 * @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2（D-4）
 */
import React, { useMemo, useState } from 'react';
import { useAppSelector } from '../../store/hooks';
import { selectActiveProjects } from '../../store/slices/project.slice';
import type { AppLink } from '../../services/character';
import type { Project } from '../../apps/project/types';

export interface InstalledAppsTabProps {
  appLinks: AppLink[];
  onChange: (next: AppLink[]) => void;
}

export const InstalledAppsTab: React.FC<InstalledAppsTabProps> = ({
  appLinks,
  onChange,
}) => {
  const projects = useAppSelector(selectActiveProjects) as Project[];
  const [draft, setDraft] = useState('');

  const linked = useMemo(
    () => new Set(appLinks.map((l) => l.projectId)),
    [appLinks],
  );

  // ⭐ 没有已安装应用时的空态必须**给出路**（去应用页安装），
  //   不能只说「没有」—— 对齐仓库既有诚实性纪律。
  if (projects.length === 0) {
    return (
      <div className="p-8 text-center">
        <div className="text-3xl mb-2">📦</div>
        <div className="text-sm text-claude-text mb-1">还没有已安装的应用</div>
        <div className="text-xs text-claude-textSecondary">
          先到「应用」页添加一个项目，之后就能在这里关联给它。
        </div>
      </div>
    );
  }

  const toggle = (p: Project) => {
    if (linked.has(p.id)) {
      onChange(appLinks.filter((l) => l.projectId !== p.id));
    } else {
      onChange([...appLinks, { projectId: p.id, name: p.name, path: p.path }]);
    }
  };

  return (
    <div className="space-y-4 w-full">
      <div>
        <h4 className="text-base font-medium text-claude-text mb-1">📱 关联已安装的应用</h4>
        <p className="text-xs text-claude-textSecondary">
          选中后，这个员工就可以在对话里调用该应用。
          连接信息由应用自己维护，<b>这里不用重复配置</b>。
        </p>
      </div>

      {/* 下拉多选 */}
      <div className="flex gap-2">
        <select
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text"
        >
          <option value="">选择要关联的已安装应用…</option>
          {projects
            .filter((p) => !linked.has(p.id))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.path}
              </option>
            ))}
        </select>
        <button
          type="button"
          disabled={!draft}
          onClick={() => {
            const p = projects.find((x) => x.id === draft);
            if (p) toggle(p);
            setDraft('');
          }}
          className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed"
        >
          关联
        </button>
      </div>

      {/* 已关联列表 */}
      {appLinks.length === 0 ? (
        <div className="text-xs text-claude-textSecondary py-4 text-center">
          尚未关联任何应用
        </div>
      ) : (
        <div className="space-y-2">
          {appLinks.map((l) => (
            <div
              key={l.projectId}
              className="flex items-center gap-3 p-3 rounded-lg border border-claude-border bg-claude-surface"
            >
              <div className="flex-1 min-w-0">
                <div className="text-sm text-claude-text font-medium">{l.name}</div>
                {l.path && (
                  <div className="text-[11px] text-claude-textSecondary truncate">
                    {l.path}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => onChange(appLinks.filter((x) => x.projectId !== l.projectId))}
                className="text-xs text-claude-textSecondary hover:text-red-500 transition-colors"
              >
                解除关联
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};