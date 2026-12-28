/**
 * plan 065 Δ191 —— **「推理链」在 UI 上不可见，这是当前事实，钉住它。**
 *
 * ── 取证链（每一跳都查过）────────────────────────────────────────────
 * | 跳 | 位置 | 状态 |
 * |---|---|---|
 * | ① Pi SDK | `AssistantMessageEvent` 的 `thinking_delta` | ✅ 存在 |
 * | ② sidecar 内部 | `pi-runtime.ts:536` → `{ type: 'thinking', payload: { text } }` | ✅ 产出 |
 * | ③ sidecar 事件流 | `events.ts` / `pi-gateway.ts` 里 `thinking` **零命中** | ⭐❌ **丢弃** |
 * | ④ `/api/llm/chat` 的 SSE 帧 | `llm-sse.ts:19` `SseEvent` 只有 `chat\|usage\|finish\|error` | ⭐❌ **丢弃** |
 * | ⑤ 客户端 reducer | `chatSession.slice::pushThinkingDelta` | ⚠️ 存在但**零 dispatch** |
 * | ⑥ UI | `ChatBubble::ThinkingFold` + `ceo-chat.tsx:886` | ⚠️ 存在但**恒空** |
 *
 * ⚠️⚠️ **Δ192 更正：上面第 ⑥ 跳的「恒空」，以及本文件原先那句
 * 「界面上完全看不见」，**对 CEO 侧是错的** —— 说得比实现更自信。**
 *
 * 真实情况是**按路径分叉**，不是全灭：
 *
 * | 路径 | 推理链是否可见 | 断在哪 |
 * |---|---|---|
 * | **实时流式**（正在生成的那一刻） | ❌ 全部不可见 | 上表 ③④⑤ 三处断点 |
 * | **重载后 · CEO 会话** | ✅ **可见** | 无（见下方 6 跳） |
 * | **重载后 · 员工/agent 会话** | ❌ 不可见 | `sessionSlice.ts:518-525` 投影丢字段 |
 *
 * CEO 重载路径 6 跳（Δ192 逐跳取证 + 探针实跑）：
 * `session-manager.js:705 appendMessage` 把 message **原样**写进 JSONL
 * → `pi-ai/types.d.ts:231-235` 就有 `{ type: 'thinking', thinking }` 内容块
 * → `sessionSlice.ts:441` / `ceoChat.slice.ts:1040,1092` **动态** import `hydrateSession`
 * → `bucketEntries` → `toRenderableMessage` 的 `tryParseContentBlocks` 解出 `thinkingBlocks`
 * （探针实跑：输入 `[{type:'thinking'},{type:'text'}]` ⇒ 产出
 *  `thinkingBlocks:[{id:'tb-hydrated-0',text:'…'}]`）
 * → `ceoChat.slice.ts:1019 toCeoChatMessages` **携带** `thinkingBlocks`
 * → `mergeHydratedMessages` 原样合并 → `ceo-chat.tsx:886` 传 prop → `ChatBubble.tsx:502` 渲染。
 *
 * ⭐ 员工侧断在**投影**而不是解析：`hydrateFromSidecar` 明明解出了 `thinkingBlocks`，
 * `sessionSlice.ts:518-525` 的 `entries.map()` 只取 `content: m.text` ⇒ 当场丢弃；
 * 且 `SessionMessage` 类型（`sessionSlice.ts:23,82`）根本没有这个字段，
 * `SessionPanel/index.tsx:2923-2931` 也不传该 prop。
 *
 * ⚠️ 两条取证纪律（都栽过）：
 * - 静态 grep `'...hydrateFromSidecar'` 会漏**动态** import ⇒ 曾误判「生产零调用方」。
 * - `tryParseContentBlocks` 能解 thinking，不等于有人喂它 blocks 数组。
 *
 * ⇒ 本文件**下面 4 条断言守的是「实时链路未接通」**，它们依然成立；
 * 但它们**不能**推出「界面上完全看不见」—— 那句话已被上面更正。
 *
 * ── 为什么不是「接一下就好」──────────────────────────────────────────
 * `pushThinkingDelta` 唯一那行 dispatch 在
 * `services/chat/processUserInput.ts:105`，而**那个文件今天零运行时调用方**
 * —— 全仓唯一对它 import 的是 `services/session-engine/types.ts:8` 的
 * **`import type`**（只取类型）。
 * ⇒ 接通它是**跨面新功能**（sidecar 转发 + 帧协议 + 客户端回调 + UI 接线，
 * 且要重建 `bin/launcher.js`），而「该不该把思考过程展示给用户」是**产品决策**。
 * ⚠️ Δ192 补：员工会话侧**光接通链路不够** —— 还得改 `SessionMessage` 类型、
 * `sessionSlice.ts:518-525` 的投影、以及 `SessionPanel` 的 prop。
 * ⇒ 本批**只钉住现状 + 更正假注释**，不擅自实现。
 *
 * ── 这份登记为什么必须是「可执行」的 ────────────────────────────────
 * 「零消费者」这个事实**本身不会引起任何报错** —— 它是静默的。
 * 所以守卫要做的是：**谁哪天把它接上了，这条变红并要求回来重评注释**。
 * ⭐ 与 Δ185 的 `REGISTERED_DROPS`、Δ189 的豁免清单同一形态：
 * 缺口登记成「此刻必须仍然没接通」，而不是一段散文。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../../..')   // apps/desktop
const SRC = path.join(ROOT, 'src')

/** 剥注释与字符串（注释里也会出现 reducer 名 —— 本文件自己的注释就是例子）。 */
const strip = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

