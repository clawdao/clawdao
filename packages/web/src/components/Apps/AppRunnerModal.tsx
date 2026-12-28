/**
 * AppRunnerModal — 项目详情弹窗（纯信息展示）
 *
 * 运行/停止/主页/终端 等操作已移至 ProjectCard。
 * 数据来源：`.clawdao/project.json`（readProjectMeta）+ 项目目录 README.md。
 * （旧实现调 agent-server `/api/projects/*`，该端点不存在，始终 404。）
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  XMarkIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/solid';
import { readProjectMeta } from '../../apps/project/services/projectMeta';
import { allowFsScope } from '../../services/fsScope';
import { pathBasename } from '../../utils/pathBasename';
import { joinDirectoryPath } from '../../services/fs/pathUtils';
import { KIND_LABEL, type ProjectMeta } from '../../apps/project/types';

async function readReadme(projectPath: string): Promise<string | null> {
  const candidates = ['README.md', 'readme.md', 'README.zh-CN.md', 'README'];
  // v1.0.30 收尾 — 项目目录多半不在静态 `fs:scope` 白名单里，先补 scope
  // 否则 `exists` 恒 false，README 永远读不出来。见 services/fsScope.ts。
  await allowFsScope(projectPath);
  try {
    const { readTextFile, exists } = await import('@tauri-apps/plugin-fs');
    for (const name of candidates) {
      const p = joinDirectoryPath(projectPath, name);
      if (await exists(p)) {
        const content = await readTextFile(p);
        return content.slice(0, 8000);
      }
    }
  } catch (err) {
    console.warn('[AppRunnerModal] read README failed:', err);
  }
  return null;
}

export const AppRunnerModal: React.FC<{
  projectPath: string;
  fallbackName?: string;
  onClose: () => void;
}> = ({ projectPath, fallbackName, onClose }) => {
  const [meta, setMeta] = useState<ProjectMeta | null>(null);
  const [readme, setReadme] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readmeOpen, setReadmeOpen] = useState(true);

  const refresh = useCallback(async () => {
    const result = await readProjectMeta(projectPath);
    if (result.status === 'ok') {
      setMeta(result.meta);
      setLoadError(null);
    } else {
      setMeta(null);
      setLoadError('未找到 .clawdao/project.json 元数据（可在卡片上触发元数据补全）');
    }
    setReadme(await readReadme(projectPath));
  }, [projectPath]);

  useEffect(() => { refresh(); }, [refresh]);

  // v1.0.30 — was `projectPath.split('/').pop()`, which returned
  // the full path on Windows. Use the cross-platform helper.
  const displayName = meta?.name ?? fallbackName ?? pathBasename(projectPath) ?? '未知项目';
  const displayKind = meta?.kind ? KIND_LABEL[meta.kind] : null;
  const displayDescription = meta?.description ?? null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-2xl max-h-[80vh] overflow-y-auto bg-claude-surface rounded-xl border border-claude-border shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between p-5 border-b border-claude-border">
          <div className="flex items-center gap-3">
            <div className="w-16 h-16 rounded-lg bg-claude-surfaceInset flex items-center justify-center text-3xl">
              {displayName.charAt(0).toUpperCase()}
            </div>
            <div>
              <h2 className="text-lg font-semibold text-claude-text">{displayName}</h2>
              <div className="flex items-center gap-2 mt-1 text-xs text-claude-textSecondary">
                {displayKind && (
                  <span className="font-medium px-1.5 py-0.5 rounded bg-claude-surfaceInset">
                    {displayKind}
                  </span>
                )}
                {meta?.ports?.web && (
                  <span className="font-medium px-1.5 py-0.5 rounded bg-claude-surfaceInset">
                    🌐 :{meta.ports.web}
                  </span>
                )}
                <code className="font-mono text-[11px]">{projectPath}</code>
              </div>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors" title="关闭">
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
        {/* Body */}
        <div className="p-5 space-y-4">
          {loadError && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs">{loadError}</div>
          )}
          {/* 描述 */}
          <div>
            <h3 className="text-sm font-medium text-claude-text mb-1">项目介绍</h3>
            <p className="text-sm text-claude-textSecondary">
              {displayDescription ?? <span className="text-claude-textTertiary">—（未填写 description）</span>}
            </p>
          </div>
          {/* README */}
          <div>
            <button onClick={() => setReadmeOpen(!readmeOpen)} className="flex items-center gap-2 text-sm font-medium text-claude-text hover:text-claude-accent transition-colors">
              <DocumentTextIcon className="w-4 h-4" />
              README
              {readmeOpen ? <ChevronUpIcon className="w-3.5 h-3.5" /> : <ChevronDownIcon className="w-3.5 h-3.5" />}
            </button>
            {readmeOpen && (
              <pre className="mt-2 p-3 rounded-lg bg-claude-surfaceInset text-xs font-mono whitespace-pre-wrap text-claude-textSecondary max-h-60 overflow-y-auto">
                {readme ?? '（没有 README 文件内容）'}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AppRunnerModal;
