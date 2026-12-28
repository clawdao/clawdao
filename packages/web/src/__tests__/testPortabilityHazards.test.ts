/**
 * fix-07 —— 测试代码里三个「**看起来对、只在特定条件下错**」的陷阱的仓库级守卫。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * 本轮（fix-07）清测试债时，**13 个失败文件里有 9 个**不是断言写错，而是同一类
 * 「量具在某个平台上失灵」：路径分隔符、CRLF、`vi.mock` 提升。每修一个都只花几分钟，
 * 但它们**都会**在下一个平台/换行设置/打包机上重新长出来 —— 因为它们不产生任何
 * 报错，只是在别人的机器上**静默地恒不匹配**。
 *
 * ⇒ 一次修九个文件是治标。本文件把这三类**编码成守卫**，让它们不能再悄悄回来。
 *
 * ── ⭐ 本文件自己遵守它要守的规矩 ────────────────────────────────────────
 *   ① 读源码时**一律**先 `.replace(/\r\n/g, '\n')`（规则 A 的正身）；
 *   ② 所有路径字面量都是 **POSIX**，所有 `path.relative()` 结果都过 `toPosix()`（规则 C 的正身）；
 *   ③ 每个探测器都有**在场对照**：拿一段合成的坏例子喂给它，必须报；拿一段
 *      合成的好例子喂给它，必须不报。
 *      —— 「判据在当前仓里恰好没命中」**不能**证明判据有效，只有合成正例能证明。
 *
 * ── 三条规则与它们各自的「静默」形态 ──────────────────────────────────────
 *
 * | 规则 | 陷阱 | 静默形态 |
 * |---|---|---|
 * | A `crlfAnchored` | 对**从磁盘读来的**内容用 `indexOf('\n\n')` 等 `\n` 锚点定位 | CRLF 文件里空行是 `\r\n\r\n`，`\n\n` 恒不命中 ⇒ 断言恒假，而**不报错** |
 * | B `mockFactoryTdz` | `vi.mock(path, factory)` 里引用了**之后**才声明的 `const` | vitest 会把 `vi.mock` 提升到文件顶部 ⇒ 工厂先跑 ⇒ `Cannot access 'x' before initialization`，或更糟：**悄悄拿到 undefined** |
 * | C `needsRepoRelNormalize` | 用 `path.relative()` / 切根串得到的路径去比对 **POSIX 字面量** | Windows 上得 `src\a.ts`、字面量是 `src/a.ts` ⇒ `endsWith`/`Map.get`/`toContain` 恒不命中 ⇒ 防空抽判据被打瞎（它本来是用来发现别的 bug 的） |
 *
 * ── 为什么 C 用「登记 + 豁免」而不是「一律要求归一」─────────────────────────
 * 规则 C 的前半段（从磁盘路径派生仓库相对路径）**本身不是错**，只有**拿它去比对
 * POSIX 字面量**才错；而「有没有拿去比对」靠正则判断不准，误报会把守卫变成噪音源，
 * 噪音源的下场是被人加豁免直到守卫失效。
 * ⇒ 折中：**只对确实拿它做比较的文件生效**，且每条豁免必须带理由（与
 *   `.file-length-exempt` / `.doc-links-exempt` 同一套纪律，见 AGENTS.md §10）。
 *
 * @see .test-portability-exempt
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

// `__dirname` = packages/web/src/__tests__ ⇒ `../..` 才是 packages/web。
// （⚠️ 这个层级算错时 `walk` 抛 ENOENT，整个 suite 收集到 0 个测试 ——
//   与 fix-07 里那两个 `new URL(import.meta.url).pathname` 的失败同形：
//   「路径算错」的典型表现是**静默地少跑**，而不是干脆报错。）
const ROOT = path.resolve(__dirname, '../..');   // packages/web
const SRC = path.join(ROOT, 'src');
const EXEMPT_FILE = path.join(ROOT, '.test-portability-exempt');

/** 相对 packages/web 的路径，统一成正斜杠（规则 C 的正身：两处形态必须一致）。 */
const toPosix = (p: string) => p.split(path.sep).join('/');

function walk(dir: string, out: string[] = []): string[] {
  for (const fn of readdirSync(dir)) {
    const p = path.join(dir, fn);
    if (statSync(p).isDirectory()) { walk(p, out); continue; }
    if (/\.test\.tsx?$/.test(fn)) out.push(p);
  }
  return out;
}

