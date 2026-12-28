/**
 * plan 065 Δ196 —— **证据表的出处必须真的指着那个码。**
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `gatewayErrorWireShape.test.ts` 的 `REAL` 表是整个跨面错误契约的**证据底座**：
 * 每条都声称「这是 ddn-hub 真的会发出来的报文形状」，并给出 `at: '文件:行号'`。
 *
 * 但**行号会漂移**：服务端每加一行注释，全表就偏一位，而没有任何东西会红。
 * Δ196 实测（逐行核对服务端真实文件）：**15 条里有 8 条**的 `at` 指向的是
 * **注释行或空行**，与它声称的码无关。
 *
 * ⭐⭐ 最刺眼的一条是 `allowlist_disabled`：它标的
 * `controller/ai/openaiCompat.js:495` 实际是一段**关于限流的注释**，
 * 而该码在 `app/` 全域**出现 0 次** —— 它只以 `{ allowed: true, reason }`（放行）产出，
 * 服务端**永远发不出来**（该行已删除，见 `allowReasonIsNotErrorCode.test.ts`）。
 *
 * ⇒ 一张「证据表」如果出处不可核验，它提供的**不是证据，是装饰**。
 *
 * ── 本守卫的判据 ────────────────────────────────────────────────────
 * 每条 `at` 指向的那一行，必须含有**该码字面量**或**该文案的可辨识前缀**。
 * ⭐ 两个都允许，因为出处可以合理地指向：
 *   - 码字面量所在行（`this._fail(401, 'invalid_api_key', …)`）
 *   - 文案所在行（如 `RATE_LIMITED: { code: 429, defaultMsg: '请求过于频繁…' }`）
 *   - **设置 message 的那一行**（`model_not_in_allowlist` 在 controller 里没有字面量，
 *     走 `error.code = allowed.reason` 运行时值）
 *
 * ⚠️ 本守卫**故意是严格的**：服务端一改，它就红。这是它的职责 ——
 * 一条出处错了的证据，比没有出处更危险。失败消息会告诉你怎么修。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { probeDdnHubFile, crossRepoUnavailable } from '../../../test-utils/ddnHubRoot'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../../..')       // apps/desktop
const REPO = path.resolve(__dirname, '../../../../../..')  // clawdao 仓根
// ⚠️ Δ291：同上 —— 本文件此前是 `return` 静默通过，Δ285 的变异 M-b
//   （`DDN_HUB_ROOT=/tmp/不存在` 仍报 2 passed）量的就是它，但当时只记了账、没改。
const APP_PROBE = probeDdnHubFile(ROOT, 'server/app')
const APP = APP_PROBE.abs
const crossRepo = it.skipIf(crossRepoUnavailable(ROOT, 'server/app'))
const TABLE = path.join(ROOT, 'src/services/llm/__tests__/gatewayErrorWireShape.test.ts')

type Row = { code: string; status: number; message: string; at: string }

/** 取 `REAL` 数组。⚠️ **必须先剥注释** —— Δ196 第一版忘了，报文表顶部的
 *  说明注释里就写着码字面量与行号，会被当成数据行提取出来。 */
function realRows(): Row[] {
  const src = readFileSync(TABLE, 'utf-8')
  const at = src.indexOf('const REAL')
  if (at < 0) return []
  const open = src.indexOf('[', at)
  const close = src.indexOf('\n]', open)
  if (open < 0 || close < 0) return []
  const slice = src
    .slice(open + 1, close)
    .replace(/\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length))
    .replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length))
  const out: Row[] = []
  for (const m of slice.matchAll(
    /\{\s*code:\s*'([a-z_]+)'\s*,\s*status:\s*(\d+)\s*,\s*message:\s*'([^']*)'\s*,\s*at:\s*'([^']+)'/g,
  )) {
    out.push({ code: m[ 1 ]!, status: Number(m[ 2 ]), message: m[ 3 ]!, at: m[ 4 ]! })
  }
  return out
}

