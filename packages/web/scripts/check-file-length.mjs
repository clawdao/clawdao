#!/usr/bin/env node
/**
 * 文件长度检查脚本（v2.11 / coding-standards v1.1）
 *
 * 阈值：
 *   - TypeScript / TSX:  软告警 500 行，硬阻断 800 行
 *   - Rust 源文件:       软告警 800 行，硬阻断 1200 行
 *   - 测试文件:          软告警 600 行，硬阻断 1000 行
 *
 * 退出码：
 *   - 0: 所有文件通过
 *   - 1: 存在超过硬阻断阈值的文件
 *
 * 豁免：
 *   - 行内 `// file-length-exempt: <reason>` 标记可豁免单个文件
 *   - 或在 .file-length-exempt 列表文件中列出（plan 065 Δ292 才开始真正读取它；
 *     在此之前那条通道只写在本文档里，**代码从不读** ⇒ 豁免从未真正可用）
 *
 * ⚠️ 清单的两条纪律（Δ292）：
 *   ① 豁免**必须带理由**（行尾 `  ← 原因`），没理由直接报错退出 ——
 *      「先豁免以后再说」在代码里活不过一次 review。
 *   ② 清单里**不再超阈值**的条目报错要求删除 —— 一个不再需要的豁免就是谎话，
 *      而清单一旦能养僵尸就会越写越长、越写越没人信。
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// ⚠️ 必须走 fileURLToPath，**不能**用 `new URL(...).pathname`（2026-10-14 修）：
//   file URL 的 pathname 在 Windows 上是 `/C:/repo/apps/desktop/`（带前导斜杠），
//   `resolve()` 之后得到 `C:\C:\repo\apps\desktop` —— FRONTEND_SRC / RUST_SRC
//   于是指向不存在的目录，而下面 `walk()` 用 try/catch 把 readdir 的 ENOENT
//   **静默吞掉**（那是为了容忍 node_modules 之类不可读的目录）。
//   ⇒ 结果是扫描 0 个文件、永远打印「✅ All files within length thresholds.」——
//     **这条门禁在打包平台上从来就没生效过**，而它的失败方式长得像「通过了」。
//   （同类：scripts/check-no-mojibake.mjs 早已修过同一处。）
// ⚠️ 必须走 fileURLToPath，**不能**用 `new URL(...).pathname`（2026-10-14 修）：
//   file URL 的 pathname 在 Windows 上是 `/C:/repo/packages/web/`（带前导斜杠），
//   `resolve()` 之后得到 `C:\C:\repo\packages\web` —— FRONTEND_SRC / RUST_SRC
//   于是指向不存在的目录，而下面 `walk()` 用 try/catch 把 readdir 的 ENOENT
//   **静默吞掉**（那是为了容忍 node_modules 之类不可读的目录）。
//   ⇒ 结果是扫描 0 个文件、永远打印「✅ All files within length thresholds.」——
//     **这条门禁在打包平台上从来就没生效过**，而它的失败方式长得像「通过了」。
//   （同类：scripts/check-no-mojibake.mjs 早已修过同一处。）
//
// ⭐ plan 076 S1.1/S1.3 补记：本脚本原本的 `RUST_SRC` 写的是
//   `join(REPO_ROOT, '..', 'src-tauri', 'src')` —— 在 `apps/desktop/` 下解析成
//   `<repo>/apps/src-tauri/src`（**不存在**）⇒ **Rust 那一半门禁从来没有跑过**。
//   现在按真实布局修正为 `<repo>/apps/desktop/src-tauri/src`。
const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const REPO_ROOT = resolve(PKG_ROOT, '..', '..')
const FRONTEND_SRC = join(PKG_ROOT, 'src')
const CORE_SRC = join(REPO_ROOT, 'packages', 'clawdao', 'src')
const RUST_SRC = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src')
// ⭐ 可用 `FILE_LENGTH_EXEMPT_FILE` 覆盖清单路径 —— 这是**测试性接缝**：
//   「清单对账」这套新逻辑（缺理由 / 僵尸条目）光靠真清单验不到，
//   而「只能拿真清单测」等于没有测试接缝：谁也不能为了测它去改真清单。
const EXEMPT_LIST_FILE = process.env.FILE_LENGTH_EXEMPT_FILE
  ? resolve(process.env.FILE_LENGTH_EXEMPT_FILE)
  : join(PKG_ROOT, '.file-length-exempt')

const THRESHOLDS = {
  ts:       { soft: 500, hard: 800 },
  tsx:      { soft: 500, hard: 800 },
  rust:     { soft: 800, hard: 1200 },
  test:     { soft: 600, hard: 1000 },
}

/** 豁免文件清单：{ file: reason } */
const EXEMPT = {
  // 类型定义文件可豁免
  // 'src/types/global.d.ts': 'global ambient types',
}

