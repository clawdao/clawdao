/**
 * Redux CRUD thunk factory (v1.0.4 shared-utils)
 *
 * Provides a generic `createCrudThunk` factory that consolidates the
 * 16+ ad-hoc CRUD thunks scattered across slices. Each slice previously
 * wrote its own fetch/create/update/delete thunks; this factory replaces
 * them with a single config object.
 *
 * ## Usage
 *
 * ```ts
 * import { createCrudThunks } from '@clawdao/shared-utils/redux-thunks'
 * import { invoke } from '@tauri-apps/api/core'
 *
 * interface Employee { id: string; name: string; ... }
 *
 * const employeesThunks = createCrudThunks<Employee, 'employee'>('employee', {
 *   list:   { invoke: 'employee_list',   resultKey: 'employees' },
 *   create: { invoke: 'employee_create', args: (e) => e },
 *   update: { invoke: 'employee_update', args: (e) => e },
 *   remove: { invoke: 'employee_delete', args: (id) => ({ id }) },
 * })
 *
 * // Then in slice:
 * extraReducers: (builder) => {
 *   builder.addCase(employeesThunks.list.fulfilled, (s, a) => {
 *     s.items = a.payload
 *   })
 * }
 * ```
 *
 * ## Why a factory?
 *
 * 1. **DRY** — 16+ slices had near-identical thunks
 * 2. **Type safety** — `args` and `resultKey` give compile-time guarantees
 * 3. **Consistent error handling** — single source of truth for `rejected` payload shape
 * 4. **Easier testing** — mock one factory, all slices covered
 *
 * ## Why NOT migrate all slices now?
 *
 * v1.0.4 strategy (per docs/plans/v1/01-core-convergence.md §4.2):
 * 1. Create the factory API + types
 * 2. Migrate 1-2 slices as proof
 * 3. Leave the rest for v1.0.4 followup (or v1.2)
 *
 * This is the "API first, migration second" pattern. Forced migration
 * of all 16+ slices in a single PR is high-risk (each slice has subtle
 * differences in arg shape, error handling, and side effects).
 */

import { createAsyncThunk, type AsyncThunk } from '@reduxjs/toolkit';
import { invoke } from '@tauri-apps/api/core';

/** Tauri command invocation result wrapper. */
export interface CrudThunkResult<T> {
  /** Whether the operation succeeded. */
  ok: boolean;
  /** Result payload (on success). */
  data?: T;
  /** Error message (on failure). */
  error?: string;
}

/** Single CRUD operation config. */
export interface CrudOpConfig<In, Out> {
  /** Tauri command name to invoke. */
  invoke: string;
  /** Optional arg transformer. Default: identity. */
  args?: (input: In) => Record<string, unknown> | In;
  /** Optional result key extractor. Default: identity. */
  resultKey?: keyof Out & string;
  /** Optional error message extractor. Default: 'error' field or String(e). */
  errorKey?: string;
}

/** Full CRUD config for an entity. */
export interface CrudConfig<Entity, ListResult = Entity[]> {
  list?: CrudOpConfig<void, { items?: ListResult } & Record<string, unknown>>;
  create?: CrudOpConfig<Entity, Entity>;
  update?: CrudOpConfig<Entity, Entity>;
  remove?: CrudOpConfig<string | { id: string }, { id: string }>;
  get?: CrudOpConfig<string | { id: string }, Entity>;
}

/** Bundle of CRUD thunks returned by `createCrudThunks`. */
export interface CrudThunks<Entity, ListResult = Entity[]> {
  list?: AsyncThunk<ListResult, void, { rejectValue: string }>;
  create?: AsyncThunk<Entity, Entity, { rejectValue: string }>;
  update?: AsyncThunk<Entity, Entity, { rejectValue: string }>;
  remove?: AsyncThunk<string, string | { id: string }, { rejectValue: string }>;
  get?: AsyncThunk<Entity, string | { id: string }, { rejectValue: string }>;
}

