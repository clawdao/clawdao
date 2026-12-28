/**
 * plan 065 Δ189 —— **每个 `LlmSetupReason` 都必须有一句人话，且缺口必须是有理由的决定。**
 *
 * ── 为什么这条要紧 ──────────────────────────────────────────────────
 * 文案表是 `Partial<Record<LlmSetupReason, string>>`，**缺项静默落兜底**：
 *   · 气泡   `llmSetupPrompt.ts:595`  → `GATEWAY_BUBBLE_COPY[reason] ?? UNGUIDED_OFFICIAL_FALLBACK`
 *   · 弹窗   `LLMRequiredModal.tsx`    → `GATEWAY_NOTICES[reason]` 落通用分支
 *
 * ⇒ **加一个 `LlmSetupReason` 而忘了写文案**，用户会看到兜底那句
 * 「❌ 模型尚未配置…」/「官方算力调用失败」—— 而真实原因可能完全不是那个。
 * ⭐⭐ 那正是 **D6「失败不背锅」**的违反：把平台侧/账号侧的问题
 * 说成用户的配置问题，用户照着做只会反复失败。
 *
 * ── 当前状态（逐条查证，两个疑点都证伪）─────────────────────────────
 * | reason | BUBBLE_COPY | NOTICES | 判定 |
 * |---|---|---|---|
 * | `no-model` | ❌ | ❌ | **两表都缺，但通用分支恰好对** —— 它就是「没配模型」 |
 * | `no-api-key` | ✅ | ❌ | **刻意**（Δ178：卡片动作集对两类用户都成立，只有标题需分流） |
 * | 其余 9 个 | ✅ | ✅ | — |
 *
 * ⇒ 现状无缺陷。⭐ 但**「加一个 reason 忘了写文案」没有任何测试会红**。
 *
 * ── 本文件钉的三件事 ────────────────────────────────────────────────
 * ① 每个 reason 至少在**一张**表里有文案（另一张表的豁免要写理由）；
 * ② 豁免清单**必须承重**（每条带非空理由，理由要指向具体问题）；
 * ③ 两处消费点的兜底文案**不同**这件事被登记下来（见下）——
 *    它们服务不同 UI 层、不同语境，**刻意不同**，但此前没有任何地方记录这一点。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SETUP = path.join(__dirname, '../llmSetupPrompt.ts')
const MODAL = path.join(__dirname, '../../../components/onboarding/LLMRequiredModal.tsx')

const strip = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

function allReasons(): string[] {
  const p = strip(readFileSync(SETUP, 'utf-8'))
  const at = p.indexOf('export type LlmSetupReason')
  expect(at, 'LlmSetupReason 不见了 ⇒ 先确认再改这条测试').toBeGreaterThan(-1)
  return [ ...new Set([ ...p.slice(at, p.indexOf(';', at)).matchAll(/'([a-z-]+)'/g) ]) ]
    .map(m => m[1]).sort()
}

function keysOf(src: string, decl: RegExp): string[] {
  const p = strip(src)
  const at = p.search(decl)
  expect(at, `找不到 ${decl} ⇒ 声明形式变了，先确认再改这条测试`).toBeGreaterThan(-1)
  const end = p.indexOf('\n}', p.indexOf('{', at))
  return [ ...new Set([ ...p.slice(at, end).matchAll(/'([a-z-]+)'\s*:/g) ]) ].map(m => m[1])
}

const REASONS = allReasons()
const COPY = keysOf(readFileSync(SETUP, 'utf-8'), /export const GATEWAY_BUBBLE_COPY[^=]*=\s*\{/)
const NOTICES = keysOf(readFileSync(MODAL, 'utf-8'), /const GATEWAY_NOTICES[^=]*=\s*\{/)

/**
 * ⭐ **豁免清单，按「问题」拆，不按「对象」拆。**
 *
 * 每条只豁免**一张**表 —— 理由是「这张表缺它是对的」，不是「这个 reason 可以没文案」。
 * 若哪天它连另一张表也缺了，守卫会重新变红（那才是问题）。
 */
const COPY_EXEMPT: Record<string, string> = {
  'no-model':
    '它字面意思就是「没配模型」⇒ `GATEWAY_BUBBLE_COPY` 的通用兜底'
    + '（`UNGUIDED_OFFICIAL_FALLBACK`）与通用卡片都成立，不需要专属句子。',
}
const NOTICE_EXEMPT: Record<string, string> = {
  'no-api-key':
    'Δ178 定案：给 `no-api-key` 建专属卡片会把「凭证失效」和「还没配」两类用户'
    + '硬塞进同一张卡片，而那张卡片只有「改用自己的 Key」一个动作 —— 对一个**已经在用**'
    + '自有 Key、只想**修正**它的用户，这句话同样是错的。⇒ 卡片共享、只有标题分流。',
  'no-model': '同 `COPY_EXEMPT`：通用卡片（「你还没配置大模型」）对它字面正确。',
}

