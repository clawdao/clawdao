/**
 * PackageCard — displays a single installed package in the package manager list.
 */

import React from 'react';
import type { PackageType } from '../../services/package/types';
import { TrashIcon } from '@heroicons/react/24/outline';

export interface InstalledPackageInfo {
  manifest: {
    formatVersion: number;
    type: PackageType;
    id: string;
    name: string;
    description: string;
    version: string;
    author?: string;
  };
  importDate: string;
  source?: string;
}

interface PackageCardProps {
  pkg: InstalledPackageInfo;
  onDelete: (id: string) => void;
}

const typeLabels: Record<PackageType, string> = {
  skill: 'Skill',
  mcp: 'MCP',
  prompt: 'Prompt',
  profile: 'Profile',
};

const typeColors: Record<PackageType, string> = {
  skill: 'bg-blue-500/20 text-blue-400',
  mcp: 'bg-purple-500/20 text-purple-400',
  prompt: 'bg-green-500/20 text-green-400',
  profile: 'bg-amber-500/20 text-amber-400',
};

export const PackageCard: React.FC<PackageCardProps> = ({ pkg, onDelete }) => {
  const { manifest } = pkg;
  const importDate = new Date(pkg.importDate).toLocaleDateString();

  return (
    <div className="p-4 rounded-lg bg-claude-surface border border-claude-border flex items-start justify-between gap-3 transition-colors hover:border-claude-border/80">
      <div className="flex-1 min-w-0">
        {/* Top row: type badge + name + version */}
        <div className="flex items-center gap-2 mb-1">
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${typeColors[manifest.type] || 'bg-claude-surfaceInset text-claude-textSecondary'}`}
          >
            {typeLabels[manifest.type] || manifest.type}
          </span>
          <span className="text-sm font-medium text-claude-text truncate">
            {manifest.name}
          </span>
          <span className="text-xs text-claude-textSecondary shrink-0">
            v{manifest.version}
          </span>
        </div>

        {/* Description */}
        {manifest.description && (
          <p className="text-xs text-claude-textSecondary line-clamp-2 mb-1">
            {manifest.description}
          </p>
        )}

        {/* Bottom row: author + import date */}
        <div className="flex items-center gap-3 text-[10px] text-claude-textSecondary">
          {manifest.author && <span>{manifest.author}</span>}
          <span>Imported: {importDate}</span>
        </div>
      </div>

      {/* Delete button */}
      <button
        onClick={() => onDelete(manifest.id)}
        className="shrink-0 p-1.5 rounded-lg text-claude-textSecondary hover:text-red-400 hover:bg-red-500/10 transition-colors"
        title="Remove package"
      >
        <TrashIcon className="w-4 h-4" />
      </button>
    </div>
  );
};

export default PackageCard;