/** Default error extractor. */
function extractError(e: unknown, errorKey?: string): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    if (errorKey && errorKey in e) {
      const msg = (e as Record<string, unknown>)[errorKey];
      if (typeof msg === 'string') return msg;
    }
    if ('error' in e) {
      const msg = (e as Record<string, unknown>).error;
      if (typeof msg === 'string') return msg;
    }
  }
  return String(e);
}

/**
 * Create a bundle of CRUD thunks for an entity.
 *
 * @param name Thunk action prefix (e.g. 'employee')
 * @param config Per-operation config
 */
export function createCrudThunks<Entity extends { id: string }, ListResult = Entity[]>(
  name: string,
  config: CrudConfig<Entity, ListResult>
): CrudThunks<Entity, ListResult> {
  const result: CrudThunks<Entity, ListResult> = {};

  if (config.list) {
    const { invoke: cmd, resultKey, errorKey } = config.list;
    result.list = createAsyncThunk<ListResult, void, { rejectValue: string }>(
      `${name}/list`,
      async (_, { rejectWithValue }) => {
        try {
          const res = await invoke<unknown>(cmd);
          if (resultKey && res && typeof res === 'object') {
            const arr = (res as Record<string, unknown>)[resultKey];
            return (arr ?? []) as ListResult;
          }
          return (res ?? []) as ListResult;
        } catch (e) {
          return rejectWithValue(extractError(e, errorKey));
        }
      }
    );
  }

  if (config.create) {
    const { invoke: cmd, args, errorKey } = config.create;
    result.create = createAsyncThunk<Entity, Entity, { rejectValue: string }>(
      `${name}/create`,
      async (input, { rejectWithValue }) => {
        try {
          const finalArgs = args ? args(input) : input;
          return (await invoke<Entity>(cmd, finalArgs as Record<string, unknown>));
        } catch (e) {
          return rejectWithValue(extractError(e, errorKey));
        }
      }
    );
  }

  if (config.update) {
    const { invoke: cmd, args, errorKey } = config.update;
    result.update = createAsyncThunk<Entity, Entity, { rejectValue: string }>(
      `${name}/update`,
      async (input, { rejectWithValue }) => {
        try {
          const finalArgs = args ? args(input) : input;
          return (await invoke<Entity>(cmd, finalArgs as Record<string, unknown>));
        } catch (e) {
          return rejectWithValue(extractError(e, errorKey));
        }
      }
    );
  }

  if (config.remove) {
    const { invoke: cmd, args, errorKey } = config.remove;
    result.remove = createAsyncThunk<string, string | { id: string }, { rejectValue: string }>(
      `${name}/remove`,
      async (input, { rejectWithValue }) => {
        try {
          const finalArgs = args ? args(input) : { id: input };
          await invoke(cmd, finalArgs as Record<string, unknown>);
          return typeof input === 'string' ? input : input.id;
        } catch (e) {
          return rejectWithValue(extractError(e, errorKey));
        }
      }
    );
  }

  if (config.get) {
    const { invoke: cmd, args, errorKey } = config.get;
    result.get = createAsyncThunk<Entity, string | { id: string }, { rejectValue: string }>(
      `${name}/get`,
      async (input, { rejectWithValue }) => {
        try {
          const finalArgs = args ? args(input) : { id: input };
          return (await invoke<Entity>(cmd, finalArgs as Record<string, unknown>));
        } catch (e) {
          return rejectWithValue(extractError(e, errorKey));
        }
      }
    );
  }

  return result;
}

/**
 * Test helper: convert a CrudThunks bundle into mock thunks for unit tests.
 *
 * ```ts
 * const mockThunks = mockCrudThunks<MyEntity>()
 * // in test: mockThunks.list.fulfilled.mockResolvedValue([...])
 * ```
 */
export function mockCrudThunks<Entity extends { id: string }, ListResult = Entity[]>(
  name: string
): CrudThunks<Entity, ListResult> {
  const stub = (action: string) =>
    createAsyncThunk(`${name}/mock-${action}`, async () => undefined) as never;
  return {
    list: stub('list'),
    create: stub('create'),
    update: stub('update'),
    remove: stub('remove'),
    get: stub('get'),
  };
}