describe('Δ189 每个 reason 都必须有一句人话', () => {
  it('⚠️ 防空抽：三处枚举都不能空，否则下面的断言是恒真的', () => {
    expect(REASONS.length, 'reason 全集变空了 ⇒ 解析退化').toBeGreaterThanOrEqual(8)
    expect(COPY.length, 'GATEWAY_BUBBLE_COPY 解析不到键 ⇒ 先确认再改这条测试')
      .toBeGreaterThanOrEqual(8)
    expect(NOTICES.length, 'GATEWAY_NOTICES 解析不到键 ⇒ 先确认再改这条测试')
      .toBeGreaterThanOrEqual(6)
    for (const r of REASONS) {
      expect(r, `reason 名形态变了：${r}`).toMatch(/^[a-z][a-z-]*$/)
    }
  })

  it('⭐⭐ 主断言：每个 reason 至少在一张表里有文案，或在两张表里都有理由豁免', () => {
    const naked = REASONS.filter(
      r => !(COPY.includes(r) || NOTICE_EXEMPT[r]) && !(NOTICES.includes(r) || COPY_EXEMPT[r]),
    )
    expect(
      naked,
      `这些 reason **两张表都没有**文案：\n  ${naked.join('\n  ')}\n`
      + '症状：用户看到「模型尚未配置」/「官方算力调用失败」，而真实原因不是那个 —— '
      + '这是 D6「失败不背锅」的反面。\n'
      + '修法：给 `GATEWAY_BUBBLE_COPY` 或 `GATEWAY_NOTICES` 补一句，'
      + '或写明为什么通用分支对它字面正确（并加进对应的豁免清单）。',
    ).toEqual([])
  })

  it('⚠️ 豁免必须承重：每条豁免都要有非空理由，且理由要指向具体问题', () => {
    for (const [ table, ex ] of [ ['COPY', COPY_EXEMPT], ['NOTICE', NOTICE_EXEMPT] ] as const) {
      for (const [ reason, why ] of Object.entries(ex)) {
        expect(REASONS, `豁免了不存在的 reason：${reason}`).toContain(reason)
        expect(why.trim().length, `${table} 豁免 ${reason} 没写理由`).toBeGreaterThan(20)
      }
    }
    // ⭐ 反向对照：豁免清单**不能**比实际缺口大 —— 补了文案却不删豁免，
    //   会让「缺口」这件事在清单里继续存在（与 Δ172「登记不改」的坑同族：
    //   清单变成第二份真相源，而它不会随代码更新）。
    for (const [ reason ] of Object.entries(COPY_EXEMPT)) {
      expect(COPY.includes(reason),
        `COPY_EXEMPT 里的 ${reason} 现在已有文案 ⇒ 请把这条豁免删掉，否则清单会过期`).toBe(false)
    }
    for (const [ reason ] of Object.entries(NOTICE_EXEMPT)) {
      expect(NOTICES.includes(reason),
        `NOTICE_EXEMPT 里的 ${reason} 现在已有卡片 ⇒ 请把这条豁免删掉`).toBe(false)
    }
  })

  it('⚠️ 登记（钉住）：两处消费点的兜底文案**刻意不同**，不要顺手统一', () => {
    const p = readFileSync(SETUP, 'utf-8')
    const bubble = /GATEWAY_BUBBLE_COPY\[reason\]\s*\?\?\s*UNGUIDED_OFFICIAL_FALLBACK/
    expect(p, '气泡侧的兜底写法变了 ⇒ 本条登记失效，先确认再改')
      .toMatch(bubble)
    // ⚠️ 2026-11-13：这条登记的**读取位置**从 `officialGateway.ts` 搬到了
    //   `llmSetupPrompt.ts`（= SETUP）—— **写法本身一字未改**。
    //   搬家的原因：401/403 的归因收敛成了**一份**真相源
    //   （`classifyGatewayAuthFailure`），而那份实现就在 SETUP 这个文件里
    //   ⇒ 兜底也跟着它走了。
    //   ⚠️ 搬家**不等于**「把两处统一了」：本条登记的原意是
    //   **气泡侧（UNGUIDED_OFFICIAL_FALLBACK）与 API 归因侧（'官方算力无法使用'）
    //   仍是两句不同的话** —— 现在它们在同一个文件里，断言照样能钉住
    //   「谁哪天顺手统一，测试会红并要求先想清楚哪一边对」。
    expect(p, 'API 归因侧的兜底写法变了 ⇒ 本条登记失效，先确认再改')
      .toMatch(/GATEWAY_BUBBLE_COPY\[reason\]\s*\?\?\s*'官方算力无法使用'/)
    // ⭐ 两句**不一样**是刻意的：一个是聊天气泡的引导语，一个是模型下拉拉取失败时的
    //   内联错误。语境不同、UI 层不同，统一它们反而会让其中一处说错场合的话。
    //   这条断言的作用是：谁哪天「顺手统一」，测试会红并要求先想清楚哪一边对。
  })
})
