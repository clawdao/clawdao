#!/usr/bin/env node
/**
 * Environment variable loader with mode-aware priority.
 *
 * Priority (highest → lowest):
 *   Development mode: .env.local → .env.development.local → .env.development → .env
 *   Production mode:  .env.local → .env.production.local → .env.production → .env
 *
 * Falls back to process.env after env files.
 * Accepts multiple key names and returns the first one found (fallback pattern).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// apps/desktop/scripts/lib/load-env.mjs lives at:
//   apps/desktop/scripts/lib/
// We walk up the directory tree to find .env* files. The search stops
// at the monorepo root (the directory containing apps/, packages/, etc.)
// so a stray .env in / or $HOME is not picked up.
//
// Each ancestor directory is checked in priority order (nearest first):
//   apps/desktop/scripts/lib/  →  apps/desktop/scripts/  →  apps/desktop/  →  apps/  →  <repo root>/
// This means a developer can drop .env.local in any of these locations
// and have it found, matching the conventional Next.js / dotenv walk-up
// behavior. The earlier behavior only looked at apps/desktop/, which
// didn't match where most users (and the AIScreen reference repo) place
// their .env.local.
const SEARCH_ROOTS = (() => {
  const roots = [];
  let dir = __dirname;
  // Walk up at most 6 levels (well past the monorepo depth) and stop at
  // the filesystem root. Stop early at a directory containing apps/
  // (monorepo root) since that's a natural upper bound.
  for (let i = 0; i < 6; i++) {
    roots.push(dir);
    if (
      i > 0 &&
      fs.existsSync(path.join(dir, "apps")) &&
      fs.existsSync(path.join(dir, "packages"))
    ) {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return roots;
})();

/**
 * Determine runtime mode.
 * - NODE_ENV=development → development mode
 * - anything else (or unset) → production mode (safer default for CI)
 */
function getMode() {
  return process.env.NODE_ENV === "development" ? "development" : "production";
}

/**
 * Load a variable from env files with mode-aware priority.
 *
 * For each env-file name in mode-aware priority order, every ancestor
 * directory in SEARCH_ROOTS is checked (nearest first). The first
 * match wins.
 *
 * Priority (highest → lowest):
 *   Development mode: .env.local → .env.development.local → .env.development → .env
 *   Production mode:  .env.local → .env.production.local → .env.production → .env
 *
 * For each file name, walks up the tree from this script's directory
 * toward the monorepo root, checking each ancestor. The first existing
 * file at any level wins for that name (don't keep walking up for the
 * same file name) — matches the conventional dotenv semantic where the
 * nearest .env.local shadows parent values.
 *
 * ⚠️ **空值例外**（2026-11-13）：某一层把键写成**空值**（`KEY=`）时，
 *   **不算命中** ⇒ 继续往下一层找，直到找到非空值（与 `process.env`
 *   的真值判定一致）。理由见实现里的注释 —— 否则「本地留个空占位」
 *   会把下层**已经填好的真值**整个遮蔽掉。
 *
 * Falls back to process.env after env files.
 * Accepts multiple key names and returns the first one found (fallback pattern).
 */
export function loadEnvVar(...keys) {
  const mode = getMode();
  const envFileNames =
    mode === "development"
      ? [".env.local", ".env.development.local", ".env.development", ".env"]
      : [".env.local", ".env.production.local", ".env.production", ".env"];

  return loadEnvVarFrom({ keys, mode, envFileNames, searchRoots: SEARCH_ROOTS });
}

/**
 * `loadEnvVar` 的可注入内核（2026-11-13 抽出，为了能单测）。
 *
 * ⚠️ 不要绕过它直接写文件读取逻辑 —— 「空值不遮蔽下层」这条语义
 *   （见 `loadEnvVarFrom` 的实现注释）必须只有**一份**实现。
 *
 * @param {{keys: string[], mode: string, envFileNames: string[],
 *          searchRoots: string[], env?: Record<string, string|undefined>}} params
 */
export function loadEnvVarFrom({
  keys,
  mode = getMode(),
  envFileNames,
  searchRoots = SEARCH_ROOTS,
  env = process.env,
}) {
  for (const key of keys) {
    for (const envFileName of envFileNames) {
      for (const root of searchRoots) {
        const filePath = path.join(root, envFileName);
        if (!fs.existsSync(filePath)) continue;

        const content = fs.readFileSync(filePath, "utf8");
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) continue;
          const match = trimmed.match(
            /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
          );
          if (match && match[1] === key) {
            let value = match[2].trim();
            if (
              (value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))
            ) {
              value = value.slice(1, -1);
            }
            // ⭐ 2026-11-13 —— **空值不遮蔽下层**。
            //   「第一个文件命中即返回」会让 `.env.local` 里的一行
            //   `CLAWDAO_QINIU_ACCESS_KEY_ID=`（**空值**）把
            //   `.env.production.local` 里**已经填好的真值整个遮蔽掉**
            //   ⇒ 七牛云镜像被判「未配置凭据」⇒ 发布只落主力站且**不报错**
            //   （实测踩过：AK/SK 明明填了，镜像却一直被跳过）。
            //   ⇒ 空值 = 「这一层没给值」⇒ 继续往下一层找。
            //   这与 `process.env` 的判定一致（那边是 `if (process.env[key])`，
            //   空串同样视为未设置）⇒ 两套来源语义统一。
            if (value === "") continue;
            return value;
          }
        }
      }
    }

    if (env[key]) return env[key];
  }

  return undefined;
}
