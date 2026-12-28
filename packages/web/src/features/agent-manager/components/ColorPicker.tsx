import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { XMarkIcon } from '@heroicons/react/24/solid';
import { DEFAULT_COLORS } from '../constants';

interface ColorPickerProps {
  selectedColor?: string;
  onChange: (color: string) => void;
  onClose?: () => void;
}

export const ColorPicker: React.FC<ColorPickerProps> = ({
  selectedColor,
  onChange,
  onClose,
}) => {
  const { t } = useTranslation();
  const [customColor, setCustomColor] = useState(selectedColor || '');

  const handleCustomColorChange = (color: string) => {
    setCustomColor(color);
    onChange(color);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-claude-text">{t('agentManager.selectColor')}</h3>
        {onClose && (
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-claude-surfaceMuted text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        )}
      </div>
      
      {/* 预设颜色 */}
      <div className="grid grid-cols-8 gap-2">
        {DEFAULT_COLORS.map((color) => (
          <button
            key={color}
            onClick={() => {
              onChange(color);
              setCustomColor(color);
            }}
            className={`w-8 h-8 rounded-full transition-transform ${
              selectedColor === color ? 'ring-2 ring-offset-2 ring-claude-accent scale-110' : 'hover:scale-105'
            }`}
            style={{ backgroundColor: color }}
            title={color}
          />
        ))}
      </div>
      
      {/* 自定义颜色 */}
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={customColor || '#3B82F6'}
          onChange={(e) => handleCustomColorChange(e.target.value)}
          className="w-10 h-10 rounded-lg cursor-pointer border-0"
        />
        <input
          type="text"
          value={customColor}
          onChange={(e) => {
            const value = e.target.value;
            if (/^#[0-9A-Fa-f]{6}$/.test(value) || value === '') {
              handleCustomColorChange(value);
            }
          }}
          placeholder="#3B82F6"
          className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text font-mono focus:outline-none focus:border-claude-accent"
        />
        {selectedColor && (
          <div
            className="w-6 h-6 rounded-full ring-2 ring-claude-accent"
            style={{ backgroundColor: selectedColor }}
          />
        )}
      </div>
    </div>
  );
};