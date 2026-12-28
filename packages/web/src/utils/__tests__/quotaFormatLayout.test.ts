/**
 * plan 065 Δ170 —— 共享的**纯函数**不许住在组件文件里。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────
 *   `formatQuota`（v1.0.28 就在那儿）与 Δ167 新增的 `quotaShortfallKind` /
 *   `quotaShortfall`，都声明在 `components/chat/OfficialQuotaPill.tsx`。
 *   于是一个**聊天药丸组件文件**成了三个界面的工具仓库：
 *     · `components/chat/OfficialQuotaPill.tsx`（聊天视图）
 *     · `components/SettingsPanel/AccountTab.tsx`（设置 → 账号）
 *     · `components/model-management/OfficialGatewaySwitch.tsx`（设置 → 模型管理）
 *   后两个只能 `import { formatQuota } from '../chat/OfficialQuotaPill'` ——
 *   ⭐ 那不是「复用」，是「散落」：工具的**位置**跟着第一个使用者的渲染需求走。
 *   后果都不是当下的报错，而是**将来**的三种漂移：
 *     · 改聊天组件时会顺手改到别的页面的数字格式，而两者毫无关系；
 *     · 想找「额度怎么显示」的人会在组件目录里翻，而不是在 `utils/`；
 *     · 组件一被删，工具跟着消失（它看起来像组件的一部分）。
 *
 * ── 修法与它**刻意不做**的事 ──────────────────────────────────────────
 *   搬到 `src/utils/quotaFormat.ts`，并**不从原处 re-export** ——
 *   再导一份等于**开第二个入口**，下一个人照旧路径 import 就又漂回去。
 *
 * ── 为什么这一条要写成**静态**守卫 ────────────────────────────────────
 *   这是**布局**不变式，不是行为不变式：它要回答的是「这段代码住在哪个文件」，
 *   而任何行为测试都答不了这个问题（函数被搬走时行为一模一样）。
 *   与 Δ155（sidecar `launcher.ts`）、Δ164（`App.tsx`）、Δ166（`ModelTab.tsx`）
 *   同款：渲染整棵组件树来验一行 import，成本远大于收益。
 *
 * ── ⭐ 剥注释复用公共件（Δ166 收敛出来的 `test-utils/stripSourceComments`）──
 *   本文件自己要数「哪些文件声明了这些符号」，而被数的文件**注释里可能写着它们**
 *   （`utils/quotaFormat.ts` 的 Δ170 说明里就逐个点名）⇒ 不剥注释的话计数会被
 *   注释满足。守卫因此先剥再数，并对剥这一步加断言。
 *
 *   ⚠️ 断言③**刻意用合成夹具**而不是拿某个源文件举例：首版写成
 *   「药丸文件注释里的 formatQuota 数 > 剥完的数」，首跑就红了 —— Δ170 把
 *   声明连同注释一起搬走，两个 `formatQuota` 全是代码，**前提当场作废**。
 *   教训同 Δ165：拿「某个文件的当前注释内容」当自证前提 = 自证本身会过期。
 *   ⇒ 夹具自己造注释，任何时候都在。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { listSourceFiles } from '../../test-utils/sourceFiles';

const SRC = join(__dirname, '..', '..');
const CANONICAL = join(SRC, 'utils', 'quotaFormat.ts');
const SYMBOLS = [ 'formatQuota', 'quotaShortfallKind', 'quotaShortfall', 'formatExpiryDate' ];

/**
 * 绝对路径 → **正斜杠、无前导分隔符**的仓库相对路径。
 *
 * ⚠️ 这段推理本文件里早就写对了（见 ④b 那条测试里的注释：「路径断言不该靠肉眼
 *   对斜杠」），但当时只在**一个**测试里用了个局部 `norm()`，另外三处
 *   （② / ④ / ⑥）仍然是裸的 `f.replace(SRC, '')`。
 *
 * ⚠️⚠️ 2026-10-14 实测踩到：局部 `norm()` 只剥 `/`，而 Windows 上
 *   `f.replace(SRC, '')` 留下的是**反斜杠**，于是 ② 那条
 *   `expect(d).toContain('utils/quotaFormat.ts')` 在 Windows 上恒红。
 *
 *   ⇒ 所以这里用 `path.relative`（天然正确）+ 显式统一成正斜杠，
 *     让路径断言与平台无关。**新增用例请一律用它，别再写 replace(SRC, '')。**
 */
