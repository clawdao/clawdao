/**
 * PackageManager — main panel for managing installed clawdao-packages.
 *
 * Lists installed packages, provides Import and Export buttons,
 * and allows deleting/removing packages.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { ArrowUpTrayIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import { localStore } from '../../services/store';
import { PackageCard, type InstalledPackageInfo } from './PackageCard';
import { ImportDialog } from './ImportDialog';
import { ExportDialog } from './ExportDialog';
import type { ImportResult } from '../../services/package/types';

const INSTALLED_PACKAGES_KEY = 'installed_packages';

export const PackageManager: React.FC = () => {
  const [packages, setPackages] = useState<InstalledPackageInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const [showExport, setShowExport] = useState(false);

  const loadPackages = useCallback(async () => {
    setLoading(true);
    try {
      const stored = await localStore.getItem<InstalledPackageInfo[]>(INSTALLED_PACKAGES_KEY);
      setPackages(stored ?? []);
    } catch (err) {
      console.error('[PackageManager] Failed to load packages:', err);
      setPackages([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPackages();
  }, [loadPackages]);

  const handleImported = async (result: ImportResult) => {
    if (!result.success || !result.manifest) return;

    // Record the installed package in the local store so we can list it.
    const newEntry: InstalledPackageInfo = {
      manifest: result.manifest,
      importDate: new Date().toISOString(),
    };

    try {
      const stored = await localStore.getItem<InstalledPackageInfo[]>(INSTALLED_PACKAGES_KEY);
      const updated = [...(stored ?? []), newEntry];
      await localStore.setItem(INSTALLED_PACKAGES_KEY, updated);
      setPackages(updated);
    } catch (err) {
      console.error('[PackageManager] Failed to persist imported package:', err);
      await loadPackages();
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const updated = packages.filter((p) => p.manifest.id !== id);
      await localStore.setItem(INSTALLED_PACKAGES_KEY, updated);
      setPackages(updated);
    } catch (err) {
      console.error('[PackageManager] Failed to delete package:', err);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header with action buttons */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium text-claude-text">Package Manager</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowImport(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 transition-colors"
          >
            <ArrowUpTrayIcon className="w-4 h-4" />
            Import
          </button>
          <button
            onClick={() => setShowExport(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-claude-surface border border-claude-border text-claude-text text-sm font-medium hover:bg-claude-surfaceInset transition-colors"
          >
            <ArrowDownTrayIcon className="w-4 h-4" />
            Export
          </button>
        </div>
      </div>

      {/* Description */}
      <p className="text-sm text-claude-textSecondary">
        Import and export skills, MCP server configurations, prompts, and employee profiles
        using the standard <code className="text-claude-accent">.clawdao-package</code> format.
      </p>

      {/* Package list */}
      <div className="space-y-2">
        {loading ? (
          <div className="text-center py-8 text-claude-textSecondary text-sm">Loading...</div>
        ) : packages.length === 0 ? (
          <div className="text-center py-12 bg-claude-surface rounded-lg border border-dashed border-claude-border">
            <p className="text-claude-textSecondary text-sm mb-2">No packages installed yet</p>
            <p className="text-claude-textSecondary text-xs">
              Click <strong>Import</strong> to install a package from a file or URL.
            </p>
          </div>
        ) : (
          packages.map((pkg) => (
            <PackageCard key={pkg.manifest.id} pkg={pkg} onDelete={handleDelete} />
          ))
        )}
      </div>

      {/* Dialogs */}
      <ImportDialog
        open={showImport}
        onClose={() => setShowImport(false)}
        onImported={handleImported}
      />
      <ExportDialog
        open={showExport}
        onClose={() => setShowExport(false)}
      />
    </div>
  );
};

export default PackageManager;