const TESTS = walk(SRC).map((abs) => ({ abs, rel: toPosix(path.relative(ROOT, abs)) }));

/**
 * 测试文件源码。**一律**先剥 CRLF —— 这不是洁癖：
 * 规则 A 的判据本身就靠 `'\n\n'` / `/\n\n/` 这类 `\n` 锚点识别代码，
 * 若拿到的还是 CRLF 原文，守卫会**把自己写成第二个受害者**。
 */
const SOURCE = new Map<string, string>(
  TESTS.map((t) => [t.rel, readFileSync(t.abs, 'utf8').replace(/\r\n/g, '\n')]),
);

// ══════════════════════════════════════════════════════════════════════════
// 规则 A —— 对从磁盘读来的内容用 `\n` 锚点定位
// ══════════════════════════════════════════════════════════════════════════

/**
 * 出现过的「把 CRLF 归一掉」的写法，任一即可。
 *
 * ⚠️ 这里**必须是一条正则里的 `|`**，不能写成 `const X = /a/ || /b/`：
 *   `RegExp` 对象恒为真值，`||` 会**短路返回第一个操作数**，后面的分支
 *   永远不会被求值 —— 写起来像「或」，行为上是「取其一」。
 *   （第一版就是这么写的，合成正例当场把它打出来：`/\r?\n/g` 那条命中了，
 *    `/\r\n/g` 那条却形同不存在。）
 * `\??` = 字面问号可选 —— 于是 `/\r?\n/` 与 `/\r\n/` 两种写法一条盖住。
 */
const CRLF_NORMALIZED = /\.(?:replace|split)\(\s*\/\\r\??\\n\/(?:[gG]|\s*\))/;

/**
 * 命中即危险：`indexOf('\n\n')` / `lastIndexOf('\n\n')` / 匹配 `\n\n` 的正则。
 *
 * ⭐ 只收 `indexOf` / `lastIndexOf` / `match` / `test` / `exec`，**不收 `split`**：
 *   `split('\n\n')` 在 SSE fixture 上是正确用法（数据与模式同源，都是内存里的
 *   `'\n\n'` 字面量，不存在分隔符不一致）。把 `split` 也收进来，就是把
 *   「构造出来的数据」与「从磁盘读来的数据」混为一谈 —— 那正是本条最初
 *   唯一命中的那个文件的实际情况（实测命中 1 个，全是误报）。
 */
