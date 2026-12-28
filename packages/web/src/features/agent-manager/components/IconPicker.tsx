import React from 'react';
import { useTranslation } from 'react-i18next';
import { XMarkIcon, CheckIcon } from '@heroicons/react/24/solid';
import { DEFAULT_ICONS } from '../constants';

interface IconPickerProps {
  selectedIcon?: string;
  onChange: (icon: string) => void;
  onClose?: () => void;
}

export const IconPicker: React.FC<IconPickerProps> = ({
  selectedIcon,
  onChange,
  onClose,
}) => {
  const { t } = useTranslation();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-claude-text">{t('agentManager.selectIcon')}</h3>
        {onClose && (
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-claude-surfaceMuted text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        )}
      </div>
      
      <div className="grid grid-cols-8 gap-2">
        {DEFAULT_ICONS.map((icon) => (
          <button
            key={icon}
            onClick={() => onChange(icon)}
            className={`w-10 h-10 rounded-lg flex items-center justify-center text-xl transition-all ${
              selectedIcon === icon
                ? 'bg-claude-accent/10 ring-2 ring-claude-accent'
                : 'bg-claude-surfaceInset hover:bg-claude-surfaceMuted'
            }`}
          >
            {icon}
            {selectedIcon === icon && (
              <span className="absolute w-3 h-3 bg-claude-accent rounded-full flex items-center justify-center">
                <CheckIcon className="w-2 h-2 text-white" />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};