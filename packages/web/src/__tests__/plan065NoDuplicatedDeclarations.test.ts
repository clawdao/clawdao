/**
 * plan 065 Δ220 —— 「新增代码不许复制既有声明」守卫。
 *
 * ── 缺陷（本守卫要挡住的那个） ──────────────────────────────────────────
 * `EmployeeModelSnapshot`（每个员工在总开关打开前的模型绑定）被**写了两遍**：
 *   · `store/officialGatewayMode.ts:31`   —— redux action payload 用
 *   · `services/llm/storage.ts:125`      —— 持久化快照用
 * 两份 `interface` 的字段**逐字相同**（`modelProvider?` / `modelName?`），
 * 注释措辞也只差一个词。而**两份之间没有任何类型关联** ——
 * 任何人给其中一份加字段，编译器一声不吭，另一份继续按老结构工作。
 * ⇒ 这就是「重复开发」最终长成的样子：不是跑不起来，是**静默漂移**。
 * 已修：`storage.ts` 是唯一定义处，`officialGatewayMode.ts` 用 `import type` 引。
 *
 * ── 判据：比**结构**，不比标识符 ────────────────────────────────────────
 * 只在「kind + 名字 + 归一化全文」三者**完全相等**时才判为重复。
 * 这样做的两个理由：
 *   1. 比名字会误伤 —— `initialState`（全仓 40+ 个 slice 的样板）、
 *      `STORAGE_KEY`（6 个模块）、`QrStatus`（5 个扫码面板）都是同名不同物，
 *      按名字判会报出一堆假警报，警报一多就没人看了。
 *   2. 比结构才能证明「真的是复制粘贴」，而不是「碰巧撞名」。
 * ⭐ 归一化前**先剥注释**（复用 `test-utils/stripSourceComments`，不另写第三份），
 *   否则注释里复述的定义会被当成第二份声明。
 *
 * ── 为什么范围只锁这 11 个文件（而不是全仓 assert 0） ─────────────────
 * 实测基线：全仓 `src` 下「结构完全相同」的同名同 kind 顶层声明共 **137** 组，
 * 其中含生产文件的 **77** 组 —— `encodeError` 在 14 个 skill 工具里各一份、
 * `STORAGE_KEY` 6 份、`QrStatus` 5 份。这是本仓既有风格，不是本次引入的。
 * ⇒ 立一个「全仓 0」的守卫就是**编出来的守卫**（基线不为 0，断言必然红，
 *   或者被人加白名单加到失去意义）。本守卫只锁本次交付的 11 个新源码文件，
 *   它们对既有代码的结构重复**修完之后就是 0**，所以 0 是实测值而不是愿望。
 *
 * ── 能力边界（别把它当成更强的工具） ────────────────────────────────────
 *   · 只认**列 0 顶层声明**。缩进声明、对象字面量里的方法、class 成员方法不计入。
 *   · 不解析正则字面量（`stripSourceComments` 的已知边界，见其文件头）。
 *     形如 `/https:\/\//` 的正则里的 `//` 会被当行注释起点。
 *   · 判「不重复」= 没有逐字复制，**不等于**没有语义重复
 *     （两份形状像但字段顺序/可选性不同的 interface，本守卫看不见）。
 *   · 对照池**只含生产文件**：测试夹具本来就会重复（`invokeMock` 5 份、
 *     `makeStore` 4 份，都是既有测试的写法），把测试算进来只会制造噪音。
 *
 * ⭐ 防空抽：下面第 1、2 条断言不是废话。没有它们，提取器一旦坏掉
 *   （正则写错 / 路径拼错 / 列表与磁盘脱节），本文件会**静默通过** ——
 *   那正是「悄悄跳过的守卫比没有守卫更坏」。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments as stripComments } from '../test-utils/stripSourceComments';

const SRC_ROOT = path.resolve(__dirname, '..');

/** plan 065 新增的 11 个非测试源码文件（相对 `src`）。刻意写死，不从 git status 推导。 */
const PLAN_065_NEW_SOURCES = [
  'components/SessionPanel/streamDispatchThrottle.ts',
  'components/chat/OfficialQuotaPill.tsx',
  'components/model-management/OfficialGatewaySwitch.tsx',
  'hooks/useDdnHubAccountSession.ts',
  'services/accountWebLogin.ts',
  'services/llm/officialGateway.ts',
  'store/officialGatewayMode.ts',
  'store/officialGatewaySlice.ts',
  'store/officialGatewayThunks.ts',
  'test-utils/stripSourceComments.ts',
  'utils/quotaFormat.ts',
];

type Kind = 'function' | 'class' | 'const' | 'type' | 'interface';

