/**
 * plan 065 Δ188 —— **「一次设置全部切换」的覆盖面必须被钉住。**
 *
 * ── 背景：用户在 Q-14 明确要的能力 ────────────────────────────────────
 * > 用户如何设置或切换使用 ddn-hub 的算力，在那些页面入口？
 *   设置页面？员工设置的大脑设置？**最好，一次设置全部切换。**
 *
 * 「一次设置全部切换」的实现不是「一个独立总开关」，而是
 * 「把官方网关那个模型条目**写成**各个模型选择点的当前值」。
 * 官方网关「是否开启」的判据全仓统一为
 * `state.model.activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID`。
 *
 * ── 缺口 ────────────────────────────────────────────────────────────
 * 模型选择发生在 `resolveModelConfig` 的**四级回退链**里：
 * ```
 * Step 1  ceo.modelProvider        ← 优先级最高
 * Step 2  任意员工的 modelProvider
 * Step 3  modelState.activeModelIds[type]
 * Step 4  第一个 enabled entry（兜底）
 * ```
 * 开关由 `setOfficialGatewayMode` 一个 action 驱动，**两个** slice 各写一半：
 * `modelSlice` 写 `activeModelIds`，`employee.slice` 写 `modelProvider`/`modelName`。
 *
 * ⭐ 三个候选漏洞**逐个查证后全部证伪**（记在此处以免下一个人重查）：
 *  ① `activeModelByCapability` 是「并行的第二个真相源」？→ **否**：
 *     它只服务 `embedding` / `speech-recognition` / `speech-synthesis`，
 *     对话走 `activeModelIds[type]`。
 *  ② CEO 不在 `state.employee.items` 里，所以切不到？→ **否**：
 *     `getCeoEmployee(employees)` 的入参就是 `selectAllEmployees`，
 *     而 `selectAllEmployees = (state) => state.employee.items`（单一时源）。
 *  ③ CEO 的 employees 来自另一个数据源（两份数据）？→ **否**，同上。
 *
 * ⇒ 结论：**当前没有缺陷**。但 ⭐⭐ **没有任何测试保证下次改动不破坏它** ——
 * 给 `resolveModelConfig` 加一个 Step 0（新读一个绑定字段）而忘了让开关跟着写，
 * 症状是「开关显示已开，某些路径还在用自有 Key」，而**没有一条测试会红**。
 *
 * ⇒ 本文件把「读 ⊆ 写」钉成断言。**读**从 `resolver.ts` 抽、**写**从所有
 *   含 `setOfficialGatewayMode` 的文件抽 ⇒ 两侧都跟随源码变化，不抄清单。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const RESOLVER = path.join(ROOT, 'services/llm/resolver.ts')
const STORE = path.join(ROOT, 'store')

/** 剥注释 + 抹掉字符串字面量（注释里也会出现字段名）。 */
const strip = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\])*'/g, " '' ")

const FIELDS = /\b(model[A-Z]\w*|activeModel\w*)\b/g

