/**
 * services/space/bootSpaceRoot —— **启动时解析空间根**（plan 166 W0-8 / D13）。
 *
 * ## 为什么单独成文件（而不是塞在 `file.slice.ts`）
 *
 * ① `store/slices/file.slice.ts` 有 **800 行硬门禁**（`scripts/check-file-length.mjs`），
 *    把这段顺序敏感的三段回落搬进来，它才不会因为一次功能新增而爆门禁；
 * ② 「空间根怎么定」是**空间**的规则，不该散在 redux slice 里 ——
 *    以后 W1-2 的索引、W1-8 的提示词段要的是同一个答案。
 *
 * ## 顺序（不要改）
 *
 * 1. **问 sidecar** `space_get_root`（唯一真值）：
 *    - `source === 'db'` ⇒ 用户配置过 ⇒ 直接用（**Tauri store 的老值不再参与**）；
 *    - `source === 'default'` ⇒ sidecar 还没配置过 ⇒ 把 Tauri `settings.json` 的
 *      `workspaceRoot` **一次性搬进 sidecar**（搬完 FE 不再写这个键）。
 * 2. **sidecar 不可用**（浏览器形态没起 / 启动竞态）⇒ 回落旧路径
 *    （Tauri store → `getWorkspacePath()`），**绝不让「空间」页白屏**。
 *
 * ## 为什么迁移只做一次
 *
 * 迁移条件是 `source === 'default'`（sidecar 没值）。搬过去之后 `source` 变
 * `'db'` ⇒ 之后 Tauri store 里的残留值永远不会被再次采用 ⇒ 不会出现
 * 「两个真值互相覆盖」。
 *
 * ## ⚠️ 这是全仓**唯一**还读 `workspaceRoot` 的地方
 *
 * 写点已经归零（`RootFolderSelector` / `LegacyDataMigrationDialog` 都改走
 * `setSpaceRoot()`）。守卫
 * `packages/clawdao/src/server/__tests__/space-root-single-source.test.ts`
 * 盯着「读点只有本文件」。
 */

import { getSpaceRoot, setSpaceRoot } from './spaceRoot';
import { getWorkspacePath } from '../workspace';
// ⭐ v1.0.39 / plan 184 —— 默认空间根的子目录名与 sidecar **共用同一份**
//   （`@clawdao/clawdao/shared/space-root-default`）⇒ 两端不可能各写一遍字面量。
import { SPACE_ROOT_DIRNAME } from '@clawdao/clawdao/shared/space-root-default';

/** 空间根是怎么定出来的（调用方可据此决定要不要提示用户）。 */
export type BootSpaceRootSource =
  /** sidecar `space_settings` 里已有用户配置。 */
  | 'sidecar'
  /** sidecar 没配置过，本次把 Tauri store 的老值搬了进去。 */
  | 'migrated'
  /** sidecar 不可用，回落 Tauri store 的老值。 */
  | 'legacy-store'
  /** sidecar 不可用且没有老值，回落 `getWorkspacePath()`。 */
  | 'default';

export interface BootSpaceRoot {
  rootPath: string;
  source: BootSpaceRootSource;
}

/**
 * 读 Tauri `settings.json` 里的老 `workspaceRoot`。
 *
 * 读不到 / 不是非空字符串 ⇒ `null`（浏览器形态没有 Tauri store，这是常态）。
 */
async function readLegacyWorkspaceRoot(): Promise<string | null> {
  try {
    const { Store } = await import('@tauri-apps/plugin-store');
    const store = await Store.load('settings.json');
    const saved = await store.get('workspaceRoot');
    if (typeof saved !== 'string' || !saved.trim()) return null;
    return saved;
  } catch {
    // Store 在某些形态下不可用 —— 不是错误，只是没有老值。
    return null;
  }
}

/**
 * 一次性迁移：把老值搬进 sidecar。
 *
 * 返回搬完后的根（sidecar 已展开 `~` 并 `resolve`）；没有老值 / 搬失败 ⇒ `null`
 * （调用方继续用 sidecar 的默认值，**下次启动再试**）。
 */
async function migrateLegacyWorkspaceRoot(): Promise<string | null> {
  const legacy = await readLegacyWorkspaceRoot();
  if (!legacy) return null;
  try {
    const info = await setSpaceRoot(legacy);
    return info.rootPath;
  } catch {
    // sidecar 写失败 ⇒ 不迁移（下次启动再试）。
    return null;
  }
}

/**
 * 解析启动时要用的空间根。
 *
 * @returns 解析不出来（连 `getWorkspacePath()` 都抛）⇒ `null`，调用方保持现状。
 */
export async function resolveBootSpaceRoot(): Promise<BootSpaceRoot | null> {
  // ① sidecar = 唯一真值
  try {
    const info = await getSpaceRoot();
    if (info.source === 'default') {
      const migrated = await migrateLegacyWorkspaceRoot();
      if (migrated) return { rootPath: migrated, source: 'migrated' };
    }
    return { rootPath: info.rootPath, source: 'sidecar' };
  } catch {
    // sidecar 不可用 ⇒ 走旧回落（下面），不抛给 UI。
  }

  // ② 旧回落：Tauri store 的老值
  const legacy = await readLegacyWorkspaceRoot();
  if (legacy) return { rootPath: legacy, source: 'legacy-store' };

  // ③ 默认 `<clawdaoHome>/workspace`（plan 184 D1；2026-07-22 之前是 `~/.clawdao/workspace/`，
  //    见 `services/workspace.ts#getWorkspacePath()` —— 它返回的是**用户数据根**，不是空间根）。
  try {
    const { join } = await import('@tauri-apps/api/path');
    return {
      rootPath: await join(await getWorkspacePath(), SPACE_ROOT_DIRNAME),
      source: 'default',
    };
  } catch {
    return null;
  }
}