/**
 * 读 `.file-length-exempt` 清单（Δ292 真正实现了这条通道）。
 *
 * 行格式：`<相对路径>  ← <理由>`，理由必填。解析失败**响亮报错**而不是跳过 ——
 * 静默忽略一个写错的清单，等于把「豁免」变成一个谁都能悄悄关掉闸门的开关。
 */
async function loadExemptList() {
  let raw
  try {
    raw = await readFile(EXEMPT_LIST_FILE, 'utf8')
  } catch {
    return {} // 清单不存在 = 没有豁免，这是正常状态
  }
  const out = {}
  const bad = []
  raw.split('\n').forEach((line, i) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return
    const arrow = trimmed.indexOf('←')
    if (arrow < 0) {
      bad.push(`第 ${i + 1} 行没有理由：${trimmed}`)
      return
    }
    const file = trimmed.slice(0, arrow).trim()
    const reason = trimmed.slice(arrow + 1).trim()
    if (!file || !reason) {
      bad.push(`第 ${i + 1} 行解析不出「路径 + 理由」：${trimmed}`)
      return
    }
    out[file] = reason
  })
  if (bad.length) {
    console.error(`\n❌ ${EXEMPT_LIST_FILE} 格式错误（豁免必须带理由）：`)
    for (const b of bad) console.error(`   ${b}`)
    console.error('   格式：<相对 apps/desktop 的路径>  ← <为什么豁免>')
    process.exit(1)
  }
  return out
}

// ⚠️ 必须在扫描**之前**读进来：扫描时用它豁免，扫描结束后另做一次对账。
const EXEMPT_LIST = await loadExemptList()

const EXEMPT_PATTERNS = [
  /\/types\/.*\.d\.ts$/,
  /\/types\.ts$/,
]

async function* walk(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'target', '.next', '.git'].includes(entry.name)) continue
      yield* walk(fullPath)
    } else {
      yield fullPath
    }
  }
}

function classify(file) {
  const rel = relative(REPO_ROOT, file)
  if (/\.(test|spec)\.(ts|tsx)$/.test(rel)) return 'test'
  if (rel.endsWith('.ts')) return 'ts'
  if (rel.endsWith('.tsx')) return 'tsx'
  if (rel.endsWith('.rs')) return 'rust'
  return null
}

/**
 * 相对仓库根的路径，**统一成正斜杠**。
 *
 * ⚠️ 为什么必须归一（2026-10-14 修）：`.file-length-exempt` 里写的是 POSIX 形态
 *   （`src/stage/components/ceo-chat.tsx`），而 `relative()` 在 Windows 上返回
 *   `src\stage\components\ceo-chat.tsx`。分隔符对不上 ⇒ `EXEMPT_LIST[rel]` 恒未命中
 *   ⇒ 明明已登记的超长文件被当成违规（闸门误报）；反过来，如果为了让门禁闭嘴
 *   又把清单改成反斜杠，那这份清单在 macOS/Linux 上就整体失效。
 *   ⇒ 判据侧（清单、EXEMPT_PATTERNS）与被比较值必须先归一到同一形态。
 */
function repoRel(file) {
  return relative(REPO_ROOT, file).split(sep).join('/')
}

function isExempt(rel) {
  // ⚠️ 清单条目**优先于**代码内联的 EXEMPT_PATTERNS。
  if (EXEMPT_LIST[rel]) return EXEMPT_LIST[rel]
  if (EXEMPT[rel]) return EXEMPT[rel]
  return EXEMPT_PATTERNS.find((p) => p.test(rel)) ? 'pattern match' : null
}

/**
 * 清单对账（Δ292）：每一条豁免都必须是**当下真的需要**的。
 *
 * ⭐ 为什么不靠「扫描时有没有被用到」来判断：
 *   清单里的文件只要**存在**就会被 `walk` 扫到，于是「用到了」恒真 ——
 *   一个早已被拆短、清单忘了删的条目会永远显示「在用」。
 *   ⇒ 判据必须是「它**现在**还超阈值吗」，而不是「它被访问了吗」。
 *
 * 三种谎话各判一次：
 *   ① 文件不存在    —— 豁免了一个不存在的路径，等于凭空多了一条不用检查的东西
 *   ② 已经不超阈值  —— 拆过了但清单没清
 *   ③ 路径根本不是被检查的种类（`classify()` 返回 null）—— 同样是在豁免空气
 */
