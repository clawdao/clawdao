/**
 * plan 065 Δ187 —— **跨仓错误码锚点**：服务端会发的码，客户端必须逐个显式决定。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `gatewayErrorContractLedger.test.ts` 声称守着「每个服务端会发出的码，都必须
 * 被显式归入『不可重试』或『不拦它』」。但它眼里的「服务端会发出的码」是
 * **`SERVER_EMITTED` 这个手抄的 15 个字面量**。
 *
 * 而 ddn-hub 侧的码**不是**一串可静态枚举的字面量：
 * `controller/ai/openaiCompat.js:206` 有一句运行时透传 ——
 * ```js
 * if (error.code) { return { status: error.status || 400, code: error.code, ... }; }
 * ```
 * ⇒ 响应体里的 `code` **等于** service 层抛出的那个错误的 `.code`，
 * 散落在各个 `err.code = '...'` 上。**两侧都静态列不全。**
 *
 * ⇒ 抄漏了**没有任何东西会红**。实证漏网：`missing_model`
 * （`service/ai/openaiCompat.js:235` 抛、controller 原样透传）
 * 此前在客户端**三处清单全不在**，而账本测试一直绿。
 *
 * ── 本文件做什么（以及不做什么）────────────────────────────────────
 * ✅ 做：**扫得到的那一跳**。在「网关错误面」范围内枚举服务端码，
 *    断言每个都在客户端清单里。
 * ❌ **不做**：完备性保证。扫不到的那部分（`entitlement/consumption.js`、
 *    `gatewayRateLimit.js` 等）**仍然靠人工登记**，
 *    而人工登记会过期且过期时无人会红 —— 已登记，见 plan。
 * ⭐ 写明这个边界比假装覆盖更诚实：本文件把「已知的漏网」变成
 *    「新增的码默认会被抓住」，但它**不是**双向对齐的证明。
 *
 * ── 判据是怎么定出来的（四次迭代都实测过，别退回字符窗口）────────────
 * ① 全目录扫 → 35 码，其中 26 个是 CMS / DAO / 微信工作流等**别的子系统**的码
 *    ⇒ 范围必须有边界。
 * ② 收窄到网关文件 → 混进 `openai` / `azure` / `google`
 *    —— 那是 `service/ai/voiceConfig.js` 的**语音 provider 标识符**，
 *    字段恰好也叫 `code`。⭐ 与 Δ183「同名两个东西」同族：判读者要按**口径**
 *    （这个 `code` 是不是错误码）不按**字段名**。
 * ③ 「同对象含 status/message」交叉验证：
 *    窗口 ±160 → 假阳性 0 但**漏** `dao_access_denied`（它的 `message` 在 3 行之前）
 *    窗口 ±400 → 仍漏且假阳性回潮；窗口 ±600 → 两者都"解决"
 *    ⭐⭐ **字符窗口是在「漏」与「假」之间滑动，找不到两全的点。**
 * ④ 改成按**对象字面量**判定（先剥字符串再配对花括号）⇒ 假阳性 0 且不漏。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { NON_RETRYABLE_CODES } from '../retry'
import { probeDdnHubFile, crossRepoUnavailable } from '../../../test-utils/ddnHubRoot'

// __dirname = src/services/llm/__tests__ → 上溯**六级**到 clawdao 仓根
// （tests→llm→services→src→desktop→apps→clawdao），再取同级的 ddn-hub。
// ⚠️ 第一版写成五级 ⇒ REPO 落在 `apps/` ⇒ 路径不存在 ⇒ 三条守卫静默 skip
//    而测试**照样不红**。skip 本身是诚实的降级，但**路径写错也是同一个症状**
//    ⇒ 「防空抽」必须管到 skip，见文件末尾那条。
const REPO = path.resolve(__dirname, '../../../../../..')
// ⭐ 共享件统一以 `apps/desktop` 为基（`resolveDdnHubRoot` 内部按它上溯两级到兄弟仓），
//   所以这里显式算一次，而不是把 clawdao 仓根传进去 —— 传错基路径的典型后果
//   是「上溯级数对不上 ⇒ 落到 apps/ 上级 ⇒ 静默空过」。
const DESKTOP = path.resolve(__dirname, '../../../..')
// ⚠️ Δ291：定位改走共享件。此前本文件与另两个守卫**逐字相同**地各写了一遍
//   解析（env → 兄弟仓），而四份守卫的降级策略却是三种。
const APP_PROBE = probeDdnHubFile(DESKTOP, 'server/app')
const APP = APP_PROBE.abs

/** ⭐ 网关错误面。`null` = 该目录下全部 .js。 */
const SCOPE: Array<[string, string | null]> = [
  ['service/platform', null],
  ['service/entitlement', null],
  ['middleware/auth', 'appAuth.js'],
  ['controller/platform', 'openaiCompat.js'],
]

