/**
 * plan 065 Δ183 —— v1.0.27 v7「per-session override」整簇的**接线表**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * 这一簇有 7 个字段。机械扫描的结论是：**5 个是活的，2 个完全只写不读**。
 *
 * | 字段 | reducer | dispatch | 读者 | 结论 |
 * |---|---|---|---|---|
 * | `reasoningOn` / `thinkingLevel` / `goalId` / `allowBrowser` / `alwaysApprove` | ✔ | ✔ | ✔ | 活的 |
 * | **`chatParamsOverride`** | ✔ | **✘ 0** | **✘ 0** | ⭐ 只写不读 |
 * | **`modelOverride`** | ✔ | **✘ 0** | **✘ 0** | ⭐ 只写不读 |
 *
 * 而它们的注释都声称自己参与了实际链路（`sessionSlice` 原文：
 * 「beats character-level (L2) **in resolveChatParams**」）。
 * `resolveChatParams` 的 L4（第 4）参数**有实现、有 12 条用例**，
 * 但唯一的生产调用方 `client.ts::buildRequest` **只传 3 个参数**。
 *
 * ── ⭐ 撞名（本文件最要紧的一条断言）────────────────────────────────
 * 全仓 grep `modelOverride` 会得到「有 9 处读」的错觉 ——
 * 那些读的是 `services/llm/dispatch.ts` 的 `llmComplete` 入参
 * `{ entryId: string }`，与会话字段的 `string | null` **是同名的两个东西**。
 * ⭐ 与 Δ177 的 `insufficient_quota` 撞名同族：**撞名让 grep 给出假的安全感**。
 * （安全性由类型系统兜底：把 `string` 塞进 `{entryId}` 会被 tsc 拦下。）
 *
 * ── 本文件的取舍 ────────────────────────────────────────────────────
 * **登记而不删**：L4 是设计好的能力，接通与否是产品/交互面取舍；
 * 删掉要连带 6 条用例。本轮把「比代码更自信的注释」改成真相，
 * 并把「此刻必须仍然没接通」钉成可执行断言（谁接通谁会红）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments as stripComments } from '../../test-utils/stripSourceComments';

const SRC_ROOT = path.resolve(__dirname, '../..');

/** v1.0.27 v7 整簇。 */
const CLUSTER = [
  'reasoningOn',
  'thinkingLevel',
  'goalId',
  'allowBrowser',
  'alwaysApprove',
  'chatParamsOverride',
  'modelOverride',
] as const;

/**
 * 刻意**不**接线的字段，逐个写明理由。
 *
 * 存在的意义与账本 `DELIBERATELY_UNMAPPED` 一样：逼你把
 * 「**知道它没接**」记成一个**决定**，而不是「忘了」。
 */
const DELIBERATELY_UNWIRED: Record<string, string> = {
  chatParamsOverride:
    'v1.0.27 v7 设计了 L4 层（resolveChatParams 第 4 参，有 12 条用例），'
    + '但 buildRequest 只传 3 个参数 ⇒ 无喂入点；「以本会话为准」toggle 无 UI、'
    + 'action 从未被 dispatch。接通属产品/交互面取舍，本轮刻意不做',
  modelOverride:
    '同 chatParamsOverride：reducer+导出在，从未 dispatch，无读者。'
    + '注意与 dispatch.ts 的 llmComplete 入参 {entryId} 撞名但不是同一个东西',
};

/**
 * ⭐⭐ **撞名**登记：这些名字在 `store/` 之外**也**存在，但**不是同一个东西**。
 *
 * 本文件的第一版就是在这里翻车的：它用「`store/` 之外有没有出现这个名字」
 * 来判断接线状态，而 `modelOverride` 因撞名在 `store/` 外有 **9 处**命中
 * ⇒ 天真判断得出「已接通」的**错误结论**。
 * ⇒ 撞名字段必须**显式登记**，其「未接线」结论改由**类型口径**证明
 * （见下面的 `撞名` 那条测试 + tsc 的类型约束）。
 */
