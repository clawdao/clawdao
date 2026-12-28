#!/usr/bin/env node
/**
 * Cross-platform postinstall wrapper for patch-package.
 *
 * Why this exists (replaces the old `cd ../.. && node node_modules/patch-package ...`
 * command in packages/web/package.json):
 *
 *   On Windows, yarn 1 hoists workspace packages via NTFS junctions
 *   (e.g. `node_modules\@clawdao\desktop` is a junction -> `apps\desktop`).
 *   When yarn 1 runs the workspace's `postinstall`, it uses the **junction
 *   path** as the current working directory, not the real `packages/web`
 *   path. `..` parent traversal does NOT cross a junction, so a naive
 *   `cd ../..` from the junction lands in `node_modules\`, not the repo
 *   root. The old command then tried to load
 *   `node_modules\node_modules\patch-package` and crashed with
 *   MODULE_NOT_FOUND.
 *
 *   This wrapper anchors on the script's own location (`__dirname`),
 *   resolves any junction via `realpathSync`, and computes the repo
 *   root and patch dir explicitly. That way the same code works
 *   whether yarn 1 invoked the postinstall from the real path or the
 *   junction, on Windows, macOS, or Linux.
 *
 * Behaviour:
 *   - Idempotent: patch-package is a no-op if no patches are pending.
 *   - Non-fatal when patch-package is missing (e.g. partial install,
 *     CI without devDeps). We log a warning and exit 0 so we don't
 *     block `yarn install` in environments that strip devDependencies.
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Resolve the real path of this script's directory — unwinds Windows junctions.
const realScriptDir = realpathSync(__dirname)
// .../packages/web/scripts
const workspaceDir = resolve(realScriptDir, '..')
// .../<repo-root>   （packages/web → packages → repo root）
const repoDir = resolve(workspaceDir, '..', '..')

const patchPackageEntry = join(repoDir, 'node_modules', 'patch-package')
// patch-package 8.0.1's CLI normalises --patch-dir and rejects paths that
// start with '/'. On Windows, an absolute drive-letter path silently slips
// past the guard but `klaw-sync` returns 0 files → "No patch files found".
// Pass a path relative to `repoDir` (which is also the spawn cwd) so
// patch-package's path handling actually finds the patches.
const patchDir = 'packages/web/patches'

if (!existsSync(patchPackageEntry)) {
  console.warn(
    `[postinstall-patches] patch-package not found at ${patchPackageEntry}; ` +
      'skipping patch apply. This is expected in some CI configurations; ' +
      'run `yarn install` with devDependencies to apply patches locally.',
  )
  process.exit(0)
}

const result = spawnSync(
  process.execPath,
  [patchPackageEntry, '--patch-dir', patchDir],
  {
    cwd: repoDir,
    stdio: 'inherit',
    shell: false,
  },
)

if (result.error) {
  console.error(`[postinstall-patches] failed to spawn patch-package: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 0)
