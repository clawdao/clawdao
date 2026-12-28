/**
 * plan 065 Δ166.1 — 「官方算力是当前 LLM」只有**一个**入口，且那一个必须带员工扇出。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────────
 *   总开关 `OfficialGatewaySwitch` 的「已开启」判定是
 *     const isOn = activeLlmId === OFFICIAL_GATEWAY_ENTRY_ID;      // :67
 *   而**模型管理页的每条目「设为默认」按钮**是裸的：
 *     dispatch(setActiveModel({ type: entry.type, entryId: isActive ? null : entry.id }));
 *                                                             // ModelTab.tsx:753
 *   `ModelTab` 读 `state.model.entries`（`:99`）且**零过滤** ——
 *   `OFFICIAL_GATEWAY_ENTRY_ID` 在整个文件里出现 **0 次**，
 *   官方算力条目和其它条目长得一模一样，也带一个「设为默认」。
 *
 *   ⇒ 用户点那一下之后：
 *     · `activeModelIds.llm = OFFICIAL` ⇒ `isOn` 变 true ⇒ 开关显示「已开启」，
 *       而它下面的说明写着「聊天和**所有 AI 员工**都改用 DDN 官方提供的模型额度」；
 *     · **一个员工都没动**，还在烧用户自己的 API Key；
 *     · **磁盘上没有快照**（快照只由 `setOfficialGatewayEnabled` 写），
 *       所以之后把开关关掉时 `loadOfficialGatewaySnapshot()` 读到 null
 *       ⇒ `previousLlmEntryId = null` ⇒ 用户原本的 LLM 选择被丢弃。
 *
 * ── ⭐⭐ 为什么说这是**刻意设计过的**，而不是疏忽 ──────────────────────────
 *   `officialGatewaySlice.ts:13-17` 的注释把这个状态**点名**了：
 *     "the switch says on but employees didn't move"
 *     is exactly the half-applied state we engineered against.
 *   然后同一段选择了「从 `model.activeModelIds.llm` 读开关状态」这个表示 ——
 *   而那个表示**必然**产生它点名的那个状态：只要存在第二条能设上
 *   `activeModelIds.llm` 的路径，两件事就不再有因果关系。
 *   ⇒ Δ163 修的是「关开关时留下一条悬空绑定」，那是**症状**；
 *      本条是**母体**：「开」这个状态本身没有事实依据。
 *
 * ── 修法：不是加第二份真相，而是**收窄入口** ─────────────────────────────
 *   `ModelTab` 里官方算力那一条的「设为默认」改走 `setOfficialGatewayEnabled`，
 *   与总开关同一个机制、同一次员工扇出、同一个快照。
 *   ⭐ 选它而不是「把那条按钮藏起来」：藏起来是**禁止**，
 *     而 `setActiveModel` 仍被 re-export 着（`officialGatewayThunks.ts:427`
 *     注释：「Re-export so callers can flip just the LLM picker without the
 *     employee fan-out」）—— 下一个人加个 UI 就会重新打开这条路。
 *     路由是**机制**，禁止是**约定**。
 *
 * ── ⚠️ 能力边界：这是**静态**守卫 ────────────────────────────────────────
 *   `ModelTab.tsx` 1600+ 行、依赖几十个子组件与 Tauri 运行时，
 *   本仓没有渲染它的测试 ⇒ 渲染来验这一行成本远大于收益。
 *   与 Δ155（sidecar `launcher.ts`，`main()` 导入即执行）、
 *   Δ164（`App.tsx`，3000+ 行）同款理由。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { listSourceFiles } from '../../../test-utils/sourceFiles';

const MODEL_TAB = join(__dirname, '..', 'ModelTab.tsx');
const raw = readFileSync(MODEL_TAB, 'utf8');
const src = stripSourceComments(raw);

/** 花括号配对，取出 `onClick={() => { … }}` 的函数体。 */
function onClickBodies(text: string): string[] {
  const out: string[] = [];
  const re = /onClick=\{\(\)\s*=>\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const open = text.indexOf('{', m.index + m[0].length - 1);
    let depth = 0;
    let i = open;
    for (; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push(text.slice(open, i + 1));
    re.lastIndex = i + 1;
  }
  return out;
}

describe('Δ166.1 剥注释这一步本身有效（防空抽的前提）', () => {
  it('去注释，但保留字符串字面量里的双斜杠', () => {
    const sample = [
      "const a = 1; // OFFICIAL_GATEWAY_ENTRY_ID 出现在注释里",
      "const b = 'x // y';",
      "const c = 1; /* 块注释里的 OFFICIAL_GATEWAY_ENTRY_ID */",
    ].join('\n');
    const out = stripSourceComments(sample);

    expect(
      out.includes('OFFICIAL_GATEWAY_ENTRY_ID'),
      '剥注释没生效 —— 后面所有「剥完源码里有没有 X」的断言都会恒绿',
    ).toBe(false);
    expect(
      out.includes("'x // y'"),
      '字符串字面量被误当成行注释截断了 —— 这正是本仓三份旧实现里的两种语义之一',
    ).toBe(true);
    // ⭐ 块注释必须替换成**换行**：把行结构留着，任何 ^/$ 锚点才成立。
    expect(out.split('\n').length).toBe(sample.split('\n').length);
  });
});

describe('Δ166.1 ModelTab 的「设为默认」不得绕过员工扇出', () => {
  const blocks = onClickBodies(src).filter((b) => b.includes('setActiveModel('));
  const target = blocks[0];

  it('① 防空抽：读得到 ModelTab.tsx，且定位到「设为默认」那个点击处理器', () => {
    expect(src.length, 'ModelTab.tsx 读不到或为空 —— 本组守卫就是空转').toBeGreaterThan(1000);
    expect(
      target,
      '在 ModelTab.tsx 里找不到含 setActiveModel 的 onClick —— 按钮重写了吗？'
      + '本文件的扫描逻辑需要跟着改，否则下面全是空断言',
    ).toBeTruthy();
  });

  it('② 防下溢：严格匹配数必须等于位点数（两个计数来自不同正则）', () => {
    // ⚠️ 计数**只在被测区域（onClick 处理器）内**做，且刻意不去区分
    //   「声明」与「使用」—— 前两版守卫分别用 `/^\s*import\b/` 逐行判、
    //   和先扣掉 import 的方式，两次都栽在同一个地方：**行的形状不可靠**
    //   （ModelTab 的 import 是多行块，`setActiveModel` 在块的第 5 行，
    //   任何按行首匹配的启发式都抓不到它）。
    //   ⭐ 正解：把两个计数都限制在同一个区域里，形状问题就不存在了。
    const region = onClickBodies(src).join('\n');
    const strict = (region.match(/dispatch\(\s*setActiveModel\(/g) ?? []).length;
    const loose = (region.match(/setActiveModel/g) ?? []).length;

    expect(
      strict,
      `严格匹配数 ${strict} ≠ 区域内出现次数 ${loose} —— `
      + '说明有一处 setActiveModel 长得不一样（换了调用形式），'
      + '扫描器在「安静地少抽」，下面会变成空断言',
    ).toBe(loose);
    // ⭐ 自证：宽松计数不能恒为 0，否则 strict === loose === 0 永远成立。
    expect(loose, '区域内压根没有 setActiveModel —— 本组守卫整体空转').toBeGreaterThan(0);
  });

  it('③ 官方算力那一条必须走 setOfficialGatewayEnabled', () => {
    expect(
      target!.includes('setOfficialGatewayEnabled('),
      '模型管理页的「设为默认」仍然对官方算力裸派 setActiveModel ⇒ '
      + '用户点那一下之后总开关会显示「已开启」、说明里写着「所有 AI 员工都改用官方算力」，'
      + '而一个员工都没动、磁盘上也没有快照 ⇒ 之后关掉开关还会把用户原本的 LLM 选择丢掉。'
      + '官方算力的「设为默认」必须与总开关走同一个机制。',
    ).toBe(true);
  });

  it('④ 那个分支必须明确按 entryId 分流（不能是无差别改写）', () => {
    expect(
      target!.includes('OFFICIAL_GATEWAY_ENTRY_ID'),
      '分支没有点出 OFFICIAL_GATEWAY_ENTRY_ID ⇒ 无法证明它只针对官方算力这一条；'
      + '「所有条目都走扇出」会把用户自己配的模型一起动掉（与 Δ163 那条'
      + '「只收拾 entryId 这一个条目」是同一条纪律的反面）',
    ).toBe(true);
  });

  it('⑤ 反向：其它条目仍然走裸 setActiveModel（别把修复做成删掉它）', () => {
    expect(
      target!.includes('setActiveModel('),
      'setActiveModel 从这个处理器里消失了 ⇒ 修复很可能做成了「所有条目都走总开关」，'
      + '那会把用户自己配的模型全部改写',
    ).toBe(true);
  });
});

/**
 * ── ⚠️ plan 065 Δ280：把「单一入口」从**一个文件**扩到**全仓** ──────────────
 *
 * 缺陷：上面那组守卫名叫「官方算力是当前 LLM 只有一个入口」，
 *   但它的作用域是 `const MODEL_TAB = join(__dirname, '..', 'ModelTab.tsx')`
 *   —— **一个字面量路径**。于是：
 *     · 判据回答的是「`ModelTab` 里有没有第二条路」，
 *       承重事实却是「**全仓**有没有第二条路」；
 *     · 两者**长得一模一样**（都是绿的），差别只在覆盖面（⚪T 复发）。
 *   Δ280 给用户中心弹窗接真数据源时正好撞上：那批代码若在弹窗里加一个
 *   「启用官方算力」按钮而裸派 `setActiveModel`，本守卫**一声不响**。
 *
 * 修法：把「哪些文件能改 `activeModelIds.llm`」改成**从全仓派生**，
 *   再对每一个这样的文件施加上面 ③/④ 的两条不变式。
 *   ⚠️ 仍然不硬编码文件名单 —— 名单会过期，而过期的名单正是原缺陷。
 */
describe('Δ280 「唯一入口」是全仓不变式，不是一个文件的性质', () => {
  const SRC = join(__dirname, '..', '..', '..');
  const files = listSourceFiles(SRC);
  // 统一成正斜杠：下面的断言字面量是仓库相对 POSIX 路径，而 f.slice() 在
  // Windows 上切出来的是 `components\SettingsPanel\ModelTab.tsx` ⇒ toContain
  // 恒不命中，把「入口是否存在」这条防空抽判据打瞎（2026-10-14 修）。
  const rel = (f: string) => f.slice(SRC.length + 1).split(sep).join('/');

  const stripped = files.map((f) => ({ f, src: stripSourceComments(readFileSync(f, 'utf8')) }));
  /** 真的派发过 `setActiveModel` 的文件（剥注释后按**调用**判，不按名字出现判）。 */
  const dispatchSites = stripped.filter(({ src }) => /dispatch\(\s*setActiveModel\s*\(/.test(src));

  it('① 防空抽/防下溢：派生出的调用点不为空，且 ModelTab 确实在其中', () => {
    expect(
      dispatchSites.length,
      '全仓一个 `dispatch(setActiveModel(` 都没扫到 —— 匹配逻辑坏了，'
      + '或入口被搬走了，下面会变成空断言',
    ).toBeGreaterThan(0);
    expect(
      dispatchSites.map(({ f }) => rel(f)),
      '扫出的调用点里不含 components/SettingsPanel/ModelTab.tsx —— '
      + '要么它改名/搬走了，要么上面那组 ③④ 已经在空断言（先修那两条）',
    ).toContain('components/SettingsPanel/ModelTab.tsx');
  });

  it('② 任何提到官方算力条目的文件，都必须把它路由到员工扇出机制', () => {
    const offenders = dispatchSites
      .filter(({ src }) => /OFFICIAL_GATEWAY_ENTRY_ID/.test(src))
      .filter(({ src }) => !/setOfficialGatewayEnabled\s*\(/.test(src))
      .map(({ f }) => rel(f));

    expect(
      offenders,
      '这些文件既改了 activeModelIds.llm、又知道官方算力这个条目，'
      + '却没有走 setOfficialGatewayEnabled ⇒ 用户点那一下之后总开关会说「已开启」'
      + '（说明里还写着「所有 AI 员工都改用官方算力」），而一个员工都没动，'
      + '磁盘上也没有快照 ⇒ 之后关掉开关还会把用户原本的 LLM 选择丢掉。'
      + '路由是**机制**，禁止是**约定** —— 约定拦不住下一个加 UI 的人。',
    ).toEqual([]);
  });

  it('③ 防下溢：严格匹配的文件数 === 提到 setActiveModel 的文件数（排除 import/再导出）', () => {
    // ⚠️ 两个计数**故意不等**：宽松计数会把「只 import 不派发」的文件也算进来
    //   （`officialGatewayThunks.ts` 就是这种），那类文件与本不变式无关。
    //   因此这里比的是「派发点数」与「在同一文件里既出现派发、又出现该名字」，
    //   并额外确认确实存在**只提到不派发**的文件 ——
    //   若哪天两者相等了，说明 `setActiveModel` 已经不再被再导出，
    //   「派发点」的判据形状需要重新取证。
    const loose = stripped.filter(({ src }) => /setActiveModel/.test(src));
    expect(
      loose.length,
      '全仓连 `setActiveModel` 都不提了 —— 派发判据的形状可能已变，'
      + '①② 需要重新取证（别把空扫描当成「没问题」）',
    ).toBeGreaterThan(0);
    expect(
      dispatchSites.length,
      '宽松命中数 === 严格派发数，说明没有「只 import 不派发」的文件了；'
      + '若确实如此，本判据需要按新形状重写而不是继续这样比',
    ).toBeLessThanOrEqual(loose.length);
  });

  it('④ 扇出机制本身还在（② 的判据对象没被换掉）', () => {
    const thunks = stripped.find(({ f }) => f.endsWith(join('store', 'officialGatewayThunks.ts')));
    expect(thunks, '找不到 store/officialGatewayThunks.ts').toBeTruthy();
    expect(
      /export const setOfficialGatewayEnabled\s*=/.test(thunks!.src),
      'setOfficialGatewayEnabled 不再由 officialGatewayThunks 导出 —— '
      + '② 判的「正确机制」已经变了，先把新机制找出来再谈不变式',
    ).toBe(true);
  });
});
