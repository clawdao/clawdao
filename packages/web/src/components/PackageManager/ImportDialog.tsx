/**
 * ImportDialog — dialog for importing clawdao-packages from file or URL.
 */

import React, { useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { importPackage, importPackageFromUrl } from '../../services/package/importer';
import type { ImportResult } from '../../services/package/types';

type ImportMode = 'file' | 'url';

interface ImportDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}

export const ImportDialog: React.FC<ImportDialogProps> = ({ open, onClose, onImported }) => {
  const [mode, setMode] = useState<ImportMode>('file');
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const reset = () => {
    setUrl('');
    setResult(null);
    setError(null);
    setImporting(false);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleFileImport = async () => {
    setError(null);
    setResult(null);

    try {
      const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
      const selected = await openDialog({
        multiple: false,
        filters: [
          {
            name: 'Clawdao Package',
            extensions: ['clawdao-package', 'json'],
          },
        ],
      });

      if (!selected) return; // User cancelled

      setImporting(true);
      const res = await importPackage(selected as string);
      setResult(res);
      if (res.success) {
        onImported(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleUrlImport = async () => {
    if (!url.trim()) {
      setError('Please enter a URL');
      return;
    }

    setError(null);
    setResult(null);
    setImporting(true);

    try {
      const res = await importPackageFromUrl(url.trim());
      setResult(res);
      if (res.success) {
        onImported(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50" onClick={handleClose} />

      {/* Dialog */}
      <div className="relative w-full max-w-md bg-claude-surface border border-claude-border rounded-xl shadow-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-claude-border">
          <h3 className="text-base font-medium text-claude-text">Import Package</h3>
          <button
            onClick={handleClose}
            className="p-1 rounded-lg text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Mode tabs */}
          <div className="flex gap-2">
            <button
              onClick={() => { setMode('file'); setError(null); setResult(null); }}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                mode === 'file'
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              From File
            </button>
            <button
              onClick={() => { setMode('url'); setError(null); setResult(null); }}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                mode === 'url'
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              From URL
            </button>
          </div>

          {/* File mode */}
          {mode === 'file' && (
            <div>
              <p className="text-sm text-claude-textSecondary mb-3">
                Select a <code className="text-claude-accent">.clawdao-package</code> or JSON file from your filesystem.
              </p>
              <button
                onClick={handleFileImport}
                disabled={importing}
                className="w-full px-4 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 transition-colors"
              >
                {importing ? 'Importing...' : 'Choose File'}
              </button>
            </div>
          )}

          {/* URL mode */}
          {mode === 'url' && (
            <div className="space-y-3">
              <p className="text-sm text-claude-textSecondary">
                Enter a URL pointing to a <code className="text-claude-accent">.clawdao-package</code> JSON file.
              </p>
              <p className="text-xs text-claude-textSecondary">
                Supported: GitHub raw URLs, CDN links, any HTTPS URL returning valid package JSON.
              </p>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://raw.githubusercontent.com/..."
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder:text-claude-textSecondary focus:outline-none focus:border-claude-accent"
              />
              <button
                onClick={handleUrlImport}
                disabled={importing || !url.trim()}
                className="w-full px-4 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 transition-colors"
              >
                {importing ? 'Importing...' : 'Import from URL'}
              </button>
            </div>
          )}

          {/* Error message */}
          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
              {error}
            </div>
          )}

          {/* Result message */}
          {result && (
            <div
              className={`p-3 rounded-lg border text-sm ${
                result.success
                  ? 'bg-green-500/10 border-green-500/20 text-green-400'
                  : 'bg-red-500/10 border-red-500/20 text-red-400'
              }`}
            >
              {result.success
                ? `Successfully imported "${result.packageName}" (${result.type})`
                : `Import failed: ${result.errors?.join('; ') || 'Unknown error'}`}
              {result.conflict && (
                <span className="block mt-1 text-xs opacity-80">
                  A package with this name already exists.
                </span>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end px-5 py-3 border-t border-claude-border">
          <button
            onClick={handleClose}
            className="px-4 py-1.5 rounded-lg text-sm text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default ImportDialog;