async function auditExemptList() {
  const problems = []
  for (const [rel, reason] of Object.entries(EXEMPT_LIST)) {
    const abs = join(REPO_ROOT, rel)
    let lines
    try {
      lines = (await readFile(abs, 'utf8')).split('\n').length
    } catch {
      problems.push({ rel, reason, why: '文件不存在（可能已改名/删除）' })
      continue
    }
    const kind = classify(abs)
    if (!kind) {
      problems.push({ rel, reason, why: '不是被检查的文件种类（ts/tsx/rust/test 之外）' })
      continue
    }
    const hard = THRESHOLDS[kind].hard
    if (lines <= hard) {
      problems.push({ rel, reason, why: `已不超阈值（${lines} ≤ ${hard}）—— 大概是拆过了，删掉这行` })
    }
  }
  return problems
}

async function hasInlineExempt(file) {
  try {
    const head = (await readFile(file, 'utf8')).split('\n').slice(0, 10).join('\n')
    return /file-length-exempt\s*:/.test(head)
  } catch {
    return false
  }
}

const violations = []
const warnings = []

// ⭐ 三处扫描根（plan 076 S1.1/S1.3 之后）：
//   FRONTEND_SRC = packages/web/src          —— 前端（@clawdao/web）
//   CORE_SRC     = packages/clawdao/src      —— 核心主程序（@clawdao/clawdao）
//   RUST_SRC     = apps/desktop/src-tauri/src —— Tauri 壳
//   ⇒ 「同一份门禁覆盖三处代码」；以前核心在 `resources/embedded/` 下、门禁只扫
//     `apps/desktop/src`，所以 launcher.ts(2194) / pi-runtime.ts(4023) 一直没人管。
const SCAN_ROOTS = [FRONTEND_SRC, CORE_SRC, RUST_SRC]

for (const root of SCAN_ROOTS) {
  for await (const file of walk(root)) {
    const rel = repoRel(file)
    const kind = classify(file)
    if (!kind) continue

    const exemptReason = isExempt(rel)
    const inlineExempt = await hasInlineExempt(file)
    if (exemptReason || inlineExempt) continue

    const lines = (await readFile(file, 'utf8')).split('\n').length
    const t = THRESHOLDS[kind]
    if (lines > t.hard) {
      violations.push({ file: rel, lines, kind, threshold: t.hard })
    } else if (lines > t.soft) {
      warnings.push({ file: rel, lines, kind, threshold: t.soft })
    }
  }
}

// ── 清单对账先于「结论」输出：僵尸条目本身就是闸门失真 ────────────────────
const exemptProblems = await auditExemptList()
if (exemptProblems.length) {
  console.error(`\n❌ ${EXEMPT_LIST_FILE} 里有 ${exemptProblems.length} 条豁免已经不需要了：`)
  for (const p of exemptProblems) {
    console.error(`   ${p.rel} —— ${p.why}`)
    console.error(`      （登记的理由：${p.reason}）`)
  }
  console.error('\n修法：删掉上面这几行。一个不再需要的豁免是谎话，'
    + '而能养僵尸的清单会越写越长、越写越没人信。')
  process.exit(1)
}

if (warnings.length) {
  console.warn(`⚠️  ${warnings.length} file(s) exceed soft threshold:`)
  for (const w of warnings) {
    console.warn(`   ${w.file} (${w.lines} > ${w.threshold}, ${w.kind})`)
  }
}

if (Object.keys(EXEMPT_LIST).length) {
  console.log(`ℹ️  已按 .file-length-exempt 豁免 ${Object.keys(EXEMPT_LIST).length} 个既有超长文件`
    + '（每条都带理由，且已逐条核对「当下仍然超阈值」）。')
}

if (violations.length) {
  console.error(`\n❌ ${violations.length} file(s) exceed hard threshold:`)
  for (const v of violations) {
    console.error(`   ${v.file} (${v.lines} > ${v.threshold}, ${v.kind})`)
  }
  console.error(`\nFix: split the file, or add it to .file-length-exempt with a reason.`)
  process.exit(1)
}

console.log('✅ All files within length thresholds.')
