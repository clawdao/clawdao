import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import {
  XMarkIcon,
} from '@heroicons/react/24/solid';
import type { AppDispatch } from '../../../store';
import {
  updateAgentPreset,
  deleteAgentPreset,
} from '../../../store/slices/agentPreset.slice';
import type { AgentPreset } from '@clawdao/shared-types';

interface PresetEditorSheetProps {
  preset: AgentPreset;
  onClose: () => void;
  onSave: () => void;
}

const ICON_OPTIONS = ['🤖', '👨‍💻', '🎨', '📊', '📝', '🔧', '📞', '💼', '🎯', '🚀', '💡', '⚡'];
const COLOR_OPTIONS = ['#6366F1', '#8B5CF6', '#EC4899', '#EF4444', '#F59E0B', '#10B981', '#06B6D4', '#3B82F6'];

export const PresetEditorSheet: React.FC<PresetEditorSheetProps> = ({
  preset,
  onClose,
  onSave,
}) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();

  const [name, setName] = useState(preset.name);
  const [description, setDescription] = useState(preset.description ?? '');
  const [icon, setIcon] = useState(preset.icon);
  const [color, setColor] = useState(preset.color);
  const [roleBackstory, setRoleBackstory] = useState(preset.roleBackstory ?? '');

  const handleSave = async () => {
    try {
      await dispatch(updateAgentPreset({
        id: preset.id,
        updates: { name, description, icon, color, roleBackstory },
      })).unwrap();
      onSave();
    } catch (err) {
      console.error('Failed to update preset:', err);
    }
  };

  const handleDelete = async () => {
    if (!confirm(t('presetLibrary.confirmDelete'))) return;
    try {
      await dispatch(deleteAgentPreset(preset.id)).unwrap();
      onSave();
    } catch (err) {
      console.error('Failed to delete preset:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />

      <div className="relative w-full max-w-lg bg-white rounded-xl shadow-2xl flex flex-col max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <h3 className="font-semibold text-claude-text">
            {t('presetLibrary.editor.title')}
          </h3>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4 space-y-4">
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1.5">
              {t('presetLibrary.editor.name')}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text focus:outline-none focus:ring-2 focus:ring-claude-accent/50"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1.5">
              {t('presetLibrary.editor.description')}
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text focus:outline-none focus:ring-2 focus:ring-claude-accent/50 resize-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1.5">
              {t('presetLibrary.editor.icon')}
            </label>
            <div className="flex flex-wrap gap-2">
              {ICON_OPTIONS.map((iconOption) => (
                <button
                  key={iconOption}
                  onClick={() => setIcon(iconOption)}
                  className={`w-10 h-10 rounded-lg flex items-center justify-center text-xl transition-colors ${
                    icon === iconOption
                      ? 'bg-claude-accent/20 ring-2 ring-claude-accent'
                      : 'bg-claude-surfaceInset hover:bg-claude-surfaceMuted'
                  }`}
                >
                  {iconOption}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1.5">
              {t('presetLibrary.editor.color')}
            </label>
            <div className="flex flex-wrap gap-2">
              {COLOR_OPTIONS.map((colorOption) => (
                <button
                  key={colorOption}
                  onClick={() => setColor(colorOption)}
                  className={`w-10 h-10 rounded-lg transition-all ${
                    color === colorOption ? 'ring-2 ring-offset-2 ring-claude-accent' : ''
                  }`}
                  style={{ backgroundColor: colorOption }}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1.5">
              {t('presetLibrary.editor.backstory')}
            </label>
            <textarea
              value={roleBackstory}
              onChange={(e) => setRoleBackstory(e.target.value)}
              rows={4}
              placeholder={t('presetLibrary.editor.backstoryPlaceholder')}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text focus:outline-none focus:ring-2 focus:ring-claude-accent/50 resize-none"
            />
          </div>
        </div>

        <div className="p-4 border-t border-claude-border flex items-center justify-between">
          {!preset.isBuiltIn && (
            <button
              onClick={handleDelete}
              className="px-4 py-2 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
            >
              {t('presetLibrary.actions.delete')}
            </button>
          )}
          <div className="flex items-center gap-2 ml-auto">
            <button
              onClick={onClose}
              className="px-4 py-2 bg-claude-surfaceInset text-claude-text rounded-lg hover:bg-claude-surfaceMuted transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSave}
              className="px-4 py-2 bg-claude-accent text-white rounded-lg hover:bg-claude-accent/90 transition-colors"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