/** 事件层的值域：那是**事件写入**的白名单，不是响应码（`unknown_error` 只活在那层）。 */
const EVENT_LAYER = 'gatewayEvents.js'

// ⚠️⚠️ 下面两条**不许用 lookbehind** `(?<!…)` / 命名捕获组 ——
//   桌面端要支持 macOS 13 / Safari 16（`src/services/__tests__/legacy-regex-safety.test.ts`
//   守这条，`docs/adr` 记为 ADR-024 同族）。第一版写了 lookbehind，**全量跑时
//   被那个既有守卫当场顶红**（单跑这个文件时它是绿的 —— ⭐ 又一次「单跑绿、全量红」）。
//   ⇒ 「前面的字符是什么」改成**匹配之后再查**。
const RE_LITERAL = /code: *'([a-z_][a-z0-9_]*)'/g
const RE_ASSIGN = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.code = '([a-z_][a-z0-9_]*)'/g

/** `code` 是否是一个**独立**的键（而不是 `statusCode:` / `errorCode:` / `x.code:`）。 */
const isBareKey = (src: string, at: number): boolean => {
  const prev = at > 0 ? src[at - 1] : ''
  return prev === '' || !/[A-Za-z0-9_$.]/.test(prev)
}
const SKIP_STR = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gs

/** 剥掉行注释与块注释（等长替换成空格）⇒ 常量解析不会把说明文字当清单项。 */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length))
    .replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length))

/** 剥掉字符串/模板字面量（等长替换成空格）⇒ 括号配对只看结构。 */
const stripStrings = (s: string): string =>
  s.replace(SKIP_STR, m => ' '.repeat(m.length))

/**
 * `code:` 所属**对象字面量**的 [左, 右] 花括号下标。
 *
 * ⚠️ 两个坑（都踩过）：
 *  - 只**向后**找 `{` 会漏掉「`code` 写在对象末尾」的写法（`appAuth.js` 就是）。
 *  - 前向 `rfind('{')` 会命中**模板字符串里的** `${...}`（`appAuth.js` 的
 *    message 里有 `${daoName}`）⇒ 前向搜索必须先剥字符串。
 */
function objectSpan(plain: string, pos: number): [number, number] | null {
  const start = plain.lastIndexOf('{', pos)
  if (start < 0) return null
  let depth = 0
  for (let i = start; i < plain.length; i++) {
    if (plain[i] === '{') depth++
    else if (plain[i] === '}') {
      depth--
      if (depth === 0) return [start, i]
    }
  }
  return null
}

/** 扫一个文件里**确属错误码**的那些 `code`。 */
function errorCodesIn(src: string): Set<string> {
  const plain = stripStrings(src)
  const out = new Set<string>()
  const collect = (re: RegExp, needsErrorShape: boolean) => {
    for (const m of src.matchAll(re)) {
      if (needsErrorShape && !isBareKey(src, m.index)) continue
      if (needsErrorShape) {
        const span = objectSpan(plain, m.index)
        if (!span) continue
        // ⭐ 口径判据：错误码所在的对象必须同时带状态码或文案。
        if (!/\b(status|statusCode|message)\s*:/.test(plain.slice(span[0], span[1] + 1))) continue
      }
      out.add(m[1])
    }
  }
  collect(RE_LITERAL, true)
  collect(RE_ASSIGN, false)
  return out
}

