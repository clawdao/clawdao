/**
 * `server/config-out-of-space.ts` —— **把「纯配置类文件」搬出空间根**（plan 168 W1）。
 *
 * ── 为什么需要它（用户 2026-12-07 的原话）──────────────────────────────
 *
 * 「用户清单在 `~/ClawDao/mcpRegistry.json`，能否改成 `~/.ClawDao/mcpRegistry.json`，
 *  把 `~/ClawDao` 作为『空间』了，**人会参与**，mcpRegistry.json 这类系统配置或
 *  用户配置仅仅程序调用，**不要混在空间里**」。
 *
 * 真机实测（2026-12-07）：`~/ClawDao` 里程序态文件至少 12 项，而
 * `~/.clawdao`（= `getClawdaoConfigHome()`）**早就是**系统配置根
 * （`auth.json` / `agent-server.token` / `models.json` / `logs/` / `runtimes/`）。
 *
 * ## ⭐ 落点为什么是 `~/.clawdao` 而不是字面 `~/.ClawDao`
 *
 * macOS 的 APFS **大小写不敏感** ⇒ `~/.ClawDao` 与 `~/.clawdao`
 * **实测就是同一个目录**（`ls -d` 两个都命中同一份）。
 * 而 Windows / Linux **大小写敏感** ⇒ 若按字面新建 `~/.ClawDao`，
 * 会分裂出**第二个**配置目录，与 Rust `core/paths::clawdao_config_home`
 * （小写 `.clawdao`）不一致 ⇒ 桌面端与 sidecar 会读到两份不同的配置。
 * ⇒ 统一落 `getClawdaoConfigHome()`，三平台一致，且在 macOS 上**字面满足**用户诉求。
 *
 * ## 迁移规则（plan 168 D3）—— 绝不静默丢数据
 *
 * | 源文件 | 目标 | 动作 |
 * |---|---|---|
 * | 存在 | **不存在** | `rename`（EXDEV 跨设备回退 `copyFileSync` + `unlinkSync`） |
 * | 存在 | 存在且**内容逐字节相同** | 删源（目标已是真值） |
 * | 存在 | 存在且**内容不同** | **不覆盖**；源移到 `<CONFIG_HOME>/migrated-from-space/<name>.<ts>` |
 *
 * 实测（2026-12-07）：`providers.json` 两份内容相同（走「删源」）；
 * `models-store.json` 不同（`~/ClawDao` 是 8/25 的 1547B 旧 catalog，
 * `~/.clawdao` 是 12/7 的 56654B 活数据）⇒ 走「不覆盖 + 另存」。
 *
 * ## 幂等
 *
 * 只对**仍然存在于空间根**的白名单文件动手；跑第二次时源已不在 ⇒ 无动作、无副作用。
 *
 * ## 白名单之外**一个文件都不动**
 *
 * `sessions/` `memories/` `skills/` `agents/` `.clawdao-uploads/` `config/` 都不在
 * 白名单里（plan 168 §8 R1/R2/R5）—— 那些要么是用户数据，要么是提示词契约的一部分。
 *
 * @module server/config-out-of-space
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';

import { getClawdaoConfigHome, getClawdaoHome } from './paths';

/**
 * 要搬出空间的**纯配置类文件**（plan 168 §0 / §3 W1）。
 *
 * ⚠️ 只放「程序调用、用户不参与」的文件。用户数据（`sessions/` `memories/`
 * `skills/` `agents/`）与提示词契约绑定的附件缓存（`.clawdao-uploads/`）
 * **不在**这里。
 */
export const CONFIG_FILES_TO_MIGRATE = [
  'mcpRegistry.json',
  'models-store.json',
  'providers.json',
] as const;

/**
 * 冲突另存目录（相对 `getClawdaoConfigHome()`）。
 *
 * 只在「目标已存在且内容不同」时才会出现；正常迁移不会创建它。
 */
export const MIGRATED_SUBDIR = 'migrated-from-space';

/** `mcpRegistry.json.bak.<ts>` 这类历史备份也一并搬走（它们同样是程序态）。 */
const BACKUP_PREFIX = 'mcpRegistry.json.bak.';

/** 单次迁移的动作记录（用于日志与测试断言）。 */
export interface ConfigMigrationAction {
  /** 文件名（相对空间根）。 */
  name: string;
  /** 实际发生的动作。 */
  action: 'moved' | 'removed-identical' | 'parked-conflict' | 'failed';
  /** 目标路径（`parked-conflict` 时是另存路径）；失败时为空串。 */
  target: string;
  /** 失败原因（仅 `failed`）。 */
  error?: string;
}

export interface MigrateConfigOptions {
  /** 空间根（默认 `getClawdaoHome()`）。 */
  home?: string;
  /** 配置根（默认 `getClawdaoConfigHome()`）。 */
  configHome?: string;
  /** 时间戳（默认 `Date.now()`）—— 冲突另存的文件名用。 */
  now?: () => number;
}

/** 内容是否逐字节相同（读不出来 ⇒ 视为不同，绝不删源）。 */
function sameContent(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

/** `rename`，跨设备（EXDEV）回退 copy + unlink —— 与 `migrateLegacySessionsDir` 同款。 */
function moveFile(src: string, dst: string): void {
  try {
    renameSync(src, dst);
  } catch {
    copyFileSync(src, dst);
    unlinkSync(src);
  }
}

/**
 * 把空间根里的纯配置类文件搬到配置根。
 *
 * @returns 本次**实际发生**的动作（源已不在 ⇒ 不产生记录）。
 */
export function migrateConfigOutOfSpace(
  opts: MigrateConfigOptions = {},
): ConfigMigrationAction[] {
  const home = resolvePath(opts.home ?? getClawdaoHome());
  const configHome = resolvePath(opts.configHome ?? getClawdaoConfigHome());
  const now = opts.now ?? Date.now;

  // 空间根不存在 ⇒ 没东西可搬（不创建任何目录）。
  let entries: string[] = [];
  try {
    if (!existsSync(home) || !statSync(home).isDirectory()) return [];
    entries = readdirSync(home);
  } catch {
    return [];
  }

  // 白名单 = 固定名单 + `mcpRegistry.json.bak.*`（同样是程序态备份）。
  const names = entries.filter(
    (n) =>
      (CONFIG_FILES_TO_MIGRATE as readonly string[]).includes(n) ||
      n.startsWith(BACKUP_PREFIX),
  );
  if (names.length === 0) return [];

  const actions: ConfigMigrationAction[] = [];
  for (const name of names) {
    const src = join(home, name);
    try {
      // 只搬**普通文件**：目录 / 软链一律不碰（避免把用户内容当配置搬走）。
      if (!statSync(src).isFile()) continue;

      const dst = join(configHome, name);
      if (!existsSync(dst)) {
        mkdirSync(configHome, { recursive: true, mode: 0o700 });
        moveFile(src, dst);
        actions.push({ name, action: 'moved', target: dst });
        continue;
      }

      if (sameContent(src, dst)) {
        unlinkSync(src);
        actions.push({ name, action: 'removed-identical', target: dst });
        continue;
      }

      // 目标已存在且内容不同 ⇒ **不覆盖**，另存到 migrated-from-space/。
      const parkDir = join(configHome, MIGRATED_SUBDIR);
      mkdirSync(parkDir, { recursive: true, mode: 0o700 });
      const parked = join(parkDir, `${name}.${now()}`);
      moveFile(src, parked);
      actions.push({ name, action: 'parked-conflict', target: parked });
    } catch (err) {
      actions.push({
        name,
        action: 'failed',
        target: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return actions;
}
