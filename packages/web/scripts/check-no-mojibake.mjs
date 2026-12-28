#!/usr/bin/env node
/**
 * 乱码（U+FFFD REPLACEMENT CHARACTER）检查。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * 起因是 plan 065 Δ292 的一次实测：**同一个刀里出现了 3 处 U+FFFD**
 *   · plan 正文「结构性重构」→ 「结构 + 两个 U+FFFD + 重构」（**一个汉字被压成两个替换符**）
 *   · `.file-length-exempt`「代码从来不读它」→ 「代码从来 + 两个 U+FFFD + 读它」
 * ⚠️ 本 docstring **不嵌入真的 U+FFFD 字符**：举例时原样粘贴过一次，
 *   而这个脚本当场把自己那两行也报了出来 —— 一次很好的自证。
 *   · 一个测试文件里的中文注释同样被压掉一个字
 * 而 plan 文档**一直**有 U+FFFD=0 的量具（`/tmp/d240-plan-check.js` 第 2 项），
 * 源码侧**一条闸门都没有** ⇒ 量具的作用范围被默认为「全仓」，
 * 实际只覆盖一个文件。
 *
 * U+FFFD 的成因是「一个汉字被压成 2 个替换符」—— 典型是复制粘贴时
 * 编码被转了一道（UTF-8 → GBK → UTF-8）。它在编辑器里**能看见**，
 * 但在 diff / grep / 代码评审里常常被当成两个普通字符滑过去；
 * 更糟的是它出现在**中文注释与文档字符串**里，而那正是「命名与布局要规范」
 * 最在意的地方。
 *
 * ── ⭐⭐ Δ299 扩了两处，都是实测出来的漏检 ────────────────────────────────
 *
 * ① **不查控制字符**，只查 U+FFFD ⇒ plan 里一个 **NUL（U+0000）** 与一个
 *    **退格（U+0008）** 长期无人发现。它们的危害比 U+FFFD **更大**：
 *      · U+0000 让整个文件对 `grep` / `rg` 变成**二进制** ——
 *        本刀查这张表时就被它挡了一次（工具直接拒绝打印上下文），
 *        而本 plan 历来的审计**全靠 grep**；
 *      · 那个 U+0008 原本该是 `\b`（词边界）——
 *        **shell 双引号里的 `\b` 被 `echo -e` 吃成了退格符**。
 *    成因同 U+FFFD（写长文本时经过了一层不该经过的转义），
 *    但**症状更隐蔽**：U+FFFD 在编辑器里看得见，U+0000 只在工具拒绝时才暴露。
 *
 * ② **不扫 `docs/`**，只扫 `apps/desktop/{src,scripts}` ⇒ 上面两个都在
 *    仓根的 `docs/plans/…` 里，**一条闸门都碰不到**。
 *    ⚠️ Δ292 当年的 docstring 写「plan 文档一直有 U+FFFD=0 的量具」——
 *    那个量具在 `/tmp/d240-plan-check.js`，**从未进仓**，而它**也只查 U+FFFD**。
 *
 * ── 判定口径 ──────────────────────────────────────────────────────────────
 *   - 扫 `src/**`、`scripts/**`（本包）与 `docs/**`（仓根）的文本文件
 *     （`ts/tsx/js/mjs/cjs/json/md/yml/yaml`）。
 *   - 命中 **U+FFFD** 或 **C0 控制字符**（`\t \n \r` 除外）即 `EXIT=1`，
 *     并打印 `文件:行:列` 与上下文（要能直接跳过去看）。
 *   - ⚠️ 故意**不扫** `node_modules` / `dist` / 锁文件 / 图片与二进制。
 *
 * 退出码：0 = 干净；1 = 有乱码或控制字符。
 */