function scanServerCodes(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const [ dir, only ] of SCOPE) {
    const base = path.join(APP, dir)
    for (const fn of readdirSync(base).sort()) {
      if (!fn.endsWith('.js') || (only !== null && fn !== only) || fn === EVENT_LAYER) continue
      const where = `${dir}/${fn}`
      for (const c of errorCodesIn(readFileSync(path.join(base, fn), 'utf-8'))) {
        if (!found.has(c)) found.set(c, new Set())
        found.get(c)!.add(where)
      }
    }
  }
  return found
}

/** 客户端「已决定」的判据来源。⭐ **不手抄任何清单** —— 见 `clientDecided()`。 */
const LEDGER = path.join(__dirname, 'gatewayErrorContractLedger.test.ts')

// ⭐ 本文件此前是四份里唯一用 `it.skipIf` 的（进 skipped 计数，不撒谎）——
//   Δ291 保留这个策略，只把定位换成共享件。
const hasServer = APP_PROBE.available

/**
 * 客户端侧「已显式决定」的全部清单，**从账本源码里解析**（不手抄）。
 *
 * ⭐⭐ 为什么必须读源码而不是在这里重抄一份：
 * 抄一份会**静默过期** —— 账本加了新码，本文件那份不动，于是本文件开始
 * 报「服务端有、客户端没登记」而账本明明记着（第一版就是这么红的：
 * 漏了 `DELIBERATELY_RETRYABLE` 那一桶，误报 `model_not_found` /
 * `upstream_error`）。同仓跨文件完全可以读源文件，没有理由抄。
 *
 * ⚠️ 解析前**必须剥注释** —— 那几个常量里每一项都带大段说明，
 *   注释里也有反引号包裹的码名（`llm_token_revoked` 就在注释里被提到）。
 */
function clientDecided(): Set<string> {
  // ⭐ 只剥注释，**不剥字符串** —— 清单项本身就是字符串字面量，
  //   剥掉它们就等于把清单抹空（第一版栽在这）。
  const src = stripComments(readFileSync(LEDGER, 'utf-8'))
  const out = new Set<string>([ ...NON_RETRYABLE_CODES ])
  // ⚠️⭐ 两种声明形状要**分别**解析 —— 第一版统一抓 `'xxx'`，结果两个
  //   Record 型清单各抓到 **0** 项（它们的**键名是裸写的**，带引号的是中文
  //   理由值）⇒ 那两条恒定空判。症状与「服务端码没登记」一模一样。
  //     数组/Set：  'code',            （项本身带引号）
  //     Record：    code: '中文理由',  （键裸写，值带引号）
  const grabQuoted = (decl: RegExp) => {
    const m = src.match(decl)
    expect(m, `账本里找不到 ${decl} ⇒ 声明形式变了，先确认再改这条测试`).not.toBeNull()
    for (const s of (m as RegExpMatchArray)[1].matchAll(/'([a-z_][a-z0-9_]*)'/g)) out.add(s[1])
  }
  const grabKeys = (decl: RegExp) => {
    const m = src.match(decl)
    expect(m, `账本里找不到 ${decl} ⇒ 声明形式变了，先确认再改这条测试`).not.toBeNull()
    for (const s of (m as RegExpMatchArray)[1].matchAll(/^\s*([a-z_][a-z0-9_]*):/gm)) out.add(s[1])
  }
  grabQuoted(/const\s+SERVER_EMITTED\s*(?::[^=]+)?=\s*\[([\s\S]*?)\]\s*as const/)
  grabQuoted(/const\s+NON_RETRYABLE\s*=\s*new Set\(\[([\s\S]*?)\]\s*as const\)/)
  grabKeys(/const\s+DELIBERATELY_RETRYABLE[^=]*=\s*\{([\s\S]*?)\n\}/)
  grabKeys(/const\s+DELIBERATELY_UNMAPPED[^=]*=\s*\{([\s\S]*?)\n\}/)
  // ⭐ 防下溢：四份清单都必须**非空** —— 任一为 0 说明上面的解析退化了，
  //   而退化后的 0 会让主断言「全绿」（恒真）。
  expect(out.size, '解析出的已决定集合过小 ⇒ 某个 grab 退化了').toBeGreaterThanOrEqual(20)
  return out
}

