/**
 * useSettingsForm — shared hook for SettingsPanel tabs (v1.0.4)
 *
 * Consolidates the form state + dirty/saving/validation logic that
 * was previously re-implemented in 20+ SettingsPanel subcomponents.
 *
 * ## Usage
 *
 * ```tsx
 * import { useSettingsForm } from '@clawdao/shared-utils/use-settings-form'
 *
 * const form = useSettingsForm<MyConfig>({
 *   initial: { theme: 'light', lang: 'zh' },
 *   validate: (values) => {
 *     const errors: Record<string, string> = {}
 *     if (!values.theme) errors.theme = 'Required'
 *     return errors
 *   },
 *   save: async (values) => {
 *     await invoke('save_config', { values })
 *   },
 *   load: async () => {
 *     return await invoke<MyConfig>('get_config')
 *   },
 * })
 *
 * return (
 *   <form onSubmit={form.handleSubmit}>
 *     <input {...form.field('theme')} />
 *     {form.errors.theme && <span>{form.errors.theme}</span>}
 *     <button disabled={!form.canSave}>Save</button>
 *   </form>
 * )
 * ```
 *
 * ## API
 *
 * - `values` — current form values
 * - `errors` — field errors from `validate`
 * - `dirty` — whether values differ from initial
 * - `saving` — whether save is in progress
 * - `canSave` — !saving && dirty && Object.keys(errors).length === 0
 * - `setField(name, value)` — set a single field
 * - `setValues(values)` — set multiple fields
 * - `reset()` — revert to initial
 * - `handleSubmit(e)` — form submit handler
 * - `field(name)` — props for an input bound to a field
 * - `loadFromServer()` — re-load initial from `load` callback
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

export interface UseSettingsFormOptions<T> {
  /** Initial values (overridden by `load` if provided). */
  initial: T;
  /** Optional async load function. Called once on mount. */
  load?: () => Promise<T>;
  /** Optional sync or async validator. Returns errors by field name. */
  validate?: (values: T) => Record<string, string> | Promise<Record<string, string>>;
  /** Optional async save function. */
  save?: (values: T) => Promise<void>;
  /** Auto-save on change (debounced). Default: false. */
  autoSave?: boolean;
  /** Auto-save debounce ms. Default: 500. */
  autoSaveDelayMs?: number;
  /** Skip validation before save. Default: false. */
  skipValidationOnSave?: boolean;
}

export interface UseSettingsFormResult<T> {
  values: T;
  errors: Record<string, string>;
  dirty: boolean;
  saving: boolean;
  loading: boolean;
  canSave: boolean;
  canReset: boolean;
  setField: <K extends keyof T>(name: K, value: T[K]) => void;
  setValues: (values: Partial<T>) => void;
  reset: () => void;
  reload: () => Promise<void>;
  handleSubmit: (e?: { preventDefault?: () => void }) => Promise<void>;
  field: <K extends keyof T>(name: K) => {
    name: K;
    value: T[K];
    onChange: (e: { target: { value: T[K] } } | T[K]) => void;
  };
}

/** Deep equality check (JSON-stable for plain objects). */
function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Form state hook with validation + dirty tracking + auto-save.
 */
export function useSettingsForm<T extends Record<string, unknown>>(
  options: UseSettingsFormOptions<T>
): UseSettingsFormResult<T> {
  const { initial, load, validate, save, autoSave, autoSaveDelayMs, skipValidationOnSave } = options;
  const [values, setValuesState] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Run validate on values change
  useEffect(() => {
    if (!validate) {
      setErrors({});
      return;
    }
    let cancelled = false;
    Promise.resolve(validate(values)).then((errs) => {
      if (!cancelled) setErrors(errs ?? {});
    });
    return () => {
      cancelled = true;
    };
  }, [values, validate]);

  // Compute dirty state
  useEffect(() => {
    setDirty(!isEqual(values, initial));
  }, [values, initial]);

  // Auto-save (debounced)
  useEffect(() => {
    if (!autoSave || !save || !dirty || saving) return;
    if (Object.keys(errors).length > 0 && !skipValidationOnSave) return;
    const t = setTimeout(() => {
      void handleSubmit();
    }, autoSaveDelayMs ?? 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, dirty, autoSave]);

  // Load on mount
  useEffect(() => {
    if (!load) return;
    let cancelled = false;
    setLoading(true);
    load().then((loaded) => {
      if (!cancelled) {
        setValuesState(loaded);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setField = useCallback(<K extends keyof T>(name: K, value: T[K]) => {
    setValuesState((prev) => ({ ...prev, [name]: value }));
  }, []);

  const setValues = useCallback((partial: Partial<T>) => {
    setValuesState((prev) => ({ ...prev, ...partial }));
  }, []);

  const reset = useCallback(() => {
    setValuesState(initial);
  }, [initial]);

  const reload = useCallback(async () => {
    if (!load) return;
    setLoading(true);
    try {
      const loaded = await load();
      setValuesState(loaded);
    } finally {
      setLoading(false);
    }
  }, [load]);

  const handleSubmit = useCallback(
    async (e?: { preventDefault?: () => void }) => {
      e?.preventDefault?.();
      if (!save) return;
      if (Object.keys(errors).length > 0 && !skipValidationOnSave) return;
      setSaving(true);
      try {
        await save(values);
        setDirty(false);
      } finally {
        setSaving(false);
      }
    },
    [save, values, errors, skipValidationOnSave]
  );

  const field = useCallback(
    <K extends keyof T>(name: K) => ({
      name,
      value: values[name],
      onChange: (e: { target: { value: T[K] } } | T[K]) => {
        const v = e && typeof e === 'object' && 'target' in e ? e.target.value : (e as T[K]);
        setField(name, v);
      },
    }),
    [values, setField]
  );

  return useMemo(
    () => ({
      values,
      errors,
      dirty,
      saving,
      loading,
      canSave: !saving && dirty && Object.keys(errors).length === 0,
      canReset: dirty,
      setField,
      setValues,
      reset,
      reload,
      handleSubmit,
      field,
    }),
    [values, errors, dirty, saving, loading, setField, setValues, reset, reload, handleSubmit, field]
  );
}