const BARE_NEWLINE_ANCHOR =
  /(?:indexOf|lastIndexOf)\(\s*(['"`])\\n\\n\1|(?:match|test|exec)\(\s*\/(?:[^/\n\\]|\\.)*\\n\\n/;

/** 该文件是否踩了规则 A。 */
function crlfAnchored(src: string): boolean {
  if (!/readFileSync|readFile\(/.test(src)) return false;   // 纯内存 fixture 无从谈起
  return BARE_NEWLINE_ANCHOR.test(src) && !CRLF_NORMALIZED.test(src);
}

// ══════════════════════════════════════════════════════════════════════════
// 规则 B —— `vi.mock` 工厂捕获「之后才声明」的绑定（提升 ⇒ TDZ）
// ══════════════════════════════════════════════════════════════════════════

/** 跳过字符串/模板串/注释地数括号，返回配对 `)` 之后的下标；找不到返回 -1。 */
function matchParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; if (i < 0) return -1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

/** 每个 `vi.mock(` 的 `{ start, end, text }`。 */
function mockFactories(src: string): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = [];
  const re = /\bvi\.mock\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const open = m.index + m[0].length - 1;
    const end = matchParen(src, open);
    if (end < 0) continue;
    out.push({ start: m.index, end, text: src.slice(open + 1, end - 1) });
  }
  return out;
}

/**
 * 把字符串/模板串内容替换成空串，**结构保留**。
 *
 * ⭐ 为什么必须先做这一步（第一版没做，误报 40+ 个文件）：
 *   `vi.mock` 的调用点识别跑在**原始文本**上，而本文件自己的「合成正例」就是
 *   一段 `'vi.mock(\'./x\', () => …)'` 字符串 ⇒ 守卫把自己的示例当成了真代码，
 *   把 `EARLY` / `LATE` 报成违规。
 *   更一般的坑：任何**注释或字符串里写着一段示例代码**的文件都会被误判。
 *   ⇒ 识别「哪里是代码」之前，先把字面量挖空。
 */
function stripLiterals(s: string): string {
  return s
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

/**
 * 该文件里，`vi.mock` 工厂引用了**在它之后**才声明的 `const` / `let`。
 *
 * 为什么必须看**声明位置**而不是「有没有被引用」：
 *   vitest 把 `vi.mock(...)` 整体提升到文件最顶部（这是它的设计，不是 bug），
 *   所以工厂体在**模块图装配阶段**就执行，而那会儿后面那些 `const` 还没绑定。
 *   ⇒ 引用到后声明的绑定，要么抛 `Cannot access 'x' before initialization`，
 *     要么在被 mock 的模块内部被间接求值时**悄悄拿到 undefined**。
 *     两种都不是「断言红了」，而是「测试莫名其妙地通过/失败」。
 *
 * ⭐ 为什么只认**顶层**（列 0）声明：
 *   TDZ 的前提是「声明在模块顶层、且在 `vi.mock` 之后」。测试体里
 *   `describe(() => { const store = … })` 与工厂里的 `store` 只是**同名**，
 *   毫无关系 —— 把它们算进来就是纯噪音（第一版实测误报 40+ 个文件）。
 *   ⇒ 用 `^` 锚到列 0，把作用域不同的同名绑定排除掉。
 *
 * 两条豁免（它们是**正确**写法）：
 *   · `mock` 前缀 —— vitest 的官方约定（hoisted 变量一律叫 `mockXxx`）；
 *   · `vi.hoisted()` 里解构出来的 —— vitest 专门为这件事提供的机制。
 */
function mockFactoryTdz(src: string): string[] {
  const code = stripLiterals(src);
  const hoisted = new Set<string>();
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*vi\.hoisted\s*\(/g)) {
    for (const part of m[1].split(',')) {
      const name = part.split(':').pop()!.trim().replace(/^\.\.\./, '');
      if (name) hoisted.add(name);
    }
  }
  const offenders: string[] = [];
  for (const f of mockFactories(code)) {
    for (const id of new Set(f.text.match(/[A-Za-z_$][\w$]*/g) ?? [])) {
      if (id.startsWith('mock') || hoisted.has(id) || id === 'vi') continue;
      // ⭐ `^` = 顶层声明。测试体内部的 const 与工厂里的同名标识符无关。
      const decl = new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${id}\\b`, 'm').exec(code);
      if (decl && decl.index > f.start) offenders.push(id);
    }
  }
  return [...new Set(offenders)].sort();
}

// ══════════════════════════════════════════════════════════════════════════
// 规则 C —— 派生的仓库相对路径 vs POSIX 字面量
// ══════════════════════════════════════════════════════════════════════════

/** 从磁盘路径派生「仓库相对路径」的三种常见写法。 */
const DERIVES_REL =
  /\b(?:path\.)?relative\s*\(/
  || /\.replace\(\s*(?:[A-Z_][A-Z0-9_]*)\s*,\s*['"]{2}\s*\)/
  || /\.slice\(\s*(?:[A-Z_][A-Z0-9_]*)\.length\s*\+\s*1\s*\)/;

/** 把派生值归一到 POSIX 的写法。 */
const NORMALIZES_REL = /\.\s*split\s*\(\s*(?:path\.)?sep\s*\)\s*\.join\s*\(\s*['"]\/['"]\s*\)/;

/** 该文件是否需要规则 C（派生相对路径，且没有归一）。 */
function needsRepoRelNormalize(src: string): boolean {
  return DERIVES_REL.test(src) && !NORMALIZES_REL.test(src);
}

// ══════════════════════════════════════════════════════════════════════════
// 豁免清单
// ══════════════════════════════════════════════════════════════════════════

interface Exempt { file: string; reason: string }

/** 读豁免清单；解析失败**响亮报错**（静默忽略一个写错的清单 = 把豁免变成关闸门的开关）。 */
function loadExempt(): Exempt[] {
  if (!existsSync(EXEMPT_FILE)) return [];
  const bad: string[] = [];
  const out: Exempt[] = [];
  readFileSync(EXEMPT_FILE, 'utf8').replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    const at = t.indexOf('←');
    if (at < 0) { bad.push(`第 ${i + 1} 行没写理由：${t}`); return; }
    const file = t.slice(0, at).trim();
    const reason = t.slice(at + 1).trim();
    if (!file || !reason) { bad.push(`第 ${i + 1} 行解析不出「路径 + 理由」：${t}`); return; }
    out.push({ file, reason });
  });
  if (bad.length) {
    throw new Error(
      `${EXEMPT_FILE} 格式错误：\n  ${bad.join('\n  ')}\n格式：<相对 packages/web 的路径>  ← <为什么豁免>`,
    );
  }
  return out;
}

describe('fix-07 测试可移植性守卫（三个静默陷阱）', () => {
  describe('防空抽：本守卫自己得先有观察面', () => {
    it('① 扫到了足够多的测试文件（否则下面三条是恒真的空断言）', () => {
      expect(TESTS.length, 'src 下没扫到任何 *.test.ts(x) ⇒ 路径写错了').toBeGreaterThan(100);
    });

    it('② 源码都读得到，且 CRLF 确实被剥掉了（读源码的方式本身就是规则 A 的正身）', () => {
      expect(SOURCE.get('src/__tests__/testPortabilityHazards.test.ts')).toBeDefined();
      for (const [rel, s] of SOURCE) {
        expect(s.includes('\r\n'), `${rel} 仍有 CRLF —— 读源码时忘了归一`).toBe(false);
      }
    });

    it('③ 三个探测器在**合成的坏例子**上必须真的报警（否则它们只是装饰）', () => {
      // A：CRLF 陷阱的正例
      expect(crlfAnchored([
        "const s = readFileSync(p, 'utf8')",
        "const i = s.indexOf('\\n\\n')",
      ].join('\n')), '规则 A 认不出「读文件 + indexOf(\'\\n\\n\')」这个正例').toBe(true);

      // B：TDZ 的正例（顶层 `const`，声明在 `vi.mock` 之后）
      expect(mockFactoryTdz([
        "vi.mock('./x', () => ({ run: () => LATE }));",
        'const LATE = 1;',
      ].join('\n')), '规则 B 认不出「工厂引用顶层后声明的 const」这个正例').toEqual(['LATE']);

      // C：分隔符的正例
      expect(needsRepoRelNormalize([
        "const rel = path.relative(ROOT, f);",
        "expect(list).toContain('src/a.ts');",
      ].join('\n')), '规则 C 认不出「relative 派生 + POSIX 字面量」这个正例').toBe(true);
    });

    it('④ 三个探测器在**合成的好例子**上必须不报（误报会把守卫变成噪音源）', () => {
      // A：已归一 ⇒ 不报
      expect(crlfAnchored([
        "const s = readFileSync(p, 'utf8').replace(/\\r\\n/g, '\\n')",
        "const i = s.indexOf('\\n\\n')",
      ].join('\n')), '已做 CRLF 归一却被误报').toBe(false);
      // A：纯内存 fixture（不经磁盘）⇒ 不报
      expect(crlfAnchored([
        "const frame = `data: ${x}\\n\\n`;",
        "SIDECAR.split('\\n\\n')",
      ].join('\n')), '内存 fixture 被误报（数据与模式同源，没有分隔符问题）').toBe(false);
      // A：只有 indexOf('\\n') 这种单换行锚点不在管辖范围 ⇒ 不报
      expect(crlfAnchored([
        "const s = readFileSync(p, 'utf8')",
        "const i = s.indexOf('\\n')",
      ].join('\n')), '单 `\\n` 锚点被误报（它能匹配 CRLF 里的 LF）').toBe(false);

      // B：`mock` 前缀 ⇒ 不报
      expect(mockFactoryTdz([
        "vi.mock('./x', () => ({ run: () => mockState }));",
        'const mockState = 1;',
      ].join('\n')), '`mock` 前缀被误报（vitest 官方约定）').toEqual([]);
      // B：`vi.hoisted()` 解构 ⇒ 不报
      expect(mockFactoryTdz([
        "vi.mock('./x', () => ({ run: () => state }));",
        'const { state } = vi.hoisted(() => ({ state: 1 }));',
      ].join('\n')), '`vi.hoisted()` 解构被误报（那正是为此提供的机制）').toEqual([]);
      // B：先声明后引用 ⇒ 不报
      expect(mockFactoryTdz([
        'const EARLY = 1;',
        "vi.mock('./x', () => ({ run: () => EARLY }));",
      ].join('\n')), '先声明后引用被误报').toEqual([]);

      // C：已归一 ⇒ 不报
      expect(needsRepoRelNormalize(
        "const rel = path.relative(ROOT, f).split(path.sep).join('/');",
      ), '已归一却被误报').toBe(false);
    });
  });

  describe('规则 A：对从磁盘读来的内容用 `\\n` 锚点定位', () => {
    it('不得存在（除非已在 .test-portability-exempt 里带理由登记）', () => {
      const exempt = new Set(loadExempt().map((e) => e.file));
      const offenders = TESTS.filter((t) => crlfAnchored(SOURCE.get(t.rel)!))
        .map((t) => t.rel).filter((r) => !exempt.has(r));
      expect(
        offenders,
        '这些测试对**从磁盘读来的**内容用 `indexOf(\'\\n\\n\')` 之类定位：\n  - '
        + offenders.join('\n  - ')
        + '\n\n⇒ CRLF 仓（Windows 默认 checkout）里空行是 `\\r\\n\\r\\n`，`\\n\\n` 恒不命中，'
        + '断言恒假而**不报错**。修法：读进来先 `.replace(/\\r\\n/g, \'\\n\')`。'
        + '\n确实不适用的话，在 .test-portability-exempt 里写一句理由。',
      ).toEqual([]);
    });
  });

  describe('规则 B：`vi.mock` 工厂捕获提升后才存在的绑定', () => {
    it('不得存在（除非已在 .test-portability-exempt 里带理由登记）', () => {
      const exempt = new Set(loadExempt().map((e) => e.file));
      const offenders = TESTS
        .map((t) => ({ rel: t.rel, ids: mockFactoryTdz(SOURCE.get(t.rel)!) }))
        .filter((x) => x.ids.length > 0 && !exempt.has(x.rel))
        .map((x) => `${x.rel} → ${x.ids.join(', ')}`);
      expect(
        offenders,
        '这些 `vi.mock` 工厂引用了**之后**才声明的绑定：\n  - ' + offenders.join('\n  - ')
        + '\n\n⇒ vitest 把 `vi.mock` 提升到文件顶部，工厂先跑 ⇒ 抛 '
        + '`Cannot access … before initialization`，或更糟：**悄悄拿到 undefined**，'
        + '让断言变成恒真。修法：把这类变量改名成 `mockXxx`，或改用 `vi.hoisted(() => …)`。',
      ).toEqual([]);
    });
  });

  describe('规则 C：派生的仓库相对路径必须归一到 POSIX', () => {
    it('不得存在「派生相对路径却不归一」的文件（除非已带理由登记）', () => {
      const exempt = new Set(loadExempt().map((e) => e.file));
      const offenders = TESTS.filter((t) => needsRepoRelNormalize(SOURCE.get(t.rel)!))
        .map((t) => t.rel).filter((r) => !exempt.has(r));
      expect(
        offenders,
        '这些测试从磁盘路径派生了仓库相对路径，却没归一到正斜杠：\n  - '
        + offenders.join('\n  - ')
        + '\n\n⇒ Windows 上 `path.relative()` 给 `src\\a.ts`，而断言字面量是 `src/a.ts` ⇒ '
        + '`endsWith` / `Map.get` / `toContain` 恒不命中。'
        + '\n症状特别坏：这些文件多半是**防空抽判据**，本该用来发现别的 bug，'
        + '结果自己在 Windows 上恒假。修法：'
        + '`path.relative(ROOT, f).split(path.sep).join(\'/\')`。'
        + '\n路径只出现在**失败消息**里、不参与比对的，在 .test-portability-exempt 登记理由。',
      ).toEqual([]);
    });

    it('豁免清单本身不许有僵尸条目（指向的文件已不再违规 ⇒ 删掉这行）', () => {
      for (const e of loadExempt()) {
        expect(
          SOURCE.has(e.file),
          `${EXEMPT_FILE} 里的 ${e.file} 不是测试文件（或已不存在）—— 删掉这行`,
        ).toBe(true);
        expect(
          needsRepoRelNormalize(SOURCE.get(e.file)!),
          `${EXEMPT_FILE} 里的 ${e.file} 已经不违规了（归一过了？）—— 删掉这行`,
        ).toBe(true);
      }
    });
  });
});