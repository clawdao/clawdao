import React from 'react';

/** A single parameter definition from a model's settings array. */
export interface SettingsParamDef {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  title: string;
  default?: any;
  options?: { label: string; value: string }[];
}

/** Props for the SchemaForm component. */
export interface SchemaFormProps {
  settings: SettingsParamDef[];
  values: Record<string, any>;
  onChange: (name: string, value: any) => void;
}

/** A generic schema-driven form that renders controls from a `settings` array. */
export function SchemaForm({ settings, values, onChange }: SchemaFormProps) {
  if (!settings || settings.length === 0) return null;

  return (
    <div className="space-y-3">
      {settings.map((param) => (
        <div key={param.name} className="flex flex-col gap-1">
          {param.type === 'boolean' ? (
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={values[param.name] ?? param.default ?? false}
                onChange={(e) => onChange(param.name, e.target.checked)}
                className="rounded"
              />
              {param.title || param.name}
            </label>
          ) : (
            <>
              <label className="text-xs text-gray-400">{param.title || param.name}</label>
              {param.type === 'string' && (
                <input
                  type="text"
                  value={values[param.name] ?? param.default ?? ''}
                  onChange={(e) => onChange(param.name, e.target.value)}
                  className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm"
                />
              )}
              {param.type === 'number' && (
                <input
                  type="number"
                  value={values[param.name] ?? param.default ?? ''}
                  onChange={(e) => onChange(param.name, Number(e.target.value))}
                  className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm"
                />
              )}
              {param.type === 'select' && param.options && (
                <select
                  value={values[param.name] ?? param.default ?? ''}
                  onChange={(e) => onChange(param.name, e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm"
                >
                  {param.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
