#!/usr/bin/env node
/**
 * `release/<version>/` 各版本目录的**一致性告警**。
 *
 * ── 它要防的是什么 ────────────────────────────────────────────────────────
 * 真实事故（v1.0.27）：某次打包探针在 `release/<版本>/` 里留下了一个
 * `*_aarch64_*.msi`，随后的正式产物是 `*_x64-setup.exe`。两个文件**并排躺着**，
 * 谁也不会多看一眼，直到有人把 MSI 当成交付物发出去。
 * 本轮（fix-07）又见到同一形态的残留：`release/1.0.32/` 里躺着
 * `ClawDao_1.0.32_arm64_zh-CN.msi`（探针产物）与 `latest-windows.json`，
 * 而 json 指向的 `ClawDao_1.0.32_arm64-setup.exe` 本地根本不存在。
 *
 * ── ⭐⭐ 为什么**只告警、绝不阻断** ───────────────────────────────────────
 * **同一个版本目录里有多个产物是完全正常的** —— macOS 一次构建就会同时产出
 * `.app`、`.dmg`、`aarch64` 与 `x86_64`（甚至 universal）多份；
 * Windows 上 `.exe` + `.msi` + `.sig` + `latest-*.json` 并存也是常态。
 * ⇒「产物不止一个」**不是**缺陷，任何据此退出的检查都是错的。
 *   本脚本**恒以 0 退出**，把判断权交回给人；只有人确认「这确实是残留」时才删。
 *   （早先想做成「同版本多个产物就红」，那会把正常的 macOS 多输出判成事故 ——
 *     这是设计错误，不是阈值问题。）
 *
 * ── 告警口径：**只报「矛盾」，不报「多」 ────────────────────────────────────
 * | 编号 | 告警 | 为什么它一定是问题 |
 * |---|---|---|
 * | W1 | 文件名里的版本 ≠ 所在目录名 | 同一个目录里混了两个版本的产物 |
 * | W2 | `latest-*.json` 的 `version` 字段 ≠ 目录名 | 元数据指向别的版本 |
 * | W3 | `latest-*.json` 的 url 指向的文件在本地**不存在** | 要么本地被清理了（正常），要么元数据是空的（要查）—— 分不清，所以只提示 |
 * | W4 | 目录里有**不同架构**的安装包，且时间落差 > 24h | 一轮探针与一轮正式构建混在一起（v1.0.27 那一类） |
 * | W5 | 目录里有 `.msi` 而没有 `.exe` | MSI 多半是探针/中间产物，不会单独发布 |
 * | W6 | 版本目录名不是 `X.Y.Z` 形态 | 大概是手滑建出来的目录 |
 * | W7 | 多个 `latest-*.json` 内容完全一致 | 不影响发布，但值得去重（info 级） |
 *
 * ── 为什么**适用于每个版本目录**而不是钉某个版本 ────────────────────────────
 * 用户明确纠正过这一点：单独处理某一个版本在逻辑上不成立 —— 残留可以发生在
 * **任何**一次构建的**任何**一个版本目录里。所以这里是「遍历 release 下每个版本目录」，
 * 加 `--version <v>` 只是为了**缩小输出**，不改变规则。
 *
 * ⚠️ 写这段注释时踩过一个很便宜的坑：上面原本写的是带斜杠星号的 release 目录 glob，
 *   而反引号里的那两个字符（斜杠 + 星号）会**提前闭合块注释**，后面正文被当成代码
 *   解析 —— 报出来的是 `SyntaxError: Invalid left-hand side expression in postfix
 *   operation`，与「你写了什么」毫无关系。注释里要提 glob，就把星号拆开写。
 *
 * 用法：
 *   node scripts/check-release-artifacts.mjs               # 扫全部版本
 *   node scripts/check-release-artifacts.mjs --version 1.0.32
 *   node scripts/check-release-artifacts.mjs --json        # 机器可读
 *   node scripts/check-release-artifacts.mjs --hours 48    # 调 W4 的时间落差阈值
 *   node scripts/check-release-artifacts.mjs --root <dir>  # 换一棵 release 树（测试接缝）
 *
 * 退出码：**恒为 0**（见上「只告警不阻断」）。`--json` 时也是。
 */
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
// ⭐ `RELEASE_DIR` 可被 `--root` 覆盖 —— **测试性接缝**，与本仓既有的
//   `MOJIBAKE_SCAN_DIRS` / `FILE_LENGTH_EXEMPT_FILE` 同一套理由：
//   「造得出一个假的被测对象」才能验判据；拿真 `release/` 去验，就得先往里
//   塞假文件，那等于为了让测试变绿而污染交付物目录。
let RELEASE_DIR = join(REPO_ROOT, 'release')

