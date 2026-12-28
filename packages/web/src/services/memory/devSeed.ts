/**
 * services/memory/devSeed.ts — Dev-only memory seeder.
 *
 * Exposes a small in-renderer helper for populating the v2 memory store
 * with hand-crafted memories so the Memory tab, consolidator, and
 * promotion flow can be exercised WITHOUT a working LLM provider or
 * the Pi Gateway. Wired to `window.__clawdaoSeedMemories` so a developer
 * can paste a one-liner into DevTools to populate test data:
 *
 *   await window.__clawdaoSeedMemories();
 *
 * Only attached in dev mode (Vite's `import.meta.env.DEV`). Stripped from
 * production builds by the dead-code-elimination pass. No-op in Tauri
 * production builds.
 *
 * ## Why this lives here
 *
 * The end-to-end manual test guide for L2 16-18 needs the memory store to
 * already have data so the consolidator / promoter / workspace-refresh
 * buttons can be exercised. The auto-extraction path requires both a
 * working chat session AND a working LLM — neither is guaranteed during
 * a frontend sanity check.
 */

import { memoryManager } from './manager';
import type { NewMemoryInput } from './manager';
import { DEV_SEED_MEMORIES } from '@clawdao/clawdao/shared/devSeedContents';

/**
 * ⭐ 种子清单的**唯一事实来源**在核心包里
 *   （`packages/clawdao/src/shared/devSeedContents.ts`）。
 *
 *   为什么不能在这里写死：sidecar 的 `memories_v2` 存量清理
 *   （`packages/clawdao/src/server/memories-legacy-cleanup.ts`）要用**同一份**
 *   清单，把历史存量里 `source='tool_write'` 的种子行 retag 回 `dev_seed`
 *   （否则 taint 门会把演示数据当成真实记忆）⇒ 两边各写一份必然漂移。
 *
 *   字段名与 `NewMemoryInput` 逐字相同 ⇒ 直接展开即可，不需要字段映射表。
 */
const SEED: NewMemoryInput[] = DEV_SEED_MEMORIES.map((m) => ({ ...m }));

/**
 * Seed the store with a small set of demo memories. Idempotent: writes
 * with the same subject+predicate get merged by the manager's write-time
 * dedup, so calling it twice doesn't double-up.
 *
 * Returns the list of created (or merged-into) memory IDs.
 */
export async function seedDevMemories(): Promise<string[]> {
  await memoryManager.init();
  const ids: string[] = [];
  for (const input of SEED) {
    const m = await memoryManager.add(input);
    ids.push(m.id);
  }
  return ids;
}

/**
 * Wipe all memories + episodes + scratchpads from the store. Intended for
 * dev iteration only — paired with `seedDevMemories()` so you can reset +
 * re-seed in one paste:
 *
 *   await window.__clawdaoResetAndSeed();
 */
export async function resetAndSeed(): Promise<string[]> {
  await memoryManager.init();
  const all = await memoryManager.listAll();
  for (const m of all) {
    await memoryManager.delete(m.id);
  }
  return seedDevMemories();
}

/** Wire the dev helpers onto `window.__clawdao*` so a console can call them. */
export function installDevSeedHooks(): void {
  if (typeof window === 'undefined') return;
  // Dev-only. A previous revision removed this guard because
  // `import.meta.env.DEV` was flaky in some Tauri dev builds — but that also
  // let the auto-seed below run in PRODUCTION, polluting real users' memory
  // stores with demo facts ("项目使用 React 18" etc). Guard restored: in
  // production builds the helpers are not installed and nothing is seeded.
  if (!import.meta.env.DEV) return;
  (window as unknown as Record<string, unknown>).__clawdaoSeedMemories = seedDevMemories;
  (window as unknown as Record<string, unknown>).__clawdaoResetAndSeed = resetAndSeed;
  // Belt-and-suspenders: also attach to globalThis so a console that
  // can't see `window` (some Tauri devtools shells shadow it) can still
  // reach the helpers.
  (globalThis as unknown as Record<string, unknown>).__clawdaoSeedMemories = seedDevMemories;
  (globalThis as unknown as Record<string, unknown>).__clawdaoResetAndSeed = resetAndSeed;
  // Loud, single-line log so the user can verify the hook was installed
  // even if they don't see the App.tsx import succeed.
  console.info(
    '%c[devSeed] %cwindow.__clawdaoSeedMemories() and window.__clawdaoResetAndSeed() installed',
    'color:#a855f7;font-weight:bold',
    'color:inherit',
  );
  // Zero-friction first-run experience: if the store is empty when the app
  // boots, auto-seed so the Memory tab has something to show without the
  // developer having to type anything in the console. Uses the same
  // subject+predicate dedup as the manual path, so re-runs are no-ops.
  // Gated by a `?noseed=1` URL flag for users who want a clean DB.
  if (typeof location !== 'undefined' && !/[?&]noseed=1\b/.test(location.search)) {
    void autoSeedIfEmpty();
  }
}

async function autoSeedIfEmpty(): Promise<void> {
  try {
    await memoryManager.init();
    const existing = await memoryManager.listAll();
    if (existing.length > 0) {
      console.info(
        '%c[devSeed] %cstore already has %d memories — skipping auto-seed',
        'color:#a855f7;font-weight:bold',
        'color:inherit',
        existing.length,
      );
      return;
    }
    const ids = await seedDevMemories();
    console.info(
      '%c[devSeed] %cauto-seeded %d memories (empty store detected). Open the Memory tab to see them. To skip next time: add ?noseed=1 to the URL.',
      'color:#a855f7;font-weight:bold',
      'color:inherit',
      ids.length,
    );
  } catch (err) {
    // Non-fatal: the manual seed() / resetAndSeed() helpers are still
    // available on window for the user to retry.
    console.warn('[devSeed] auto-seed failed (non-fatal):', err);
  }
}
