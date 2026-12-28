#!/usr/bin/env node
/**
 * pi-types 导入守卫脚本
 *
 * 确保 src/ 目录下的生产代码（非 __tests__）不直接 import 已废弃的
 * pi-types.ts。生产代码应从 `@clawdao/shared-types` 导入类型，
 * 使用 Sidecar HTTP API 进行凭证持久化。
 *
 * 退出码：
 *   - 0: 无违规
 *   - 1: 存在生产代码导入 pi-types 的情况
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// ⚠️ 必须走 fileURLToPath，**不能**用 `new URL(...).pathname`（2026-10-14 修）：
//   file URL 的 pathname 在 Windows 上是 `/C:/repo/apps/desktop/`（带前导斜杠），
//   `resolve()` 之后得到 `C:\C:\repo\apps\desktop` ⇒ `SRC_DIR` 指向不存在的目录，
//   下面的 `walk()` 直接抛 ENOENT ⇒ `yarn lint` 在 Windows 上**恒失败**。
//   与 check-file-length.mjs / check-no-mojibake.mjs 是**同一个病**，三处一起修。
//   （本脚本的症状是「响亮地红」，check-file-length 的症状是「静默地全绿」——
//     同一个 bug 的两种表现，取决于错误有没有被 try/catch 吞掉。）
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC_DIR = join(REPO_ROOT, 'src')

// Patterns that indicate a production import of pi-types (relative paths)
const PI_TYPES_IMPORT = /import\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"][.\/]*pi-types['"]/

async function* walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      // Skip __tests__ directories
      if (entry.name === '__tests__') continue
      // Skip node_modules
      if (entry.name === 'node_modules') continue
      yield* walk(full)
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      yield full
    }
  }
}

async function main() {
  const violations = []

  for await (const filePath of walk(SRC_DIR)) {
    const rel = relative(REPO_ROOT, filePath)

    // pi-types.ts itself is exempt (it re-exports from shared-types)
    if (filePath.endsWith('pi-types.ts')) continue

    const content = await readFile(filePath, 'utf-8')
    const lines = content.split('\n')

    for (let i = 0; i < lines.length; i++) {
      if (PI_TYPES_IMPORT.test(lines[i])) {
        violations.push({ file: rel, line: i + 1, content: lines[i].trim() })
      }
    }
  }

  if (violations.length > 0) {
    console.error('❌ 生产代码不允许直接导入 pi-types.ts，请改用 @clawdao/shared-types：\n')
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line}: ${v.content}`)
    }
    console.error('\n参考：pi-types.ts 中的 AuthStorage/ModelRegistry 已废弃，类型定义已迁移到 @clawdao/shared-types')
    process.exit(1)
  }

  console.log('✅ pi-types 导入守卫检查通过：无生产代码导入 pi-types.ts')
}

main().catch((err) => {
  console.error('Guard script error:', err)
  process.exit(1)
})
