/**
 * ExportDialog — dialog for exporting app data as a clawdao-package.
 */

import React, { useState, useEffect } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import type { PackageType, ClawdaoPackage } from '../../services/package/types';
import { exportSkillPackage, exportMcpPackage, exportProfilePackage, savePackage } from '../../services/package/exporter';
import { mcpRegistry } from '../../services/mcp/registry';
import { skillService } from '../../services/skills/skills';

type ExportType = Extract<PackageType, 'skill' | 'mcp' | 'profile'>;

interface ExportItem {
  id: string;
  name: string;
}

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({ open, onClose }) => {
  const [exportType, setExportType] = useState<ExportType>('skill');
  const [selectedId, setSelectedId] = useState<string>('');
  const [author, setAuthor] = useState('');
  const [items, setItems] = useState<ExportItem[]>([]);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    const loadItems = async () => {
      let list: ExportItem[] = [];

      switch (exportType) {
        case 'skill': {
          // Gather user-installed/imported skills from the skill service
          await skillService.init();
          const skills = skillService.getSkills();
          // Filter to non-built-in or all — show all skills for now
          list = skills
            .filter((s) => !s.isBuiltIn || s.isOfficial === false)
            .map((s) => ({ id: s.name, name: s.name }));
          // If none found, fall back to all skills
          if (list.length === 0) {
            list = skills.map((s) => ({ id: s.name, name: s.name }));
          }
          break;
        }
        case 'mcp': {
          await mcpRegistry.init();
          const servers = mcpRegistry.getAllServers();
          list = servers.map((s) => ({ id: s.id, name: s.name }));
          break;
        }
        case 'profile': {
          // Try to load employees via EmployeeManager
          try {
            const { EmployeeManager } = await import('../../employees/employee-manager');
            const employees = await EmployeeManager.list('');
            list = employees.map((e: { id: string; name: string }) => ({ id: e.id, name: e.name }));
          } catch {
            // EmployeeManager may not have a `list` method; use empty list
            list = [];
          }
          break;
        }
      }

      setItems(list);
      if (list.length > 0) {
        setSelectedId(list[0].id);
      } else {
        setSelectedId('');
      }
    };

    loadItems();
  }, [open, exportType]);

  if (!open) return null;

  const handleExport = async () => {
    if (!selectedId) {
      setError('Please select an item to export');
      return;
    }

    setError(null);
    setExporting(true);

    try {
      let pkg: ClawdaoPackage;

      switch (exportType) {
        case 'skill': {
          // Find the full SKILL.md content for the selected skill
          const skill = skillService.getSkillById(selectedId) || skillService.getSkills().find((s) => s.name === selectedId);
          if (!skill) {
            throw new Error(`Skill "${selectedId}" not found`);
          }
          const content = [
            '---',
            `name: ${skill.name}`,
            `description: ${skill.description}`,
            '---',
            '',
            skill.prompt || '',
          ].join('\n');
          pkg = exportSkillPackage(skill.name, content, author || undefined);
          break;
        }
        case 'mcp':
          pkg = await exportMcpPackage(selectedId, author || undefined);
          break;
        case 'profile':
          pkg = await exportProfilePackage(selectedId, author || undefined);
          break;
      }

      // Show save dialog
      const { save } = await import('@tauri-apps/plugin-dialog');
      const dest = await save({
        defaultPath: `${pkg.manifest.name}.clawdao-package`,
        filters: [
          {
            name: 'Clawdao Package',
            extensions: ['clawdao-package', 'json'],
          },
        ],
      });

      if (dest) {
        await savePackage(pkg, dest);
      }

      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />

      {/* Dialog */}
      <div className="relative w-full max-w-md bg-claude-surface border border-claude-border rounded-xl shadow-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-claude-border">
          <h3 className="text-base font-medium text-claude-text">Export Package</h3>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Type selector */}
          <div>
            <label className="block text-sm text-claude-textSecondary mb-1.5">Type</label>
            <div className="flex gap-2">
              {(['skill', 'mcp', 'profile'] as ExportType[]).map((type) => (
                <button
                  key={type}
                  onClick={() => setExportType(type)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium capitalize transition-colors ${
                    exportType === type
                      ? 'bg-claude-accent text-white'
                      : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
                  }`}
                >
                  {type}
                </button>
              ))}
            </div>
          </div>

          {/* Item selector */}
          <div>
            <label className="block text-sm text-claude-textSecondary mb-1.5">
              {exportType === 'skill' ? 'Skill' : exportType === 'mcp' ? 'MCP Server' : 'Employee Profile'}
            </label>
            {items.length > 0 ? (
              <div className="max-h-40 overflow-y-auto space-y-1">
                {items.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                      selectedId === item.id
                        ? 'bg-claude-accent/10 text-claude-accent border border-claude-accent/30'
                        : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text border border-transparent'
                    }`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-sm text-claude-textSecondary italic">No items available for export.</p>
            )}
          </div>

          {/* Author input */}
          <div>
            <label className="block text-sm text-claude-textSecondary mb-1.5">Author (optional)</label>
            <input
              type="text"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="Your name or handle"
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder:text-claude-textSecondary focus:outline-none focus:border-claude-accent"
            />
          </div>

          {/* Error */}
          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-claude-border">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-sm text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleExport}
            disabled={exporting || !selectedId}
            className="px-4 py-1.5 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 transition-colors"
          >
            {exporting ? 'Exporting...' : 'Export'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ExportDialog;