import { readFile, readdir } from 'node:fs/promises'
import { join, relative, extname, resolve, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

// ⚠️ 必须走 fileURLToPath，不能用 `new URL(...).pathname`（2026-10-14 修）：
//   file URL 的 pathname 在 Windows 上是 `/C:/repo/apps/desktop/`（带前导
//   斜杠、正斜杠分隔），join 之后得到 `\C:/repo/apps/desktop/src` ——
//   readdir 抛错，脚本在「扫描目录不存在」这一行直接 exit 1。于是
//   `yarn lint` 在 Windows 上恒失败，而这个仓恰好就在 Windows 上打包。
//   fileURLToPath 才产出原生的 `C:\repo\apps\desktop`。
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
// ⭐ Δ299：**仓根**。`REPO_ROOT` 是 `apps/desktop/`，而 plan 文档在仓根的
//   `docs/plans/…` —— 只扫 `REPO_ROOT/{src,scripts}` 时那两个控制字符
//   （NUL / 退格）一条都碰不到。
const MONOREPO_ROOT = resolve(REPO_ROOT, '..', '..')
// ⭐ 可用 `MOJIBAKE_SCAN_DIRS`（按 `path.delimiter` 分隔，覆盖默认目录）—— 与
//   `FILE_LENGTH_EXEMPT_FILE` 同一个道理：**测试性接缝**。
//   没有它，「能不能抓到乱码」这件事就只能靠人手动改源码去验 ——
//   而谁也不会为了测一次闸门去真的把源码写坏。
// ⚠️ 2026-10-14 修：原来硬写 `split(':')`。POSIX 上 `:` 是列表分隔符，
//   但 Windows 的**盘符**也是 `:`（`C:\Users\…`）⇒ 临时目录
//   `C:\Users\devuser\AppData\Local\Temp\d292-moji-x` 被撕成
//   `['C', '\Users\…\d292-moji-x']` ⇒ `resolve('C')` 落成不存在的
//   `<cwd>\C`，readdir 抛错 ⇒ **连干净目录都判成红**（实测 exit 1）。
//   `delimiter` 由平台自己回答（`:` posix / `;` win32）。
const SRC_DIRS = process.env.MOJIBAKE_SCAN_DIRS
  ? process.env.MOJIBAKE_SCAN_DIRS.split(delimiter).filter(Boolean).map((d) => resolve(d))
  : [
      join(REPO_ROOT, 'src'),
      join(REPO_ROOT, 'scripts'),
      join(MONOREPO_ROOT, 'docs'),
      // ⭐⭐ v1.0.33 扩面 —— **实测依据**：2026-10-23 全仓扫出来的 8 处既有乱码里，
      //   **6 处在这三个目录**（`packages/clawdao/src` 4 处、`src-tauri/src` 1 处、
      //   仓根 `scripts/` 1 处）⇒ 原扫描范围**根本碰不到它们**。
      //   ⇒ 与其「量具只覆盖一部分还让人以为覆盖全仓」，不如把范围补齐。
      join(MONOREPO_ROOT, 'packages', 'clawdao', 'src'),
      join(MONOREPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src'),
      join(MONOREPO_ROOT, 'scripts'),
    ]
// ⭐ v1.0.33：仓根那几个**单文件**也要扫 —— walker 只走目录 ⇒ 根文件天然漏。
const ROOT_FILES = ['AGENTS.md', 'CHANGELOG.md', 'README.md'].map((f) => join(MONOREPO_ROOT, f))
const EXTS = new Set([ '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml' ])
const SKIP_DIRS = new Set([ 'node_modules', 'dist', 'target', '.next', '.git', 'coverage' ])
const BAD = '\ufffd'

// ⭐ Δ299：C0 控制字符。`\t`(9) `\n`(10) `\r`(13) 是**正常**的，其余一律算脏。
//   本刀实测到的两处成因：markdown 表格里的字面 `|` 落成 **NUL**，
//   以及 shell 双引号里的 `\b` 被 `echo -e` 吃成 **U+0008 退格**。
//   ⭐ NUL 的危害比 U+FFFD 更大：它让整个文件对 `grep` / `rg` 变成**二进制**，
//     工具会直接拒绝打印上下文 —— 而本 plan 历来的审计**全靠 grep**。
//   ⚠️ 这个正则与 `kindsOf` 的判断必须同口径（`\t\n\r` 除外）；
//     两者分家时「预筛漏了」会让 `kindsOf` 根本没机会报出来。
// ⭐⭐ **U+001B（ESC）豁免**（v1.0.23 扩面时实测到的误报类）：
//   扫描范围扩到仓根 `scripts/` 后，`scripts/check-toolchain.mjs` 里的
//   **ANSI 彩色输出转义**（`\u001b[33m` 之类）被判成控制字符 ⇒ 误报。
//   ⇒ ESC 是 **ANSI 转义序列的引导符**，在 CLI 工具里是**正常输出**，
//     且它**不会**让文件变成二进制（不像 NUL）⇒ 豁免。
//   ⚠️ 豁免的是 **ESC 本身**；它后面的 `[33m` 是普通可打印字符 ⇒ 不受影响。
const ALLOWED_CONTROLS = new Set([9, 10, 13, 27])
const isControl = (ch) => {
  const c = ch.codePointAt(0)
  return c < 0x20 && !ALLOWED_CONTROLS.has(c)
}
const CONTROL_ANY = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/
/** 同一行里的脏字符种类（去重后拼起来，报错时一眼看出是哪类）。 */
function kindsOf(line) {
  const out = new Set()
  for (const ch of line) {
    if (ch === BAD) out.add('U+FFFD')
    else if (isControl(ch)) out.add('U+' + ch.codePointAt(0).toString(16).padStart(4, '0').toUpperCase())
  }
  return [...out].join('/')
}
/** 第一个脏字符的列号（1 起）。 */
function firstBadCol(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === BAD || isControl(line[i])) return i + 1
  }
  return 1
}