/** `resolveModelConfig` 里读到的模型选择字段。`modelState` 是容器不是字段。 */
function readFields(): Set<string> {
  const body = strip(readFileSync(RESOLVER, 'utf-8'))
  const at = body.indexOf('export function resolveModelConfig')
  expect(at, 'resolveModelConfig 不见了 ⇒ 先确认再改这条测试').toBeGreaterThan(-1)
  const next = body.indexOf('\nexport ', at + 10)
  const seg = body.slice(at, next > 0 ? next : body.length)
  return new Set(
    [ ...seg.matchAll(FIELDS) ]
      // ⭐ v1.0.36 —— 排除函数调用：`modelForEntry(...)` / `modelStateFromEntries(...)`
      //   是解析函数，不是「一次设置全部切换」需要写入的 state 字段。
      //   守卫的本意是字段覆盖（读 ⊆ 写），把函数当字段会造成假阳性。
      .filter(m => !/^\s*\(/.test(seg.slice((m.index ?? 0) + m[0].length)))
      .map(m => m[0])
      .filter(f => f !== 'modelState'),
  )
}

/** 所有订阅了 `setOfficialGatewayMode` 的文件里写到的字段。 */
function writeFields(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const walk = (dir: string) => {
    for (const fn of readdirSync(dir)) {
      const p = path.join(dir, fn)
      if (statSync(p).isDirectory()) { walk(p); continue }
      if (!/\.tsx?$/.test(fn) || /\.test\.tsx?$/.test(fn)) continue
      const src = strip(readFileSync(p, 'utf-8'))
      const at = src.indexOf('setOfficialGatewayMode, (state, action)')
      if (at < 0) continue
      let end = src.length
      for (const stop of [ '\n      .addCase', '\n      .addMatcher', '\n    });' ]) {
        const k = src.indexOf(stop, at)
        if (k > 0) end = Math.min(end, k)
      }
      // 为什么统一成正斜杠：本文件的断言用的是仓库相对 POSIX 字面量
      // （'store/slices/employee.slice.ts'），而 Windows 上 path.relative 返回
      // 'store\slices\employee.slice.ts'。分隔符不一致 ⇒ Map 查不到 ⇒
      // 「employee.slice 不再订阅开关了 ⇒ 先确认」这类消息会把路径问题
      // 误报成契约断裂，曾已在此踩过一次。
      out.set(path.relative(ROOT, p).split(path.sep).join('/'),
        new Set([ ...src.slice(at, end).matchAll(FIELDS) ].map(m => m[0])))
    }
  }
  walk(STORE)
  return out
}

const READ = readFields()
const WRITE = writeFields()
const WRITTEN = new Set([ ...WRITE.values() ].flatMap(s => [ ...s ]))

describe('Δ188 一次设置全部切换的覆盖面', () => {
  it('⚠️ 防空抽：两侧都必须非空，否则「读 ⊆ 写」是恒真的空断言', () => {
    expect(READ.size, 'resolver 读到的模型字段变空了 ⇒ 解析退化，先确认再改这条测试')
      .toBeGreaterThanOrEqual(3)
    expect(WRITE.size, '没有任何 slice 订阅 setOfficialGatewayMode ⇒ 开关根本没接线')
      .toBeGreaterThanOrEqual(2)
    for (const [ file, fields ] of WRITE) {
      expect(fields.size, `${file} 订阅了开关却一个字段都没写`).toBeGreaterThanOrEqual(1)
    }
  })

  it('⭐⭐ 主断言：resolver 读到的每个模型字段，开关都必须写到', () => {
    const uncovered = [ ...READ ].filter(f => !WRITTEN.has(f)).sort()
    expect(
      uncovered,
      `「一次设置全部切换」漏写了：${uncovered.join('、')}\n`
      + '症状会是「开关显示已开，但某些路径还在用自有 Key」，且没有任何测试会红。\n'
      + '修法：在订阅 setOfficialGatewayMode 的 slice 里一并写这个字段。',
    ).toEqual([])
  })

  it('⚠️ 边界钉：`activeModelIds` 只由 modelSlice 写，不得由 employee.slice 代劳', () => {
    // 为什么要钉这条：`activeModelIds` 是**全局**选择，员工 slice 若也去写它，
    // 「关」的时候就没有一处能让它回到原值 ⇒ 开关不可逆。
    // ⭐ 这条不是为了今天（今天是对的），是为了拦住下一次「顺手也写一下」。
    const byFile = new Map([ ...WRITE ].map(([ f, s ]) => [ f, s ]))
    const empFile = byFile.get('store/slices/employee.slice.ts')
    const modelFile = byFile.get('store/modelSlice.ts')
    expect(empFile, 'employee.slice 不再订阅开关了 ⇒ 员工不会被一起切换，先确认')
      .toBeDefined()
    expect(modelFile, 'modelSlice 不再订阅开关了 ⇒ 全局选择不会被切，先确认')
      .toBeDefined()
    expect(empFile!.has('activeModelIds'),
      '员工 slice 不该写 activeModelIds —— 那是全局选择，写了就没法还原').toBe(false)
    expect(modelFile!.has('activeModelIds'),
      'modelSlice 必须写 activeModelIds').toBe(true)
  })
})