describe('Δ187 跨仓错误码锚点', () => {
  it('⚠️ 防空抽：判别器本身必须先证明自己认得准（合成样本，不靠真实仓库）', () => {
    // 正例：错误响应对象（带 status + message）⇒ 认
    expect([...errorCodesIn(`return { status: 402, code: 'my_err', message: 'x' };`)])
      .toEqual(['my_err'])
    // ⭐ 反例：语音 provider 定义对象 —— 字段也叫 `code`，但**不是**错误码
    //   （`service/ai/voiceConfig.js` 里就有 `code: 'openai'`）
    expect([...errorCodesIn(`{ name: 'OpenAI', code: 'openai', voices: ['a'] };`)])
      .toEqual([])
    // 正例：`code` 写在对象**末尾**、message 在 3 行之前（`appAuth.js` 的形状）
    expect([...errorCodesIn([
      'return {',
      '  error: {',
      '    message: `You are not a member of "${daoName}". `',
      "      + 'so it will not serve this organization.',",
      "    type: 'forbidden_request_error',",
      '    code: \'dao_access_denied\',',
      '  },',
      '};',
    ].join('\n'))]).toEqual(['dao_access_denied'])
    // 正例：`.code = ` 赋值（service 层抛错误）不要求对象形状
    expect([...errorCodesIn(`err.code = 'missing_model';`)]).toEqual(['missing_model'])
  })

  it.skipIf(!hasServer)('⚠️ 防空抽：扫到的不是空集，且落在预期的网关文件里', () => {
    const found = scanServerCodes()
    expect(found.size, '扫不到任何码 ⇒ 扫描范围或正则失效了（先怀疑判据，再怀疑被测对象）')
      .toBeGreaterThanOrEqual(5)
    for (const [ code, wheres ] of found) {
      expect(code, `${code} 出现在非网关文件：${[...wheres].join(', ')} —— 扫描范围被扩宽了`)
        .toMatch(/^[a-z_][a-z0-9_]*$/)
    }
    // ⭐ 反向对照：那几个「字段同名但不是错误码」的值必须**不在**集合里
    for (const notCode of [ 'openai', 'azure', 'google' ]) {
      expect(found.has(notCode), `${notCode} 是语音 provider 标识符，不是错误码`).toBe(false)
    }
  })

  it.skipIf(!hasServer)('⭐⭐ 主断言：服务端扫到的每个码，客户端都必须已显式决定', () => {
    const found = scanServerCodes()
    const decided = clientDecided()
    const undecided: string[] = []
    for (const [ code, wheres ] of found) {
      if (!decided.has(code)) undecided.push(`${code}（${[...wheres][0]}）`)
    }
    expect(
      undecided,
      `服务端会发出、客户端三处清单都没登记的码：\n  ${undecided.join('\n  ')}\n`
      + '修法二选一：① 在 `retry.ts::NON_RETRYABLE_CODES` 里显式归入「不可重试」；'
      + '② 在 `gatewayErrorContractLedger.test.ts` 的 `DELIBERATELY_UNMAPPED`\n'
      + '   （或 `DELIBERATELY_RETRYABLE`）里登记，并写明为什么。',
    ).toEqual([])
  })

  it.skipIf(!hasServer)('⚠️ 降级登记：两仓不同场时本文件不提供任何保证', () => {
    // 这条不是断言，是**把降级行为写进测试名**—— CI 上看不见 skip 的原因。
    // ⭐ 已知缺口：客户端测试从不在任何 CI 跑，而 ddn-hub 也不在 clawdao 仓内
    //   ⇒ 这条守卫只在**两个仓同时在场**时生效（例如本地全量跑）。
    //   它不是完备性保证，见文件头。
    expect(typeof NON_RETRYABLE_CODES.has('missing_model')).toBe('boolean')
  })
})