const COLLIDING_NAME: Record<string, string> = {
  modelOverride:
    'services/llm/dispatch.ts:60/79 与 services/knowledgeBase/embedding.ts:88 的 '
    + 'modelOverride 是 llmComplete 的入参 {entryId}，与会话字段的 string|null '
    + '是同名的两个东西；grep 名字会得到「9 处读」的错觉',
};

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      if (statSync(p).isDirectory()) {
        if (n !== 'node_modules') walk(p);
        continue;
      }
      if (/\.(ts|tsx)$/.test(n)) out.push(p);
    }
  };
  walk(SRC_ROOT);
  return out;
}

const FILES = sourceFiles();

/**
 * 某字段的**接线证据**：在 `store/` 之外（且非测试）的出现点。
 *
 * ⭐⭐ **必须同时数两种标识符**（M55 的教训）：接线代码里出现的往往是
 * **action 名**而不是字段名 ——
 * `dispatch(setSessionChatParamsOverride({ sessionId, override }))`
 * 里**一个 `chatParamsOverride` 字样都没有**。
 * 第一版只扫字段名 ⇒ 加了 dispatch 之后守卫**照样全绿**（实测 M55）。
 * ⇒ 判据 = `字段名` ∪ `set[A-Za-z]*<首字母大写的字段名>`。
 *
 * `store/` 里的是**定义**（字段声明 / 默认值 / reducer），不是接线证据。
 */
function outsideStoreOccurrences(field: string): string[] {
  const actionRe = new RegExp(String.raw`set\w*${field[0].toUpperCase()}${field.slice(1)}\b`);
  const out: string[] = [];
  for (const f of FILES) {
    const rel = path.relative(SRC_ROOT, f);
    if (rel.startsWith('store' + path.sep) || rel.includes('__tests__')) continue;
    const src = stripComments(readFileSync(f, 'utf-8'));
    if (!src.includes(field) && !actionRe.test(src)) continue;
    src.split('\n').forEach((l, i) => {
      if (l.includes(field) || actionRe.test(l)) out.push(`${rel}:${i + 1}`);
    });
  }
  return out;
}