// ── 参数 ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const jsonOut = argv.includes('--json')
const onlyVersion = argv.includes('--version') ? argv[argv.indexOf('--version') + 1] : null
const hoursIdx = argv.indexOf('--hours')
const STALE_HOURS = hoursIdx >= 0 ? Number(argv[hoursIdx + 1]) : 24
const rootIdx = argv.indexOf('--root')
// ⚠️ 必须用 `resolve` 而不是 `join`：`join(ROOT, 'C:\\Users\\…\\Temp\\x')` 在 Windows 上
//   得到的是 `C:\repo\C:\Users\…`（join 只做拼接，不认绝对路径）⇒ 目录不存在 ⇒
//   静默扫不到任何东西 ⇒ 判据变成恒真的空断言。
if (rootIdx >= 0) RELEASE_DIR = resolve(REPO_ROOT, argv[rootIdx + 1])

/** 产物格式：把 `.exe.sig` / `.blockmap` 归到它所属的安装包上。 */
function formatOf(name) {
  const base = name.replace(/\.(sig|blockmap|zsync)$/i, '')
  const m = base.match(/\.(msi|exe|dmg|zip|tar\.gz|AppImage|deb|rpm|pkg)$/i)
  return m ? m[1].toLowerCase() : null
}
/** `.sig` / `.blockmap` 这类附属文件不算独立产物。 */
function isArtifact(name) {
  return !/\.(sig|blockmap|zsync)$/i.test(name) && formatOf(name) !== null
}
/** 从文件名里认架构；认不出返回 null（**不猜**）。 */
function archOf(name) {
  const m = name.toLowerCase().match(/(aarch64|arm64|x86_64|x64|i686|universal)/)
  return m ? m[1] : null
}
/** 从文件名里认版本；认不出返回 null。 */
function versionOf(name) {
  const m = name.match(/(\d+\.\d+\.\d+)/)
  return m ? m[1] : null
}

const findings = []
/** @param {'warn'|'info'} level */
function add(level, dir, code, msg, detail) {
  findings.push({ level, dir, code, msg, detail })
}

