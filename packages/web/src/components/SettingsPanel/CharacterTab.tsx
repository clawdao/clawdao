// @ts-nocheck
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';
import { createCharacterCard, exportCharacterCard, importCharacterCard, type CharacterCard } from '../../services/character';

export const CharacterTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);
  const [characters, setCharacters] = useState<CharacterCard[]>(settings?.characters || []);
  const [activeCharacterId, setActiveCharacterId] = useState<string | undefined>(settings?.activeCharacterId || undefined);
  const [editing, setEditing] = useState<CharacterCard | null>(null);
  const [importText, setImportText] = useState('');
  const [showImport, setShowImport] = useState(false);

  const saveCharacters = (updated: CharacterCard[]) => {
    setCharacters(updated);
    dispatch(updateSettings({ characters: updated, activeCharacterId }));
  };

  const handleAdd = () => {
    const card = createCharacterCard();
    saveCharacters([...characters, card]);
    setEditing(card);
  };

  const handleUpdate = (card: CharacterCard) => {
    const updated = characters.map((c) => (c.id === card.id ? { ...card, updatedAt: new Date().toISOString() } : c));
    saveCharacters(updated);
    setEditing(null);
  };

  const handleDelete = (id: string) => {
    saveCharacters(characters.filter((c) => c.id !== id));
    if (activeCharacterId === id) setActiveCharacterId(undefined);
  };

  const handleExport = (card: CharacterCard) => {
    const blob = new Blob([exportCharacterCard(card)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${card.name.replace(/\s+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    const card = importCharacterCard(importText);
    if (card) {
      saveCharacters([...characters, card]);
      setImportText('');
      setShowImport(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium text-claude-text">{t('settings.character.title')}</h3>
        <div className="flex gap-2">
          <button
            onClick={() => setShowImport(true)}
            className="px-3 py-1.5 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors"
          >
            {t('settings.character.import')}
          </button>
          <button
            onClick={handleAdd}
            className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
          >
            {t('settings.character.new')}
          </button>
        </div>
      </div>

      {/* Character List */}
      <div className="space-y-3">
        {characters.map((card) => (
          <div
            key={card.id}
            className={`bg-claude-surface rounded-lg border p-4 ${
              activeCharacterId === card.id ? 'border-claude-accent' : 'border-claude-border'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <h4 className="font-medium text-claude-text">{card.name}</h4>
                {activeCharacterId === card.id && (
                  <span className="text-xs px-2 py-0.5 bg-claude-accent/10 text-claude-accent rounded-full">
                    {t('settings.character.active')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setActiveCharacterId(card.id);
                    dispatch(updateSettings({ activeCharacterId: card.id }));
                  }}
                  className="text-xs text-claude-accent hover:underline"
                >
                  {t('settings.character.use')}
                </button>
                <button
                  onClick={() => setEditing(card)}
                  className="text-xs text-claude-textSecondary hover:text-claude-accent"
                >
                  {t('settings.character.edit')}
                </button>
                <button
                  onClick={() => handleExport(card)}
                  className="text-xs text-claude-textSecondary hover:text-claude-accent"
                >
                  {t('settings.character.export')}
                </button>
                <button
                  onClick={() => handleDelete(card.id)}
                  className="text-xs text-red-400 hover:text-red-300"
                >
                  {t('settings.character.delete')}
                </button>
              </div>
            </div>

            {editing?.id === card.id ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.character.name')}</label>
                  <input
                    type="text"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.character.description')}</label>
                  <input
                    type="text"
                    value={editing.description || ''}
                    onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.character.systemPrompt')}</label>
                  <textarea
                    value={editing.systemPrompt}
                    onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })}
                    rows={4}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.character.personality')}</label>
                  <input
                    type="text"
                    value={editing.personality || ''}
                    onChange={(e) => setEditing({ ...editing, personality: e.target.value })}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleUpdate(editing)}
                    className="px-3 py-1.5 bg-claude-accent text-white rounded text-sm"
                  >
                    {t('settings.character.save')}
                  </button>
                  <button
                    onClick={() => setEditing(null)}
                    className="px-3 py-1.5 bg-claude-surfaceInset text-claude-text rounded text-sm"
                  >
                    {t('settings.character.cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-sm text-claude-textSecondary">
                <p className="truncate">{card.systemPrompt}</p>
                {card.personality && <p className="mt-1">{t('settings.character.personality')}: {card.personality}</p>}
              </div>
            )}
          </div>
        ))}

        {characters.length === 0 && (
          <div className="text-center text-claude-textSecondary py-8">
            {t('settings.character.empty')}
          </div>
        )}
      </div>

      {/* Import Modal */}
      {showImport && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-claude-surface rounded-xl shadow-modal p-6 w-96">
            <h3 className="text-lg font-semibold text-claude-text mb-4">{t('settings.character.importTitle')}</h3>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={t('settings.character.importPlaceholder')}
              rows={6}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm mb-4"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setShowImport(false)}
                className="flex-1 px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm"
              >
                {t('settings.character.importCancel')}
              </button>
              <button
                onClick={handleImport}
                disabled={!importText.trim()}
                className="flex-1 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm disabled:opacity-50"
              >
                {t('settings.character.importConfirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