const DECL_HEADS: Array<[RegExp, Kind]> = [
  [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
  [/^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, 'const'],
  [/^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/, 'type'],
  [/^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
];
const MAYBE_DECL = /^(export\s|declare\s|(?:async\s+)?function\s|class\s|type\s|interface\s|const\s|let\s|var\s)/;

interface Decl {
  name: string;
  kind: Kind;
  line: number;
  /** kind + 名字 + 归一化全文 —— 判「完全相同」用这个 */
  norm: string;
}

/**
 * 抽一个文件里的列 0 顶层声明。
 *
 * 截断规则：见到 `{` 之后按花括号深度收到配平；没见到 `{` 的（如 `type X = A | B;`）
 * 按行尾 `;` 收。截断不准只会**少报**，不会多报。
 */
function declsOf(absFile: string): Decl[] {
  const lines = stripComments(readFileSync(absFile, 'utf-8')).split('\n');
  const out: Decl[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!MAYBE_DECL.test(lines[i])) continue;
    let head: { name: string; kind: Kind } | null = null;
    for (const [re, kind] of DECL_HEADS) {
      const m = re.exec(lines[i]);
      if (m) {
        head = { name: m[1], kind };
        break;
      }
    }
    if (!head) continue;
    let depth = 0;
    let sawBrace = false;
    const buf = [lines[i].trim()];
    for (let j = i; j < lines.length; j++) {
      if (j > i) {
        const ln = lines[j];
        buf.push(ln.trim());
        for (const ch of ln) {
          if (ch === '{') {
            depth++;
            sawBrace = true;
          } else if (ch === '}') depth--;
        }
      }
      if (sawBrace && depth <= 0) break;
      if (!sawBrace && lines[j].trim().endsWith(';')) break;
    }
    const body = buf.join(' ').replace(/\s+/g, ' ').trim();
    out.push({ name: head.name, kind: head.kind, line: i + 1, norm: `${head.kind} ${head.name} ${body}` });
  }
  return out;
}

function isTestPath(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.[tj]sx?$/.test(rel);
}

function walkSrc(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules') continue;
      walkSrc(p, acc);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name) || name.endsWith('.d.ts')) continue;
    acc.push(p);
  }
  return acc;
}

const newAbs = PLAN_065_NEW_SOURCES.map((rel) => path.join(SRC_ROOT, rel));
const newSet = new Set(newAbs);
/** 相对 `src` 的路径，**统一成正斜杠**。
 *  ⚠️ path.relative 在 Windows 上给的是反斜杠，直接拿去 startsWith('a/b')
 *  恒红（2026-10-14 实测：`唯一定义处跑到了 services\llm\storage.ts:133`）。
 *  本文件里凡是拼进断言消息或做前缀比较的相对路径都必须走它。 */
const relSrc = (abs: string) => path.relative(SRC_ROOT, abs).split(path.sep).join('/');
// 对照池 = src 下全部**非测试** .ts/.tsx
const poolFiles = walkSrc(SRC_ROOT).filter((p) => !isTestPath(path.relative(SRC_ROOT, p)));

describe('plan 065 Δ220 · 新增源码不得复制既有声明', () => {
  it('防空抽①：11 个目标文件都在磁盘上（读不到被测对象必须响亮失败）', () => {
    const missing = PLAN_065_NEW_SOURCES.filter((_, i) => !existsSync(newAbs[i]));
    expect(missing, `这些 plan 065 新增源码不存在，守卫扫不到东西会静默通过：\n${missing.join('\n')}`).toEqual([]);
  });

  it('防空抽②：提取器确实抽到了东西（修好后实测 52 个顶层声明）', () => {
    let total = 0;
    for (const f of newAbs) if (existsSync(f)) total += declsOf(f).length;
    expect(total).toBeGreaterThanOrEqual(45);
  });

  it('11 个新文件里没有任何声明与既有生产文件逐字相同', () => {
    const pool = new Map<string, Array<{ rel: string; line: number; name: string; kind: Kind }>>();
    for (const f of poolFiles) {
      const rel = path.relative(SRC_ROOT, f);
      for (const d of declsOf(f)) {
        const list = pool.get(d.norm);
        if (list) list.push({ rel, line: d.line, name: d.name, kind: d.kind });
        else pool.set(d.norm, [{ rel, line: d.line, name: d.name, kind: d.kind }]);
      }
    }
    const clashes: string[] = [];
    for (const f of newAbs) {
      if (!existsSync(f)) continue;
      for (const d of declsOf(f)) {
        const others = (pool.get(d.norm) || []).filter((o) => o.rel !== path.relative(SRC_ROOT, f));
        for (const o of others) clashes.push(`${d.kind} ${d.name}  ←→  ${o.rel}:${o.line}`);
      }
    }
    expect(clashes, `以下新增声明与既有生产代码结构完全相同（复制粘贴）：\n${clashes.join('\n')}`).toEqual([]);
  });

  it('EmployeeModelSnapshot 全仓只声明一次，且在 storage.ts（漂移的定点 pin）', () => {
    const sites: string[] = [];
    for (const f of walkSrc(SRC_ROOT)) {
      if (isTestPath(path.relative(SRC_ROOT, f))) continue;
      for (const d of declsOf(f)) {
        if (d.kind === 'interface' && d.name === 'EmployeeModelSnapshot') {
          sites.push(relSrc(f) + ':' + d.line);
        }
      }
    }
    // 只钉「文件 + 数量」，**不钉行号**：storage.ts 上方任何一次注释增删都会把行号推走，
    // 而行号对这个不变式没有任何信息量 —— 钉它只会逼后人关掉守卫。
    // 行号保留在失败信息里，仅用于定位。
    expect(sites, `EmployeeModelSnapshot 被声明了 ${sites.length} 次（应恰好 1 次，在 storage.ts）：${sites.join('  ')}`).toHaveLength(1);
    expect(
      sites[0].startsWith('services/llm/storage.ts:'),
      `唯一定义处跑到了 ${sites[0]}`,
    ).toBe(true);
  });
});