function walk(dir: string, out: string[] = []): string[] {
  for (const fn of readdirSync(dir)) {
    const p = path.join(dir, fn)
    if (statSync(p).isDirectory()) { walk(p, out); continue }
    if (/\.tsx?$/.test(fn) && !/\.test\.tsx?$/.test(fn)) out.push(p)
  }
  return out
}

const FILES = walk(SRC)
const bodies = new Map(FILES.map(f => [ f, strip(readFileSync(f, 'utf-8')) ]))
// 归一成正斜杠：下面的 `definedIn` 白名单（SLICE / PUI）写的是 POSIX 字面量，
// 而 `path.relative()` 在 Windows 上返回 `src\store\slices\chatSession.slice.ts`
// ⇒ `definedIn.includes(rel(f))` 恒 false，**被排除的文件自己被算成了调用点**
// ⇒ 本文件报「推理链可能已接通」，而真因只是分隔符（2026-10-14 修）。
// 这类误报的坏处比不报更大：它指向一次「跨面新功能」的排查，把人引向完全错误的修法。
const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')

/** 一个 reducer/action 名在**调用点**（`name(`）的引用处，排除它自己的定义文件。 */
function callSites(sym: string, definedIn: string[]): string[] {
  const re = new RegExp('(?<![\\w$])' + sym + '\\s*\\(', 'g')   // ⭐ 不用 lookbehind
  const out: string[] = []
  for (const [ f, body ] of bodies) {
    if (definedIn.includes(rel(f))) continue
    if (re.test(body)) out.push(rel(f))
    re.lastIndex = 0
  }
  return out
}

// ⚠️ 第一版漏了 `src/` 前缀 ⇒ 两条断言一起红（判据自身缺陷，不是被测对象）
const SLICE = 'src/store/slices/chatSession.slice.ts'
const PUI = 'src/services/chat/processUserInput.ts'

describe('Δ191 推理链当前零消费者（可执行登记）', () => {
  it('⚠️ 防空抽：判据本身要先证明能定位到东西', () => {
    expect(FILES.length, 'src 下没扫到任何源文件 ⇒ 路径错了').toBeGreaterThan(50)
    expect(bodies.get(path.join(ROOT, SLICE)), `读不到 ${SLICE}`).toBeDefined()
    expect(bodies.get(path.join(ROOT, PUI)), `读不到 ${PUI}`).toBeDefined()
    // reducer 本身必须在 slice 里（否则「零调用」是因为名字变了）
    expect(bodies.get(path.join(ROOT, SLICE))!).toContain('pushThinkingDelta')
    // ⭐ 自证：那一行 dispatch **确实在** `processUserInput` 里（剥注释后仍在 ——
    //   它是 import 语句 + 一次调用，不是注释）。它不可达这件事由下一条
    //   「`processUserInput` 零运行时调用方」守住，不是由「这里没有它」守住。
    //   ⚠️ 第一版在这里写的是 `not.toContain`，而 `pushThinkingDelta` 的
    //   **import 语句**当然还在 ⇒ 断言自身写反了（又一次判据自身缺陷）。
    expect(bodies.get(path.join(ROOT, PUI))!).toContain('pushThinkingDelta')
    // 剥注释必须有效：本文件与 `useCeoChat` 的注释里都写着 `pushThinkingDelta`
    const stripped = strip(readFileSync(path.join(ROOT, SLICE), 'utf-8'))
    expect(stripped).toContain('pushThinkingDelta')
  })

  it('⭐⭐ 现状：`pushThinkingDelta` 零调用点（谁接上就红）', () => {
    const sites = callSites('pushThinkingDelta', [ SLICE, PUI ])
    expect(
      sites,
      '⚠️ `pushThinkingDelta` 现在**有**调用点了 —— 推理链可能已接通。\n'
      + '请做三件事：① 确认 `useCeoChat.ts` 里那段「ThinkingFold / pushThinkingDelta ……」'
      + '的更正注释是否要撤回；② 确认 `ceo-chat.tsx:886` 的 `thinkingBlocks` 不再恒空；'
      + '③ 更新本文件与 plan Δ191 的「现状」段落。',
    ).toEqual([])
  })

  it('⭐⭐ 现状：`processUserInput`（chat/ 那个）零运行时调用方', () => {
    // `import type { UserInputEvent }` 不算调用；只有 `import { processUserInput }` 才算
    const importers = FILES
      .filter(f => !f.endsWith(PUI))
      .filter(f => {
        const m = bodies.get(f)!.match(
          /import\s+(type\s+)?\{([^}]*)\}\s*from\s*'[^']*chat\/processUserInput'/,
        )
        return !!m && /processUserInput/.test(m[ 2 ] ) && !m[ 1 ]
      })
      .map(rel)
    expect(
      importers,
      '⚠️ `services/chat/processUserInput` 现在有运行时调用方了 ⇒ '
      + '`case \'thinking_delta\'` 可能不再是死代码。请重评本文件与 plan Δ191。',
    ).toEqual([])
  })

  it('⚠️ 反向对照：同一 slice 的 `pushToolCall` **有**调用点（判据不是「全都零」）', () => {
    const sites = callSites('pushToolCall', [ SLICE ])
    expect(
      sites.length,
      '`pushToolCall` 也零调用了 ⇒ 说明「零调用」是 slice 整体未接线的假象，'
      + '而不是 thinking 单独的缺口 ⇒ 本文件的判据要重写。',
    ).toBeGreaterThanOrEqual(1)
    expect(sites.some(s => s.includes('useCeoChat')),
      `ToolCard 那半句注释的「仍然成立」依赖 useCeoChat 仍在 dispatch pushToolCall；实际调用方：${sites.join(', ')}`,
    ).toBe(true)
  })
})