/** 从 `at`（可能是 `a.js:12 → b.js:34` 这种复合写法）取第一段。 */
function anchorOf(at: string): { file: string; line: number } | null {
  const first = at.split('→')[ 0 ]!.trim()
  const m = first.match(/^(.+):(\d+)/)
  if (!m) return null
  return { file: m[ 1 ]!, line: Number(m[ 2 ]) }
}

/** 文案的可辨识前缀：去掉模板占位与括注，取前 8 个实字符。 */
function msgKey(message: string): string {
  return message
    .replace(/\\?\$\{[^}]*\}/g, '')
    .replace(/[（(].*$/, '')
    .trim()
    .slice(0, 8)
    // ⚠️ 截断后必须去掉尾部标点：第一版取前 8 字把「网关已暂停服务，」切在逗号上，
    //   而服务端那行是「网关已暂停服务」⇒ 明明同一句话却被判成对不上。
    .replace(/[\s，,。.、：:；;！!？?]+$/, '')
}

describe('Δ196 报文形状表的出处必须真的指着那个码', () => {
  crossRepo('⚠️ 防空抽：表解析到了足够多的行 且 两种匹配路径都被证明有效', () => {
    expect(APP_PROBE.available, APP_PROBE.reason).toBe(true)
    const rows = realRows()
    expect(rows.length, '从报文表里没解析出任何数据行 ⇒ 提取正则已失配').toBeGreaterThan(10)

    if (!existsSync(APP)) {
      console.warn(`[Δ196] 跳过：读不到 ddn-hub ${APP}。设置 DDN_HUB_ROOT 后重跑。`)
      return
    }
    let byCode = 0
    let byMessage = 0
    for (const r of rows) {
      const a = anchorOf(r.at)
      if (!a) continue
      const f = path.join(APP, a.file)
      if (!existsSync(f)) continue
      const line = readFileSync(f, 'utf-8').split('\n')[ a.line - 1 ] ?? ''
      if (line.includes(r.code)) byCode++
      else {
        const k = msgKey(r.message)
        if (k.length >= 4 && line.includes(k)) byMessage++
      }
    }
    // ⭐ 两条路径都要有命中，否则本守卫可能退化成一侧失配
    expect(byCode, '没有任何一行是靠「码字面量」命中的 ⇒ 判据可能已失配')
      .toBeGreaterThan(0)
    expect(byMessage, '没有任何一行是靠「文案前缀」命中的 ⇒ 判据可能已失配')
      .toBeGreaterThan(0)
  })

  crossRepo('⭐⭐⭐ 每条的出处行必须含该码或该文案（防行号漂移）', () => {
    const rows = realRows()
    const broken: string[] = []
    for (const r of rows) {
      const a = anchorOf(r.at)
      if (!a) { broken.push(`${r.code}：出处格式解析不了（${r.at}）`); continue }
      const f = path.join(APP, a.file)
      if (!existsSync(f)) { broken.push(`${r.code}：出处文件不存在（${a.file}）`); continue }
      const line = readFileSync(f, 'utf-8').split('\n')[ a.line - 1 ] ?? ''
      const k = msgKey(r.message)
      const ok = line.includes(r.code) || (k.length >= 4 && line.includes(k))
      if (!ok) {
        broken.push(
          `${r.code} → ${r.at}\n`
          + `      该行实际是：${JSON.stringify(line.trim().slice(0, 72))}`,
        )
      }
    }
    expect(
      broken,
      '⚠️ 以下条目的出处行**不含**它声称的码或文案 —— 行号漂移了。\n'
      + '      这张表是跨面错误契约的**证据底座**，出处一错，证据就成了摆设。\n'
      + '      修法：在 ddn-hub 里 grep 该码，把 `at` 更新到真实行。\n'
      + '      ⭐ 若 grep **整个 app/ 目录都找不到这个码**，那不是行号问题 ——\n'
      + '      是这条报文根本发不出来，应当**整行删除**\n'
      + '      （判据见 `allowReasonIsNotErrorCode.test.ts`）。\n'
      + broken.map(b => '      • ' + b).join('\n'),
    ).toEqual([])
  })
})