const toRepoRel = (p: string) => relative(SRC, p).split(sep).join('/');

const files = listSourceFiles(SRC);

/**
 * 「就地复制了到期日格式化」的形态：`new Date(…nextExpiry…).toLocaleDateString(…)`。
 *
 * ⭐ **必须由 ⑥ 与 ⑥b 共用这一个常量**（Δ297 变异 T6 的教训）。
 * 各写一份字面量时，改坏 ⑥ 那份不影响 ⑥b ⇒「防空抽」夹具自证自洽、
 * 放走真正的缺陷 —— 一个为了防重复而写的守卫，自身内部就重复了同一套逻辑。
 */
const INLINE_EXPIRY_FORMAT_RE =
  /new Date\([^)]*nextExpiry[^)]*\)[\s\S]{0,80}?\.toLocale(DateString|String)\(/;

describe('Δ170 共享纯函数住在 utils/，不住在组件文件里', () => {
  it('① 防空抽：canonical 模块存在，且真的导出三个符号', () => {
    expect(readFileSync(CANONICAL, 'utf8').length).toBeGreaterThan(500);
    const src = stripSourceComments(readFileSync(CANONICAL, 'utf8'));
    for (const sym of SYMBOLS) {
      expect(
        new RegExp(`export (function|const|type) ${sym}\\b`).test(src),
        `utils/quotaFormat.ts 没有导出 ${sym} —— 搬错了地方？`,
      ).toBe(true);
    }
  });

  it(`② 防下溢：全仓**有且只有一处**声明这 ${SYMBOLS.length} 个符号（严格匹配 === 出现次数）`, () => {
    // ⚠️ Δ280：匹配**刻意不带 `export`** —— 首版写的是 `export (function|const)`，
    //   于是「在某个组件文件里复制一份、改名叫本地函数」这种**最常见的漂移**
    //   一个都数不到：本地函数没有 `export` 关键字。
    //   而那正是本条要拦的东西（复制品不会有人导出，它只是就地使用）。
    const declarations: string[] = [];
    for (const f of files) {
      const src = stripSourceComments(readFileSync(f, 'utf8'));
      for (const sym of SYMBOLS) {
        if (new RegExp(`(export\\s+)?(function|const)\\s+${sym}\\b`).test(src)) {
          declarations.push(`${toRepoRel(f)}:${sym}`);
        }
      }
    }
    expect(
      declarations.length,
      `声明点必须恰好 ${SYMBOLS.length} 个（每个符号一处），实际 ${declarations.length}：`
      + `${JSON.stringify(declarations)} —— 多出来的就是「第二个入口」，`
      + '将来必然与 canonical 漂移',
    ).toBe(SYMBOLS.length);
    for (const d of declarations) {
      expect(d, `${d} 不该是声明点；唯一处应是 src/utils/quotaFormat.ts`)
        .toContain('utils/quotaFormat.ts');
    }
  });

  it('③ 剥注释这一步本身有效：注释里出现符号名时不会被算成声明（合成夹具）', () => {
    // 夹具自己把符号名放进「行注释 / 块注释 / 代码」三处，任何时候都成立 ——
    // 不像首版那样依赖某个源文件**当前**的注释内容（Δ170 一搬走就作废）。
    const sym = 'formatQuota';
    const fixture = [
      `// import { ${sym} } from '../chat/OfficialQuotaPill';`,
      `/** 见 ${sym} 的说明 */`,
      `const use = (n: number) => ${sym}(n);`,
    ].join('\n');
    const count = (s: string) => (s.match(new RegExp(sym, 'g')) || []).length;

    expect(count(fixture), '夹具前提不成立：注释里应当出现符号名').toBe(3);
    expect(
      count(stripSourceComments(fixture)),
      '剥完必须只剩代码里那一处 —— 否则 ①②④ 的计数会被注释满足',
    ).toBe(1);
    expect(stripSourceComments(fixture)).toContain(`const use = (n: number) => ${sym}(n);`);
  });

  it('④ ⭐ 三个界面都必须从 utils/quotaFormat 取，不得从组件文件取', () => {
    const consumers = [
      'components/chat/OfficialQuotaPill.tsx',
      // 2026-10-03：设置页「账号与算力」（AccountTab）已删除，它的额度展示
      // 搬进了用户中心弹窗 ⇒ 第三个消费方换了宿主。名单里留着旧路径的话，
      // 下面那句 readFileSync 会直接 ENOENT，而 ⑤ 的在场对照也会永远红。
      'components/account/MemberBenefitsModal.tsx',
      'components/model-management/OfficialGatewaySwitch.tsx',
    ];
    for (const rel of consumers) {
      const src = stripSourceComments(readFileSync(join(SRC, rel), 'utf8'));
      // ⭐ 按**模块尾段**匹配，不按完整路径：真实历史形态是相对路径
      // `'../chat/OfficialQuotaPill'`，而首版正则要求路径里含
      // `components/chat/OfficialQuotaPill` ⇒ 恰好漏掉它本该拦的那一种
      // （已用 node 实测：三种写法里相对路径那一种 `no`）。
      const fromComponent = /import\s*\{[^}]*\b(formatQuota|quotaShortfall|quotaShortfallKind)\b[^}]*\}\s*from\s*'[^']*chat\/OfficialQuotaPill'/.test(src);
      expect(
        fromComponent,
        `${rel} 仍从聊天组件 import 额度工具 —— 那是「散落」不是复用，`
        + '共享纯函数的家在 src/utils/quotaFormat.ts',
      ).toBe(false);
      const fromUtils = /from\s*'[^']*utils\/quotaFormat'/.test(src);
      if (rel !== 'components/chat/OfficialQuotaPill.tsx') {
        expect(fromUtils, `${rel} 用了额度工具却没从 utils/quotaFormat import`).toBe(true);
      }
    }
  });

  it('④b ⭐⭐ 名单之外的新消费方也必须从 utils/quotaFormat 取（不靠白名单）', () => {
    // ⚠️ plan 065 Δ280：④ 原来是一份**硬编码消费方名单**，于是
    //   「用户中心弹窗」接真数据源时它压根不在名单里 —— 而那正是本条
    //   要拦的场景（判据的作用域小于它守护的范围，⚪T 复发）。
    //   症状极隐蔽：名单里的三个都合格，绿；新加的那份从组件里 import，绿。
    //
    // ⚠️⚠️ 首版把「这个文件从 utils/quotaFormat 导入了**点什么**」当成合格 ——
    //   那是**两种实现都成立**的交点（Δ152 同族）：一个文件完全可以
    //   「从 utils 拿 A、从聊天组件拿 B」而两条断言同时为真。
    //   变异 M7 就是这么溜过去的：④ 与 ⑤ 都红了，唯独 ④b 绿。
    //   ⇒ 必须**逐符号**核对：文件里出现的每个符号，都要在它的
    //     `import { … } from '…/utils/quotaFormat'` 名单里被点名。
    const users: string[] = [];
    const offenders: string[] = [];
    for (const f of files) {
      if (f === CANONICAL) continue;
      const src = stripSourceComments(readFileSync(f, 'utf8'));
      const used = SYMBOLS.filter((sym) => new RegExp(`\\b${sym}\\b`).test(src));
      if (used.length === 0) continue;
      users.push(toRepoRel(f));

      // 这个文件从 canonical 导入的符号集合（处理 `as` 别名）。
      const imported = new Set<string>();
      const importRe = /import\s*\{([^}]*)\}\s*from\s*'[^']*utils\/quotaFormat'/g;
      let im: RegExpExecArray | null;
      while ((im = importRe.exec(src)) !== null) {
        for (const part of im[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/)[0].trim();
          if (name) imported.add(name);
        }
      }
      const missing = used.filter((sym) => !imported.has(sym));
      if (missing.length > 0) offenders.push(`${toRepoRel(f)} 缺 ${missing.join('/')}`);
    }

    // 防空抽 / 防下溢：派生出来的消费方必须不少于 ④ 的硬编码名单。
    //
    // 2026-10-03：4 → 3。设置页「账号与算力」（AccountTab）已删除，
    // 它的额度展示搬进了 MemberBenefitsModal ⇒ **真的少了一个消费方**，
    // 不是扫描逻辑坏了（扫描列出的三个正是 ④ 名单里的三个，一一对得上）。
    // 这条判据的职责是「别让下面变成空断言」，3 仍然满足；
    // 若哪天真的少到 0 或符号被搬走，它照样会红 —— 职责没丢。
    expect(
      users.length,
      `全仓只扫出 ${users.length} 个消费方（${JSON.stringify(users)}）—— `
      + '要么符号被搬走了，要么剥离/匹配逻辑坏了，下面会变成空断言',
    ).toBeGreaterThanOrEqual(3);
    expect(
      offenders,
      '这些文件用到的额度符号没有逐个从 src/utils/quotaFormat 导入 —— '
      + '要么从组件文件里拿（散落），要么自己复制了一份（第二个入口）',
    ).toEqual([]);
  });

  it('⑤ 药丸文件不许 re-export 这三个符号（re-export 等于开第二个入口）', () => {
    // ② 数的是「声明点」，看不见 `export { x } from '...'` 这种**再导出** ——
    // 而再导出正是本文件头里写明「刻意不做」的那件事，不钉住就会漂回去。
    const src = stripSourceComments(readFileSync(join(SRC, 'components', 'chat', 'OfficialQuotaPill.tsx'), 'utf8'));
    const reExport = /export\s*\{[^}]*\b(formatQuota|quotaShortfall|quotaShortfallKind)\b[^}]*\}\s*from/.test(src);
    expect(
      reExport,
      'OfficialQuotaPill.tsx 又把额度工具再导出了一份 —— 下一个人照旧路径 import 就漂回去了',
    ).toBe(false);
  });

  it('⑥ ⭐⭐ 不得就地复制到期日的格式化（④b 的**反方向**，它对这类漂移恒真空过）', () => {
    // ⚠️⚠️ 为什么要补这一条：④b 守的是「**用到** formatExpiryDate 的文件，
    //   是否从 canonical import」。而真实漂移形态是**根本不提这个符号**：
    //   `OfficialGatewaySwitch.tsx` 两处写着
    //     `new Date(balance.nextExpiry).toLocaleDateString('zh-CN')`
    //   —— 文件里一次都没出现 `formatExpiryDate`，于是 ④b 的
    //   「用到的符号都要在 import 名单里」**一条都数不到**，绿。
    //
    //   ⭐ 这是「缺席断言落在两种实现交点」的又一例：④b 问的是
    //     「引用是否规范」，⑥ 问的是「**行为是否被复制**」——
    //     后者才是真正的不变式，前者对前者是必要不充分。
    //
    //   后果不只是重复：`formatExpiryDate` 对**非法时刻**回 `—`，
    //   而 `new Date('不是时刻').toLocaleDateString()` 渲染成
    //   **"Invalid Date"** 直接摆到用户脸上（Δ70「读不到 ≠ 0」的同一族，
    //   只是「读不到」在这里退化成了最糟的那种显示）。
    const offenders: string[] = [];
    for (const f of files) {
      if (f === CANONICAL) continue;
      const src = stripSourceComments(readFileSync(f, 'utf8'));
      // ⭐ 用**模块级共享**的 INLINE_EXPIRY_FORMAT_RE，不用就地再写一份。
      //   首版 ⑥ 与 ⑥b 各自持有一份**字面量副本** —— 于是变异 T6
      //   （把 ⑥ 的正则改坏）只动得着一份，⑥b 那份照样判得对 ⇒ **全绿**。
      //   ⭐⭐ 那正是 ⑥ 要拦的那类缺陷（同一套逻辑复制两份），
      //     只不过这次长在**守卫自己内部**：一个「防空抽」夹具，
      //     因为和被测对象不共享取值函数，**什么都没证明**。
      if (INLINE_EXPIRY_FORMAT_RE.test(src)) {
        offenders.push(toRepoRel(f));
      }
    }
    expect(
      offenders,
      '这些文件把到期日就地格式化了一遍 —— 到期日走共享的 formatExpiryDate（§10），'
      + '否则非法时刻会渲染成 "Invalid Date"',
    ).toEqual([]);

    // ⭐ **在场对照**：缺席断言必须配在场，否则「扫不出任何东西」与「没有违规」
    // 在输出上完全一样。共享函数自己 + 至少两个消费方必须真的在用它。
    //
    // ⚠️ 路径形态：这里统一走模块级的 `toRepoRel()`（正斜杠、无前导分隔符）。
    //   这段推理本文件早就写对了，但当时只在本条里用了局部 `norm()`，
    //   而且它只剥 `/` 不剥 `\` ⇒ Windows 上 ② 那条恒红。详见 toRepoRel 的注释。
    const users = files
      .filter(f => f !== CANONICAL)
      .filter(f => /\bformatExpiryDate\s*\(/.test(stripSourceComments(readFileSync(f, 'utf8'))))
      .map(toRepoRel);
    expect(
      users.length,
      `只有 ${users.length} 个消费方在用 formatExpiryDate（${JSON.stringify(users)}）—— `
      + '要么符号被搬走了，要么下面的在场对照已经失去意义（会变成空断言）',
    ).toBeGreaterThanOrEqual(2);
    // 本刀修掉的那两处必须在名单里，证明修复真的在位
    expect(users).toContain('components/model-management/OfficialGatewaySwitch.tsx');
    expect(users).toContain('components/account/MemberBenefitsModal.tsx');
  });

  it('⑥b ⑥ 自身有效：合成夹具里那段复制品会被抓到（防空抽）', () => {
    // 夹具自己造违规形态，不依赖任何源文件**当前**的内容
    // （Δ165：拿「某个文件的当前写法」当自证前提 = 自证本身会过期）。
    //
    // ⭐⭐ 这里**必须**复用 ⑥ 那个常量，不能就地再写一份字面量。
    //   首版各写一份，变异 T6 把 ⑥ 的正则改坏后 **⑥b 照样绿** ——
    //   防空抽夹具与被测对象不共享取值函数时，它证明的是「我那份正则自洽」，
    //   不是「⑥ 会抓到违规」。**判据与被测对象必须是同一个函数**（Δ289）。
    const bad = "const t = new Date(balance.nextExpiry).toLocaleDateString('zh-CN');";
    const good = 'const t = formatExpiryDate(balance.nextExpiry);';
    expect(
      INLINE_EXPIRY_FORMAT_RE.test(bad),
      '夹具前提不成立：违规写法应当被判为违规 —— ⑥ 的判据已经坏了，⑥b 正是为此存在',
    ).toBe(true);
    expect(INLINE_EXPIRY_FORMAT_RE.test(good), '合法写法（走共享函数）不该被判为违规').toBe(false);
  });
});
