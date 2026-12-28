/**
 * plan 065 Δ193 —— **「重载后 `sessionSlice` 的投影不携带 `toolCalls`」是当前事实，
 * 而它不是缺陷：工具卡片由 `meta.execSteps` 补偿。钉住两件事。**
 *
 * ── 这条登记挡的是什么 ────────────────────────────────────────────────
 * `sessionSlice.ts` 的 `loadSessions` 把 `hydrateSession` 的产物投影成 `SessionMessage`：
 *
 *   messages: entries.map((m) => ({ id, role, agentId, agentName,
 *                                   content: m.text, timestamp, stoppedAt, status }))
 *
 * ⇒ 刚解出来的 `toolCalls` / `toolResults` / `thinkingBlocks` **全部被丢弃**。
 * 只看这一行的人会得出「工具卡片重载后丢了，是 bug，去补上」——
 * 而**补上恰恰是重复开发**：`loadSessions` 同一循环里已经
 * `dispatch(setSessionMeta({ sessionKey: info.key, meta: hydrated.meta }))`，
 * `hydrated.meta.execSteps` 带 `messageId`，与投影出来的 `msg.id` 同源
 * （都来自 JSONL 的 `e.id`）⇒ `ChatBubble` 的 `effectiveSteps` **第一顺位** `fromMeta` 就命中。
 *
 * ⭐ 用户明确要求「不能出现漂移和重复开发」⇒ 这条守卫的职责就是让
 * 「给投影补 toolCalls」这个动作**变红**，并指向真正的原因。
 *
 * ── 承重断言：为什么「可以不带」 ──────────────────────────────────────
 * 承重的是「`chatSession` slice 的 `addSession` / `setSessionMeta`
 * **不受 `isUnified()` 门控**」。若哪天它们被 feature flag 门住而 flag 默认 OFF，
 * `useSessionMetaForBubble` 读到的 `meta` 就是 `null` ⇒
 * `fromMeta` 空 ⇒ 落到最后顺位 `toolCallSteps`（而它读 `msg.toolCalls`，已被丢弃）
 * ⇒ **工具卡片真的会在重载后消失**。
 * ⚠️ 那时不会报任何错 —— 与 Δ191 的「静默缺口」同一形态。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')   // apps/desktop
const SLICE = 'src/store/sessionSlice.ts'
const CHAT_SLICE = 'src/store/slices/chatSession.slice.ts'
const CEO_SLICE = 'src/store/slices/ceoChat.slice.ts'

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf-8')
/** 剥注释 —— 注释里会出现 `toolCalls` 等词（本文件自己就是例子）。 */
const strip = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

describe('Δ193 重载投影丢字段是被补偿的现状登记（防重复开发）', () => {
  it('⚠️ 防空抽：判据本身要先证明能定位到东西', () => {
    const slice = strip(read(SLICE))
    const chat = strip(read(CHAT_SLICE))
    const ceo = strip(read(CEO_SLICE))
    expect(slice.length, `${SLICE} 读出来是空的`).toBeGreaterThan(1000)
    // 投影锚点必须存在 —— 否则下面「不携带」是因为我找错了地方
    // ⭐ v1.0.36 / plan 140 —— 投影**搬家**了：列表期不再水合（W2）
    // ⇒ 重载投影的唯一实现位置变成 `ensureSessionLoaded` 的
    //   `hydratedAsSessionMessages = hydratedMessages.map(...)`。
    //   不变量（投影不携带 toolCalls / toolResults / thinkingBlocks）**不变**。
    expect(slice, 'sessionSlice 里找不到 hydratedAsSessionMessages = hydratedMessages.map(')
      .toContain('hydratedAsSessionMessages = hydratedMessages.map(')
    expect(slice, 'sessionSlice 里找不到 content: m.text').toContain('content: m.text')
    // 承重侧的两个 reducer 必须存在
    expect(chat, 'chatSession.slice 里找不到 addSession').toContain('addSession')
    expect(chat, 'chatSession.slice 里找不到 setSessionMeta').toContain('setSessionMeta')
    // 反向对照侧：CEO 投影必须携带 thinkingBlocks
    expect(ceo, 'ceoChat.slice 里找不到 toCeoChatMessages').toContain('toCeoChatMessages')
  })

  it('⭐⭐ 现状：`sessionSlice` 的投影不携带 toolCalls / toolResults / thinkingBlocks', () => {
    // 取出 `messages: entries.map((m) => ({ ... }))` 这一段的字面文本。
    // ⚠️ 不带 lookbehind（macOS 13 / Safari 16），也不用命名捕获组。
    const slice = strip(read(SLICE))
    // ⭐ v1.0.36 / plan 140 —— 锚点跟着 plan 140 的搬家走（见上面）。
    const start = slice.indexOf('hydratedAsSessionMessages = hydratedMessages.map(')
    expect(start, '找不到投影起点').toBeGreaterThan(-1)
    const body = slice.slice(start, slice.indexOf('}));', start) + 4)

    expect(body, '投影范围没截到内容').toContain('content: m.text')
    for (const field of [ 'toolCalls', 'toolResults', 'thinkingBlocks' ]) {
      expect(
        body.includes(field),
        `⚠️ \`${SLICE}\` 的投影现在**开始携带** \`${field}\` 了。\n`
        + '请做三件事：① 确认它不会与 `meta.execSteps` 造成**同一张工具卡片渲染两次**；\n'
        + '② 确认 `SessionMessage` 类型已同步加了该字段（投影写了但类型没有 = 静默丢弃）；\n'
        + '③ 更新本文件与 plan Δ193。',
      ).toBe(false)
    }
  })

  it('⭐⭐⭐ 承重：`addSession` / `setSessionMeta` 不受 `isUnified()` 门控', () => {
    // 判据：这两个 reducer 的定义处起 40 行内**不得**出现 `isUnified()`。
    // 若哪天被 feature flag 门住（而 flag 默认 OFF），meta 补偿就断了。
    const chat = strip(read(CHAT_SLICE))
    for (const reducer of [ 'addSession', 'setSessionMeta' ]) {
      const at = chat.indexOf(reducer + ':')
      expect(at, `找不到 reducer ${reducer}`).toBeGreaterThan(-1)
      const window = chat.slice(at, at + 40)
      expect(
        window.includes('isUnified('),
        `\`${reducer}\` 现在被 \`isUnified()\` 门控了。⚠️ flag 默认 OFF ⇒ `
        + '`useSessionMetaForBubble` 读到 null ⇒ `fromMeta` 落空 ⇒ 工具卡片在重载后**真的**会消失，'
        + '且不报任何错。请重评本文件与 plan Δ193。',
      ).toBe(false)
    }
  })

  it('⚠️ 反向对照：CEO 投影**确实**携带 thinkingBlocks（不是「到处都不带」）', () => {
    const ceo = strip(read(CEO_SLICE))
    expect(
      ceo,
      '`ceoChat.slice.ts` 现在也不带 thinkingBlocks 了 ⇒ 「两条路径的差异」这一判据失效，'
      + '说明是全仓统一改动，本文件的对照组要重写。',
    ).toContain('thinkingBlocks: m.thinkingBlocks')
  })
})