describe('Δ183 per-session override 接线表', () => {
  it('⚠️ 防空抽 + ⭐ 反向对照：扫描器必须能看见**已接通**字段', () => {
    // ⭐ 没有这条，「chatParamsOverride 0 处出现」可能是**扫描器坏了**，
    //   而下面那条破坏点会因此恒为绿 —— 与 Δ170「自证要合成夹具」同源。
    expect(FILES.length, '扫不到源文件 —— SRC_ROOT 漂了').toBeGreaterThan(100);
    for (const wired of ['reasoningOn', 'thinkingLevel', 'goalId', 'allowBrowser', 'alwaysApprove']) {
      expect(
        outsideStoreOccurrences(wired).length,
        `扫描器坏了：连已接通的 ${wired} 在 store/ 之外都找不到 —— `
        + '此时「未接通」的结论全部不可信，先查扫描器',
      ).toBeGreaterThan(0);
    }
  });

  it('⚠️ 破坏点：每个字段的接线状态必须与登记一致', () => {
    const drift: string[] = [];
    for (const field of CLUSTER) {
      const hits = outsideStoreOccurrences(field);
      const expectedUnwired = field in DELIBERATELY_UNWIRED;
      // ⚠️ 撞名字段**不能**用「store/ 之外有没有这个名字」来判 ——
      //    那个判据对它恒为「已接通」（见 COLLIDING_NAME 的注释）。
      //    它的未接线结论由下面那条「撞名」测试用**类型口径**证明。
      if (expectedUnwired && !(field in COLLIDING_NAME) && hits.length > 0) {
        drift.push(`${field}：登记为「刻意不接线」，但 store/ 之外出现了 ${hits.length} 处 `
          + `[${hits.slice(0, 3).join(' ')}] ⇒ 缺口已关闭，去更新登记并重新评估语义`);
      }
      if (!expectedUnwired && hits.length === 0) {
        drift.push(`${field}：本文件登记为「已接通」，但 store/ 之外 0 处出现 `
          + '⇒ 它也掉线了（要么补接线，要么登记）');
      }
    }
    expect(drift, `接线状态漂移：\n  ${drift.join('\n  ')}`).toEqual([]);
  });

  it('⭐⭐ 撞名：会话口径的字段**没有任何**读者，且撞名必须真实存在', () => {
    for (const [ field, why ] of Object.entries(COLLIDING_NAME)) {
      // ① 撞名 carve-out 必须是**承重**的：这个名字在 store/ 之外确实存在。
      //    不然「登记成撞名」就成了逃逸口。
      expect(
        outsideStoreOccurrences(field).length,
        `${field} 登记为「撞名」，但 store/ 之外一处都没有 ⇒ 这个 carve-out 是多余的，`
        + '按普通字段处理（否则登记就成了逃逸口）',
      ).toBeGreaterThan(0);
      // ② 但**会话口径**的成员读取一处都不能有。
      const sessionScoped = new RegExp(
        String.raw`(?:\bsession\b|\bs\b|\btarget\b|\bactiveSession\b|\bcurrentSession\b|\bstate\b)`
        + String.raw`\s*\??\.\s*${field}\b`,
      );
      const offenders: string[] = [];
      for (const f of FILES) {
        const rel = path.relative(SRC_ROOT, f);
        if (rel.startsWith('store' + path.sep) || rel.includes('__tests__')) continue;
        const src = stripComments(readFileSync(f, 'utf-8'));
        if (sessionScoped.test(src)) offenders.push(rel);
      }
      expect(
        offenders,
        `${field} 在 store/ 之外出现了**会话口径**的成员读取 ⇒ 它其实已接通，`
        + `登记要更新。原因（撞名说明）：${why}`,
      ).toEqual([]);
    }
  });

  it('登记必须写明理由 —— 空理由会让下一个人以为可以随便删', () => {
    for (const [ field, why ] of Object.entries(DELIBERATELY_UNWIRED)) {
      expect(why, `${field} 缺理由`).toBeTruthy();
      expect(why.length, `${field} 的理由太短`).toBeGreaterThan(20);
    }
    for (const [ field, why ] of Object.entries(COLLIDING_NAME)) {
      expect(why, `${field} 缺撞名说明`).toBeTruthy();
      expect(why.length, `${field} 的撞名说明太短`).toBeGreaterThan(20);
      // 撞名必须登记在「刻意不接线」里 —— 反过来（接通了却撞名）也要求写明。
      expect(
        DELIBERATELY_UNWIRED,
        `${field} 登记为撞名，却不在 DELIBERATELY_UNWIRED 里 —— 两种登记必须成对`,
      ).toHaveProperty(field);
    }
    for (const field of CLUSTER) {
      if (field in DELIBERATELY_UNWIRED) continue;
      expect(
        DELIBERATELY_UNWIRED,
        `${field} 既不在「刻意不接线」里、又没被本文件列为接通 —— 登记不完整`,
      ).not.toHaveProperty(field);
    }
  });

  it('⭐⭐ 撞名：`modelOverride` 在 dispatch.ts 里必须是 `{entryId}` 口径', () => {
    // ⭐ 同名两个东西。若哪天有人把 session 的 `string` 塞进
    //   `llmComplete` 的 `{entryId}`，tsc 会红（类型不同）；
    //   但反过来「grep 到 9 处读」的**错觉**只有本条能拆。
    const dispatchSrc = stripComments(
      readFileSync(path.resolve(SRC_ROOT, 'services/llm/dispatch.ts'), 'utf-8'),
    );
    expect(
      dispatchSrc,
      'dispatch.ts 里 modelOverride 已经不是 {entryId} 口径 ⇒ 撞名说明已变，重评本条',
    ).toMatch(/modelOverride\?:\s*\{\s*entryId/);
    // 会话字段的口径是 `string | null`
    const sessionSrc = stripComments(
      readFileSync(path.resolve(SRC_ROOT, 'store/sessionSlice.ts'), 'utf-8'),
    );
    expect(sessionSrc, 'sessionSlice 的 modelOverride 口径变了').toMatch(
      /modelOverride\?:\s*string\s*\|\s*null/,
    );
  });
});

describe('Δ183 L4 层：resolveChatParams 的生产喂入点', () => {
  /** 抽出生产侧每个 `resolveChatParams(` 调用点的实参数。 */
  function callSites(): Array<{ rel: string; line: number; args: string[] }> {
    const out: Array<{ rel: string; line: number; args: string[] }> = [];
    for (const f of FILES) {
      const rel = path.relative(SRC_ROOT, f);
      if (rel.includes('__tests__')) continue;
      const src = stripComments(readFileSync(f, 'utf-8'));
      let from = 0;
      for (;;) {
        const at = src.indexOf('resolveChatParams(', from);
        if (at === -1) break;
        // 跳过函数**声明**本身（`export function resolveChatParams(`）
        const before = src.slice(Math.max(0, at - 30), at);
        if (/function\s+$/.test(before)) { from = at + 1; continue; }
        const open = src.indexOf('(', at);
        let depth = 0, end = open;
        for (let i = open; i < src.length; i += 1) {
          if (src[i] === '(') depth += 1;
          else if (src[i] === ')') { depth -= 1; if (depth === 0) { end = i; break; } }
        }
        out.push({
          rel,
          line: src.slice(0, at).split('\n').length,
          args: src.slice(open + 1, end).split(',').map(s => s.trim()).filter(Boolean),
        });
        from = at + 1;
      }
    }
    return out;
  }

  it('⚠️ 防空抽：生产侧至少有一个调用点（否则下面恒真）', () => {
    const sites = callSites();
    expect(
      sites.length,
      '找不到生产侧 resolveChatParams 调用点 —— 提取逻辑或路径漂了，先确认再改这条测试',
    ).toBeGreaterThanOrEqual(1);
  });

  it('⚠️ 破坏点：L4（sessionOverride）此刻必须**仍然**没有生产喂入点', () => {
    // 登记表里 chatParamsOverride 的理由写的是「buildRequest 只传 3 个参数」。
    // 谁哪天接上了 L4，这条会红 —— 提示去更新登记并**重新评估语义**
    // （L4 一旦生效，优先级会从「3 层」变成「4 层」）。
    const fed = callSites().filter(s => s.args.length >= 4);
    expect(
      fed.map(s => `${s.rel}:${s.line}（传了 ${s.args.length} 个参数）`),
      'L4 已经有生产喂入点了 ⇒ 缺口关闭：去更新 DELIBERATELY_UNWIRED，'
      + '并检查 chatParamsOverride / modelOverride 是否也接上了',
    ).toEqual([]);
  });

  /* ── plan 065 Δ254：不得把用户领到一个**不存在的 UI** ───────────────────
   *
   * ── 缺陷（本文件所属那一簇的「外溢」） ───────────────────────────────
   *   `CurrentModelBadge.tsx` 的注释写着「users get to it via the chat-input
   *   ModelPicker (the dropdown next to the send button)」。查实那个下拉**不存在**：
   *     · `ChatInputActions.tsx` 的「删除项（v6 → v7）」明写着「模型 dropdown…重复」
   *       与「4 个 popover（…/ModelPickerPopover/…）整批删」；
   *     · 真正渲染的是 📎 / 📁 / 🧠思考 / 🔓授权 / ➕ / 🎙mic，**没有模型下拉**；
   *     · `components/chat/ModelPicker.tsx` 组件仍在但**零生产引用** ——
   *       且那是 **2026-08-22 用户亲自拍板保留**的（`⚠ DO NOT DELETE` banner），
   *       刻意不挂，**不是漏删、不是死代码**。
   *
   * ── ⚠️⚠️ 2026-11-06 用户拍板：这条的口径**变了**（plan 094 W3） ──────────
   *   用户批注 ③：「改成『模型』下拉框，放到输入框的位置吧」
   *   ⇒ **「聊天输入区没有模型下拉」这个前提已被用户推翻**：
   *     模型下拉**回到**输入区（挂在 composer 的 `rightToolbar` 上）。
   *   ⇒ 但「**只有一份实现**」这条**仍然成立，而且更重要了**：
   *     输入区多了一个模型入口，若同时存在两份模型弹窗
   *     （一份在工具条、一份在别处），改模型会出现两个落点 ⇒ 真相分裂。
   *   ⇒ 所以这里**改口径，不删测试**：
   *     「输入区**不渲染**任何模型选择器」
   *        ⇒「模型选择器**只有 `ModelPickerPopover` 一份**，且 `ChatInputActions`
   *           **不**自带模型下拉（它由宿主挂载，避免两份）」。
   *
   *   ⚠️ 教训保留：「不得提到 X」不是可判的；**「X 有且只有一份」才是**。
   */
  describe('Δ254 + plan094 聊天输入区的模型选择器：唯一一份，且不再挂在顶栏', () => {
    const BADGE_REL = 'stage/components/CurrentModelBadge.tsx';
    const PICKER_REL = 'components/chat/ModelPicker.tsx';
    const ACTIONS_REL = 'components/common/ChatInputActions.tsx';
    const CEO_CHAT_REL = 'stage/components/ceo-chat.tsx';
    const POPOVER_REL = 'components/chat/ModelPickerPopover.tsx';

    /** 组件文件里有没有「刻意保留、勿删」的声明。 */
    function hasKeepBanner(rel: string): boolean {
      return /DO NOT DELETE|保留待用|暂不删除/.test(
        readFileSync(path.join(SRC_ROOT, rel), 'utf8'),
      );
    }

    /** 全仓**生产代码**里对该组件的真实引用（import / JSX），剥注释、不算自身定义。 */
    function productionRefs(componentName: string): number {
      const own = path.resolve(SRC_ROOT, componentRelOf(componentName));
      const all: string[] = [];
      (function walk(dir: string): void {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
          else if (/\.(ts|tsx)$/.test(e.name) && !/__tests__|\.test\.|\.spec\./.test(p)) all.push(p);
        }
      })(path.join(SRC_ROOT, '..'));
      let n = 0;
      for (const f of all) {
        if (path.resolve(f) === own) continue;
        const body = stripComments(readFileSync(f, 'utf8'));
        if (new RegExp(`from\\s+['"][^'"]*${componentName}['"]`).test(body)
          || new RegExp(`<${componentName}[\\s/>]`).test(body)) n += 1;
      }
      return n;
    }

    function componentRelOf(name: string): string {
      for (const dir of [ 'components/chat', 'components/common', 'stage/components' ]) {
        const p = path.join(SRC_ROOT, dir, `${name}.tsx`);
        if (statSync(p, { throwIfNoEntry: false })) return `${dir}/${name}.tsx`;
      }
      return `__missing__/${name}.tsx`;
    }

    it('⚠️ 防空抽：三个被观察的文件都真的存在（否则下面恒真）', () => {
      for (const rel of [ BADGE_REL, PICKER_REL, ACTIONS_REL ]) {
        expect(statSync(path.join(SRC_ROOT, rel), { throwIfNoEntry: false }),
          `${rel} 不见了 ⇒ 先确认再改这条测试`).toBeTruthy();
      }
    });

    it('⚠️ 承重：ChatInputActions **不自带**模型选择器（模型 chip 由宿主挂载）', () => {
      // plan 094 W3 后的口径：模型下拉**回到**输入区，但**由宿主**
      // （ceo-chat 的 rightToolbar）挂载，`ChatInputActions` 自己不带 ——
      // 否则输入区会出现**两份**模型入口（改模型有两个落点 ⇒ 真相分裂）。
      const body = stripComments(readFileSync(path.join(SRC_ROOT, ACTIONS_REL), 'utf8'));
      expect(
        /<ModelPicker|<ModelPickerPopover/.test(body),
        'ChatInputActions 又自带模型选择器了 ⇒ 输入区可能有**两份**模型下拉，'
        + '请让宿主（ceo-chat 的 rightToolbar）独家挂载 CurrentModelBadge',
      ).toBe(false);
    });

    it('⚠️ 承重：模型选择器的实现**有且只有一份** = ModelPickerPopover', () => {
      // 「唯一实现」才是可判的判据（见本 describe 顶部的教训）。
      // `CurrentModelBadge`（工具条形态 + 员工设置）共用它 ⇒ 全仓只有这一份弹窗。
      const popoverRefs = productionRefs('ModelPickerPopover');
      expect(
        popoverRefs,
        'ModelPickerPopover 的生产引用数变了 ⇒ 出现了第二份模型弹窗？'
        + '请把所有模型入口收敛到 components/chat/ModelPickerPopover.tsx',
      ).toBeGreaterThan(0);
      // 另一个同名不同文件的组件（零引用、用户拍板保留）不能被误伤。
      expect(
        productionRefs('ModelPicker'),
        'ModelPicker 已经有生产引用了 ⇒ 它真被挂上了，'
        + '请把 CurrentModelBadge 的注释改成指向真实位置',
      ).toBe(0);
      expect(
        hasKeepBanner(PICKER_REL),
        'ModelPicker 顶部的「DO NOT DELETE / 保留待用」声明不见了 —— '
        + '那是 2026-08-22 用户拍板保留的证据，删掉它会让下一个人 `git rm` 掉一条用户决定',
      ).toBe(true);
    });

    it('⚠️ 承重：CEO 页顶栏**不再**渲染模型徽标（它搬进输入框了）', () => {
      // plan 094 W3：批注 ③「改成『模型』下拉框，放到输入框的位置吧」。
      // ⇒ 顶栏那段 JSX 必须删掉，否则**两个地方**都能改模型。
      // ⚠️ 判据必须**按段**取，不能全文件搜 `<CurrentModelBadge` ——
      //    工具条里**本来就要**有它（variant="composer"）。
      const code = stripComments(readFileSync(path.join(SRC_ROOT, CEO_CHAT_REL), 'utf8'));
      // UI 改版：CEO 会话头工具条整条删除（demo 批注），原 header 锚点
      // `className="min-w-0 flex-1"` 已不存在 ⇒ 改用消息区起点作为新锚点。
      const headerIdx = code.indexOf('className="flex-1 overflow-y-auto px-3 py-2 space-y-4"');
      const rightToolbarIdx = code.indexOf('rightToolbar={');
      expect(headerIdx, 'ceo-chat 的消息区结构变了 ⇒ 先确认再改这条测试').toBeGreaterThan(-1);
      expect(rightToolbarIdx).toBeGreaterThan(headerIdx);
      // 消息区段（原顶栏位置）与 rightToolbar 段之间不应出现 CurrentModelBadge。
      expect(
        code.slice(headerIdx, rightToolbarIdx),
        'ceo-chat 消息区又渲染了 CurrentModelBadge ⇒ 模型徽标回到了顶部，'
        + '与输入框里的模型下拉**重复**（用户 2026-11-06 批注 ③ 要求它搬进输入框）',
      ).not.toContain('<CurrentModelBadge');
      // 但**工具条里必须有它**（variant="composer"）—— 不能只删不建。
      expect(
        code.slice(rightToolbarIdx, rightToolbarIdx + 2500),
        'ceo-chat 的 rightToolbar 里没有 variant="composer" 的 CurrentModelBadge '
        + '⇒ 模型下拉没搬进输入框（用户批注 ③）',
      ).toContain('variant="composer"');
    });

    it('⚠️ ModelPickerPopover 仍是**共用**组件（员工设置也用它）', () => {
      // 兜底：模型弹窗不许被悄悄改成 CEO 专属（那会造成第二份实现）。
      const body = stripComments(readFileSync(path.join(SRC_ROOT, POPOVER_REL), 'utf8'));
      expect(body.length).toBeGreaterThan(0);
      const charSettings = stripComments(
        readFileSync(path.join(SRC_ROOT, 'stage/components/CharacterSettingsModal.tsx'), 'utf8'),
      );
      expect(
        /<ModelPickerPopover/.test(charSettings),
        '员工设置不再用共用模型弹窗了 ⇒ 出现了第二份模型弹窗风险',
      ).toBe(true);
    });

    it('⚠️ CurrentModelBadge 不得再出现那句**失效指引**的字面量', () => {
      // 判的是「把用户领过去的那句话」，不是「提到 ModelPicker」——
      // 注释完全**可以**讨论它（更正注释里就得提到）。
      const raw = readFileSync(path.join(SRC_ROOT, BADGE_REL), 'utf8');
      expect(
        /dropdown next to the\s*send button/i.test(raw),
        '又出现了「dropdown next to the send button」—— 那个下拉在 v6→v7 已删，'
        + '这句会把用户领到一个点不到的地方（真相：改模型在 设置 → 模型）',
      ).toBe(false);
    });

    it('⚠️ 更正后的注释应当指向**真实存在**的入口（设置 → 模型）', () => {
      const raw = readFileSync(path.join(SRC_ROOT, BADGE_REL), 'utf8');
      expect(
        /setActiveTab\('model'\)|设置\s*→\s*模型/.test(raw),
        '更正后的注释应当指向真实入口（`setActiveTab(\'model\')` / 「设置 → 模型」）',
      ).toBe(true);
      const slice = stripComments(readFileSync(path.join(SRC_ROOT, 'store/settingsSlice.ts'), 'utf8'));
      expect(
        /setActiveTab/.test(slice),
        'settingsSlice 里没有 setActiveTab ⇒ 注释指向的入口也是假的',
      ).toBe(true);
    });
  });
});
