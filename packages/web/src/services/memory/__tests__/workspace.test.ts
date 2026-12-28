/**
 * services/memory/__tests__/workspace.test.ts — U8
 *
 * Tests for employee workspace file management.
 *
 * v1.0.31-pi Plan 28 post-rename: `~/.clawdao/` resolution now routes
 * through `services/storage.ts#getConfigRoot()` (Tauri command
 * `get_clawdao_config_home`) instead of the legacy direct
 * `ensure_user_skills_dir` call with `'~/.clawdao'` literal. Test
 * fixtures updated to match the new contract.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getWorkspaceTemplates } from '../workspaceTemplates';

// ── mock invoke ────────────────────────────────────────────────────────────

const mockInvoke = vi.fn();

// Mock BOTH the local Tauri wrapper AND @tauri-apps/api/core: the
// chain is workspace.ts → services/storage.ts → invoke('@tauri-apps/api/core'),
// so the dynamic import lands on the second mock below. Without it,
// `get_clawdao_config_home` calls a non-mocked real module and returns
// `undefined`, breaking every fixture past Stage 28.
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// After vi.mock is hoisted, the static import below will see the mock.
import {
  ensureEmployeeWorkspace,
  initWorkspaceFiles,
  getWorkspaceFile,
} from '../workspace';
// Storage module caches `_configBase` at module scope — without resetting
// it via the test seam, the second test sees the cached value from the
// first test and `get_clawdao_config_home` is never invoked.
import { _resetConfigBaseForTest } from '../../storage';

// ── helpers ─────────────────────────────────────────────────────────────────

// ponytail: tests below resolve `get_clawdao_config_home` to a fake
// absolute path. Keep this one var so future changes (e.g. switch to
// the Rust-side default) only edit one line.
const FAKE_CONFIG_ROOT = '/home/user/.clawdao';

// ── tests ──────────────────────────────────────────────────────────────────

describe('ensureEmployeeWorkspace', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    _resetConfigBaseForTest();
  });

  it('calls ensure_user_skills_dir with the tilde-expanded employee path', async () => {
    mockInvoke.mockResolvedValue(`${FAKE_CONFIG_ROOT}/employees/test-id`);

    const result = await ensureEmployeeWorkspace('test-id');

    expect(mockInvoke).toHaveBeenCalledWith('ensure_user_skills_dir', {
      dir: '~/.clawdao/employees/test-id',
    });
    expect(result).toBe(`${FAKE_CONFIG_ROOT}/employees/test-id`);
  });
});

describe('initWorkspaceFiles', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    _resetConfigBaseForTest();
  });

  it('writes MEMORY.md, SOUL.md, and USER.md with default templates', async () => {
    // ensureEmployeeWorkspace → getConfigRoot (get_clawdao_config_home) → write_text_file × 3
    mockInvoke
      .mockResolvedValueOnce(`${FAKE_CONFIG_ROOT}/employees/test-id`) // ensureEmployeeWorkspace
      .mockResolvedValueOnce(FAKE_CONFIG_ROOT); // getConfigRoot (get_clawdao_config_home)

    await initWorkspaceFiles('test-id');

    // Verify employee dir creation
    expect(mockInvoke).toHaveBeenCalledWith('ensure_user_skills_dir', {
      dir: '~/.clawdao/employees/test-id',
    });

    // Verify config-root resolution (post-2026-07-22: routes through
    // get_clawdao_config_home instead of ensure_user_skills_dir '~/.clawdao').
    expect(mockInvoke).toHaveBeenCalledWith('get_clawdao_config_home');

    // Verify write_text_file was called for each template
    const writeCalls = mockInvoke.mock.calls.filter(
      (c: unknown[]) => c[0] === 'write_text_file',
    );
    expect(writeCalls).toHaveLength(3);

    const templates = getWorkspaceTemplates();

    expect(writeCalls[0]).toEqual([
      'write_text_file',
      {
        root: FAKE_CONFIG_ROOT,
        path: 'employees/test-id/MEMORY.md',
        content: templates['MEMORY.md'],
      },
    ]);
    expect(writeCalls[1]).toEqual([
      'write_text_file',
      {
        root: FAKE_CONFIG_ROOT,
        path: 'employees/test-id/SOUL.md',
        content: templates['SOUL.md'],
      },
    ]);
    expect(writeCalls[2]).toEqual([
      'write_text_file',
      {
        root: FAKE_CONFIG_ROOT,
        path: 'employees/test-id/USER.md',
        content: templates['USER.md'],
      },
    ]);
  });

  it('does not throw when a write fails (file-level resilience)', async () => {
    // getConfigRoot (OK) → 3x write_text_file (one fails, two succeed).
    mockInvoke
      .mockResolvedValueOnce(`${FAKE_CONFIG_ROOT}/employees/test-id`)
      .mockResolvedValueOnce(FAKE_CONFIG_ROOT)
      .mockRejectedValueOnce(new Error('disk full')) // MEMORY.md write fails
      .mockResolvedValueOnce(undefined) // SOUL.md write succeeds
      .mockResolvedValueOnce(undefined); // USER.md write succeeds

    await expect(initWorkspaceFiles('test-id')).resolves.toBeUndefined();

    // All 5 calls should have been made (failing one doesn't stop the loop)
    expect(mockInvoke).toHaveBeenCalledTimes(5);
  });
});

describe('getWorkspaceFile', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    _resetConfigBaseForTest();
  });

  it('returns the file content when read succeeds', async () => {
    mockInvoke
      .mockResolvedValueOnce(FAKE_CONFIG_ROOT) // getConfigRoot
      .mockResolvedValueOnce('# Memory\n\nSome persistent data'); // read_text_file

    const content = await getWorkspaceFile('test-id', 'MEMORY.md');

    expect(mockInvoke).toHaveBeenCalledWith('read_text_file', {
      root: FAKE_CONFIG_ROOT,
      path: 'employees/test-id/MEMORY.md',
    });
    expect(content).toBe('# Memory\n\nSome persistent data');
  });

  it('returns null when read_text_file fails (missing file)', async () => {
    mockInvoke.mockRejectedValue(new Error('File not found'));

    const content = await getWorkspaceFile('test-id', 'MEMORY.md');

    expect(content).toBeNull();
  });

  it('returns null when getConfigRoot fails', async () => {
    mockInvoke.mockRejectedValue(new Error('Cannot determine home dir'));

    const content = await getWorkspaceFile('test-id', 'MEMORY.md');

    expect(content).toBeNull();
  });
});