async function* walk(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue
      yield* walk(full)
    } else if (e.isFile() && EXTS.has(extname(e.name))) {
      yield full
    }
  }
}

const hits = []
let scanned = 0
/**
 * 扫一个文件 ⇒ 命中就记进 `hits`。
 * ⭐ 抽出来是因为「目录」与「根文件」两条路径要用同一套判定（否则两条会分家）。
 */
async function scanFile(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return
  }
  scanned++
  if (!text.includes(BAD) && !CONTROL_ANY.test(text)) return
  // ⚠️ 用 `MOJIBAKE_SCAN_DIRS` 自测时扫描目录可能在仓外，
  //   `relative()` 会吐出一长串 `../` —— 那种路径没法直接点开。
  //   ⇒ 不在仓内就显示绝对路径。
  const rel = relative(MONOREPO_ROOT, file)
  const where = rel.startsWith('..') ? file : rel
  // ⭐ 按**字符**而不是字节定位：U+FFFD 是 3 字节的 UTF-8，
  //   按字节算列号会指到错的地方。
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const kind = kindsOf(line)
    if (!kind) return
    hits.push({ where, line: i + 1, col: firstBadCol(line), kind, text: line.trim().slice(0, 120) })
  })
}

// ⚠️ 扫描目录不存在时**必须响亮**：`walk` 对 readdir 失败是静默 return 的，
//   于是「配了个不存在的目录」与「扫过了、干净」在输出里逐字相同。
//   ⇒ 先自己探一次，把「没扫到东西」和「扫过是干净的」区分开（Δ291 同课）。
for (const dir of SRC_DIRS) {
  try {
    await readdir(dir)
  } catch {
    console.error(`❌ 扫描目录不存在：${dir} —— 这一轮等于没扫，不能报「干净」`)
    process.exit(1)
  }
  for await (const file of walk(dir)) {
    await scanFile(file)
  }
}

// ⭐ 仓根的单文件（AGENTS.md / CHANGELOG.md / README.md）—— 不在目录里 ⇒ 单独扫。
for (const file of ROOT_FILES) {
  try {
    await readFile(file)
  } catch {
    console.error(`❌ 根文件不存在：${file} —— 这一轮等于没扫，不能报「干净」`)
    process.exit(1)
  }
  await scanFile(file)
}

if (hits.length) {
  console.error(`\n❌ ${hits.length} 处乱码 / 控制字符（U+FFFD 或 C0）——多半是写长文本时经过了一层不该经过的转义：`)
  for (const h of hits) {
    console.error(`   ${h.where}:${h.line}:${h.col}  [${h.kind}]`)
    console.error(`      ${h.text}`)
  }
  console.error('\n修法：把那几行删掉重打（不要经过 shell 转义），或用编辑器的「以 UTF-8 重新解码」修复。')
  console.error('⚠️ markdown 表格里的字面 `|` 要写成 `\\|`，否则会被当成单元格分隔。')
  process.exit(1)
}

console.log(`✅ No mojibake (U+FFFD) / C0 control chars in ${SRC_DIRS.length} dirs (${scanned} files).`)