// ══════════════════════════════════════════════════════════════════════════
// 单个版本目录
// ══════════════════════════════════════════════════════════════════════════
function checkVersionDir(dirName) {
  const abs = join(RELEASE_DIR, dirName)
  const entries = readdirSync(abs).map((n) => {
    const p = join(abs, n)
    const st = statSync(p)
    return { name: n, mtime: st.mtime, size: st.size }
  })
  const files = entries.filter((e) => !statSync(join(abs, e.name)).isDirectory())

  // W6 目录名形态
  if (!/^\d+\.\d+\.\d+$/.test(dirName)) {
    add('warn', dirName, 'W6',
      `版本目录名不是 X.Y.Z 形态：「${dirName}」`,
      '多半是手滑建出来的目录。确认后删掉，或改名成正确的版本号。')
  }

  // W1 文件名里的版本 ≠ 目录名
  for (const f of files) {
    const v = versionOf(f.name)
    if (v && v !== dirName) {
      add('warn', dirName, 'W1',
        `${f.name} 的版本号是 ${v}，却在 release/${dirName}/ 里`,
        `同一个目录混进了另一个版本的产物。确认它不是残留后删掉。`)
    }
  }

  // W4 同一版本目录里混装了**不同架构**的安装包，且时间落差大
  //
  // ⚠️ 为什么按**架构**分组而不是按扩展名（第一版的错法）：
  //   v1.0.27 事故是「aarch64 的 **MSI** 残留」混在「x64 的 **exe**」旁边 ——
  //   两者扩展名**本来就不同**，按格式分组的话每组里只有一件东西，判据恒不触发，
  //   而真事故恰好落在它的盲区里（实测：正例跑出来 findings 为空）。
  //   ⇒ 文件名里能读到的「是不是同一个平台的产物」只有架构，所以按架构分组。
  const artifacts = files.filter((f) => isArtifact(f.name) && archOf(f.name))
  const archSet = new Set(artifacts.map((f) => archOf(f.name)))
  if (archSet.size >= 2) {
    const sorted = [...artifacts].sort((a, b) => a.mtime - b.mtime)
    const oldest = sorted[0]
    const newest = sorted[sorted.length - 1]
    const gapH = (newest.mtime - oldest.mtime) / 3_600_000
    if (gapH >= STALE_HOURS) {
      add('warn', dirName, 'W4',
        `目录里有 ${archSet.size} 种架构的安装包（${[...archSet].join(' / ')}），`
        + `且最老与最新相差 ${gapH.toFixed(1)} 小时（阈值 ${STALE_HOURS}h）`,
        `最老的是 ${oldest.name}（${oldest.mtime.toISOString().slice(0, 16)}），`
        + `最新的是 ${newest.name}（${newest.mtime.toISOString().slice(0, 16)}）。`
        + '\n这正是 v1.0.27「aarch64 MSI 残留混在 x64 正式包旁边」那一类：'
        + '**并排躺着不会有人多看一眼**。'
        + '\n⚠️ 多架构本身正常（macOS 一次构建就有多份），可疑的是「架构不同 + 时间落差大」。'
        + '\n确认后删掉残留即可；本脚本不会替你删。')
    }
  }

  // W5 孤立格式：.msi 与 .exe 只有一个
  //
  // ⚠️ 只对 **Windows 的两种安装包** 生效。**不要**把 (.dmg, .app) 也列进来：
  //   `.app` 在 macOS 上是个**目录**，而本脚本只列文件 ⇒ 那个条件永远不满足
  //   ⇒ 每一次正常的 macOS 发布都会报「有 .dmg 没有 .app」。
  //   （第一版就犯了这个错，被 releaseArtifactsWarn.test.ts 的 ③ 当场打出来。）
  const formats = new Set(files.filter((f) => isArtifact(f.name)).map((f) => formatOf(f.name)))
  for (const pair of [['msi', 'exe']]) {
    const [a, b] = pair
    if (formats.has(a) && !formats.has(b)) {
      const list = files.filter((f) => formatOf(f.name) === a).map((f) => f.name).join('、')
      add('warn', dirName, 'W5',
        `目录里有 .${a} 却没有 .${b}：${list}`,
        `.${a} 单独存在通常是探针/中间产物，不会作为正式交付物发布。`
        + '\n确认它不是要发的东西之后删掉。')
    }
  }

  // W2 / W3 / W7 更新元数据
  const manifests = files.filter((f) => /^latest-.*\.json$/.test(f.name))
  const manifestBodies = new Map()
  for (const m of manifests) {
    const raw = readFileSync(join(abs, m.name), 'utf8')
    manifestBodies.set(m.name, raw)
    let doc
    try {
      doc = JSON.parse(raw)
    } catch {
      add('warn', dirName, 'W2', `${m.name} 不是合法 JSON`, '更新元数据坏了，发出去会 404。')
      continue
    }
    if (doc.version && doc.version !== dirName) {
      add('warn', dirName, 'W2',
        `${m.name} 里的 version 是 ${doc.version}，目录是 ${dirName}`,
        '元数据指向的是另一个版本。发布前先查清楚。')
    }
    for (const [platform, info] of Object.entries(doc.platforms ?? {})) {
      const url = info?.url ?? ''
      const file = url.split('/').pop()
      if (file && !existsSync(join(abs, file))) {
        add('info', dirName, 'W3',
          `${m.name} 的 ${platform} 指向 ${file}，本地目录里没有这个文件`,
          '发布后清理本地安装包是**正常**的，所以这条只是提示、不是判定。'
          + '\n真正要查的是另一种情况：元数据已生成、但那次构建根本没产出这个文件。')
      }
    }
  }
  // W7 内容重复
  const seen = new Map()
  for (const [name, raw] of manifestBodies) {
    if (seen.has(raw)) {
      add('info', dirName, 'W7', `${name} 与 ${seen.get(raw)} 内容完全相同`,
        '不影响发布，只是重复维护两份；确认没有平台差异后可以删掉一份。')
    } else {
      seen.set(raw, name)
    }
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 入口
// ══════════════════════════════════════════════════════════════════════════
if (!existsSync(RELEASE_DIR)) {
  const msg = 'ℹ️  没有 release/ 目录（还没构建过）—— 本次无事可查。'
  if (jsonOut) console.log(JSON.stringify({ findings: [] }, null, 2))
  else console.log(msg)
  process.exit(0)     // ⚠️ 恒 0：本脚本只告警，不阻断（见文件头）
}

const dirs = readdirSync(RELEASE_DIR)
  .filter((n) => statSync(join(RELEASE_DIR, n)).isDirectory())
  .filter((n) => !onlyVersion || n === onlyVersion)
  .sort()

for (const d of dirs) checkVersionDir(d)

if (jsonOut) {
  console.log(JSON.stringify({ scanned: dirs, findings }, null, 2))
  process.exit(0)
}

const warns = findings.filter((f) => f.level === 'warn')
const infos = findings.filter((f) => f.level === 'info')

if (!findings.length) {
  console.log(`✅ release/ 下 ${dirs.length} 个版本目录没有发现矛盾`
    + `（本次扫描：${dirs.join('、') || '（无）'}）。`)
  console.log('   提醒：**多个产物本身不是问题**（macOS 一次构建就有 .app/.dmg/多架构），')
  console.log('   本脚本只对「架构不同 + 时间落差」「版本号矛盾」「指向空气」开口子。')
} else {
  if (warns.length) {
    console.error(`\n⚠️  release/ 一致性告警（${warns.length} 条，需要人确认）\n`)
    for (const f of warns) {
      console.error(`  [${f.code}] release/${f.dir}/ — ${f.msg}`)
      for (const line of String(f.detail).split('\n')) console.error(`        ${line}`)
      console.error('')
    }
  }
  if (infos.length) {
    console.log(`ℹ️  ${infos.length} 条提示（一般无需处理）\n`)
    for (const f of infos) {
      console.log(`  [${f.code}] release/${f.dir}/ — ${f.msg}`)
      for (const line of String(f.detail).split('\n')) console.log(`        ${line}`)
      console.log('')
    }
  }
}

console.log(`（扫描了 ${dirs.length} 个版本目录：${dirs.join('、') || '（无）'}）`)
console.log('本脚本**只告警、不阻断**：不会删除任何东西，也不会让构建失败。')
process.exit(0)     // ⚠️ 恒 0 —— 见文件头「为什么只告警、绝不阻断」