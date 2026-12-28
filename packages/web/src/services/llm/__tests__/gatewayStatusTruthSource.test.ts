/**
 * plan 065 **状态标注 ↔ 真值源**守卫 —— Δ298。
 *
 * ── 这条守卫是因为什么才存在的 ────────────────────────────────────────────
 * Δ297 撞上一个错状态（「G-d ⚠️ 未实现」，而 Δ17 标题写着「✅ W1-d 实施记录」，
 * `alerting.js` 23 KB 就躺在仓里）。当时的结论是「撞上就查」，
 * 于是 Δ298 把**全 plan 的状态标注**逐条核了一遍 —— 结果：
 *
 *   **9 行「❌ 未实现」里 6 行是错的**（模型白名单 / 日 cap / 透明换模 /
 *    余额端点 / models 过滤 / admin 白名单管理全都已实现），
 *   且 1 行**据此推出的结论**也已被事实推翻（Δ14.6 下面那句
 *   「赠送额度可被用于全部模型，且无日 cap」—— 白名单与日 cap 都已接线）。
 *
 * ⇒ 缺陷不是「某一处写错了」，是**状态标注是散文，而散文不会被任何东西核**。
 *   这与本 plan 反复治的那一族同源：写下来的 ≠ 跑过的 ≠ 跑得过的。
 *   只是这一次更靠后一步 —— 不是规则没跑，是**记录没跟着事实走**；
 *   而记录一旦写成**结论**，它会替事实继续说话（Δ14.6 那句安全警告）。
 *
 * ── 判据：把标注变成**可核的指针**，而不是散文 ───────────────────────────
 *   两张表（Δ14.6 / Δ15.7）的每一行**必须**带一个形如
 *   `` `server/app/…/xxx.js:symbol` `` 的**真值源**标记，然后：
 *     · 标「已实现 / 部分实现」的行 ⇒ 该符号必须在对端仓**在场**
 *     · 标「❌ 未实现」的行       ⇒ 该符号必须**缺席**
 *   ⇒ 于是「标注过期了」从一个不会被发现的事实，变成一条会红的东西。
 *
 * ⭐⭐ **判据的诚实边界（先说清它**不**保证什么）** ────────────────────────
 * ① 它核的是「**标注所指的那个符号在不在**」，不是「这功能到底对不对」。
 *    一个被重命名成别的名字的 `tier`，会让「档位体系 ❌ 未实现」这条**继续绿**
 *    —— 守卫看得见「`tier` 还在不在」，看不见「档位体系有没有被实现」。
 *    ⇒ 这是**明确的漏检面**，不是遗漏说明。
 * ② 缺席判据的符号名是**我挑的**，实现方可能用别的名字。
 *    想要更强，得服务端自己导出一份「未实现项清单」——那是接口面，不在本刀范围。
 * ③ 跨仓：读不到 ddn-hub 时按 `ddnHubRoot` 的既定策略（未豁免 ⇒ 红，豁免 ⇒ 可见 skip），
 *    **不用 `return`**（静默通过与「真的核过了」在输出里逐字相同，Δ291 记过这个坑）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crossRepoMissingMessage,
  crossRepoUnavailable,
  probeDdnHubFile,
} from '../../../test-utils/ddnHubRoot';

const __dirname_ = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname_, '../../../..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '../..');
const PLAN_PATH = path.join(
  REPO_ROOT,
  'docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md',
);

/** 跨仓可用性探针用的哨兵文件：它必须存在，否则说明对端仓没定位到。 */
const SENTINEL = 'server/app/service/entitlement/alerting.js';

/** 本守卫要核的两张表（⚠️ 标题带「覆盖情况」，因为「尚未覆盖」已被事实推翻）。 */
const TABLES = [
  { heading: 'Δ14.6', title: /####\s*Δ14\.6/ },
  { heading: 'Δ15.7', title: /####\s*Δ15\.7/ },
];

/** 真值源标记：反引号里 `路径.扩展名:符号`。路径其余部分不得含反引号与空格。 */
const TRUTH_SOURCE_RE = /`([\w./-]+\.(?:js|ts):[A-Za-z_$][\w$]*)`/g;

/** 状态单元格里出现它 ⇒ 这一行声称「未实现」。 */
const NOT_IMPLEMENTED = '❌ 未实现';

/**
 * ⭐ 判「这一行声称未实现」**只能看状态格的第一枚 token**（`startsWith`），
 * 不能用 `includes`。
 *
 * 首跑就被它顶出来：G-d 那行的状态格正文里**引用了旧状态** ——
 * 「⚠️ **部分实现** —— 此前登记为「❌ 未实现」是错的」——
 * `includes` 把它判成「未实现」，于是它的真值源 `alerting.js:runAll`
 * （**在场**）与「未实现」这一侧矛盾 ⇒ 红。
 *
 * ⇒ 这是「判据落在两种实现都成立的交点上」：同一格里既有当前状态又有历史状态，
 *   而 `includes` 分不清哪一枚是**当下**的。
 * ⇒ 约定落成规则：**状态列的第一个 token 就是当前状态**，其后都是说明文字
 *   （引用旧状态、⚠️ 标注、理由都算说明）。
 */
function claimsNotImplemented(status: string): boolean {
  return status.trimStart().startsWith(NOT_IMPLEMENTED);
}

const plan = readFileSync(PLAN_PATH, 'utf8');

interface Row { table: string; item: string; status: string; sources: string[]; }

function parseRows(): Row[] {
  const rows: Row[] = [];
  for (const { heading, title } of TABLES) {
    const at = plan.search(title);
    if (at < 0) continue;
    // ⚠️ 从标题的**下一行**开始扫：`plan.slice(at)` 的第一行就是标题本身，
    //   而下面的「遇到标题就 break」会立刻收工 ⇒ 解析出 0 行（首跑就撞上，
    //   由 ① 防空抽当场抓住 —— 这条判据存在的意义）。
    const lines = plan.slice(at).split('\n').slice(1);
    for (const line of lines) {
      if (/^#{2,4}\s/.test(line)) break;                 // 下一节 ⇒ 收工
      if (/^\|\s*\*\*/.test(line)) {
        const cells = line.split('|').slice(1, -1).map(c => c.trim());
        if (cells.length < 2) continue;
        rows.push({
          table: heading,
          item: cells[0].replace(/\*\*/g, '').trim(),
          status: cells[1],
          sources: [...line.matchAll(TRUTH_SOURCE_RE)].map(m => m[1]),
        });
      }
    }
  }
  return rows;
}

const rows = parseRows();
const skip = crossRepoUnavailable(DESKTOP_ROOT, SENTINEL);

describe('Δ298 状态标注必须指向真值源', () => {
  it('① 防空抽：两张表都在、且真的解析出了行（否则后面全是空断言）', () => {
    if (!skip) {
      const probe = probeDdnHubFile(DESKTOP_ROOT, SENTINEL);
      expect(probe.available, probe.reason).toBe(true);
    }
    for (const { heading, title } of TABLES) {
      expect(plan.search(title), `plan 里找不到 ${heading} 那一节`).toBeGreaterThanOrEqual(0);
    }
    expect(
      rows.length,
      `只解析出 ${rows.length} 行（${JSON.stringify(rows.map(r => r.item))}）—— `
      + '要么表结构变了（行首必须以 `| **` 开头），要么下面的判据已经变成空断言',
    ).toBeGreaterThanOrEqual(8);
  });

  it('② 每一行都必须带真值源标记，缺席就点名报出是哪一行', () => {
    const missing = rows
      .filter(r => r.sources.length === 0)
      .map(r => `${r.table} 「${r.item}」`);
    expect(
      missing,
      '这些行的状态是散文，没有任何东西能核它 —— 状态标注会过期而过期不响'
      + '（Δ297 的 G-d、Δ298 的 6 行都是这么错的）。加一个 `路径.js:符号` 标记',
    ).toEqual([]);
  });

  it.skipIf(skip)('③ 标「已实现 / 部分实现」的行，真值源符号必须在对端仓在场', () => {
    const bad: string[] = [];
    for (const r of rows.filter(r => !claimsNotImplemented(r.status))) {
      for (const s of r.sources) {
        const [rel, sym] = s.split(':');
        const probe = probeDdnHubFile(DESKTOP_ROOT, rel);
        if (!probe.available) { bad.push(`${r.item}：文件都不存在 ${rel}`); continue; }
        if (!readFileSync(probe.abs, 'utf8').includes(sym)) {
          bad.push(`${r.item}：声称已实现，但 ${rel} 里没有 ${sym}`);
        }
      }
    }
    expect(bad, '标注说已实现，真值源却指不到东西 —— 要么实现被删/改名，要么标注是错的').toEqual([]);
  });

  it.skipIf(skip)('④ ⭐ 标「❌ 未实现」的行，真值源符号必须**缺席**（实现了还不改标注 ⇒ 红）', () => {
    const bad: string[] = [];
    for (const r of rows.filter(r => claimsNotImplemented(r.status))) {
      for (const s of r.sources) {
        const [rel, sym] = s.split(':');
        const probe = probeDdnHubFile(DESKTOP_ROOT, rel);
        if (!probe.available) { bad.push(`${r.item}：文件都不存在 ${rel}（判据本身失效）`); continue; }
        if (readFileSync(probe.abs, 'utf8').includes(sym)) {
          bad.push(`${r.item}：仍标「未实现」，但 ${rel} 里已经出现 ${sym} —— 该更新标注了`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('⑤ ⭐ 两侧都要有样本：否则 ③ 或 ④ 是空跑（缺席断言必须配在场对照）', () => {
    const yes = rows.filter(r => !claimsNotImplemented(r.status)).length;
    const no = rows.filter(r => claimsNotImplemented(r.status)).length;
    expect(
      yes,
      `只有 ${yes} 行标「已实现」—— 若真如 Δ298 所核，六行都实现了，`
      + '少于 6 说明表格结构或判据变了',
    ).toBeGreaterThanOrEqual(6);
    expect(
      no,
      `只有 ${no} 行标「未实现」—— ④ 没有任何样本时会空过；`
      + '真的全做完了的话，删掉 ④ 而不是留着它假装有牙',
    ).toBeGreaterThanOrEqual(2);
  });

  it('⑥ 合成夹具：claimsNotImplemented 只认**首枚 token**，不会被正文里的引用骗到', () => {
    // ⭐ 夹具自己造形态，不依赖任何表格**当前**的内容
    //   （Δ165：拿「某个文件的当前写法」当自证前提 = 自证本身会过期）。
    expect(claimsNotImplemented('❌ 未实现'), '首枚就是 ❌ 未实现').toBe(true);
    expect(claimsNotImplemented('❌ 未实现（**核对无误**）。分档需 W5'), '后接说明文字仍算未实现').toBe(true);
    // ⭐ 这一条正是首跑踩的坑：正文引用了旧状态，但首枚是「⚠️ 部分实现」
    expect(
      claimsNotImplemented('⚠️ **部分实现** —— 此前登记为「❌ 未实现」是错的'),
      '正文里引用「❌ 未实现」不等于当前状态是未实现',
    ).toBe(false);
    expect(claimsNotImplemented('✅ **已实现**（⚠️ Δ298 更正）'), '已实现').toBe(false);
    // 在场对照：确认这条规则真的分得开，而不是「什么都返回 false」
    // ⚠️ 喂**状态字符串**，不是布尔值（首版喂了 `[true,true,false,false]`，
    //   `filter` 把它们当 status 传进去 ⇒ `trimStart` 在布尔上抛 TypeError。
    //   红的是夹具的输入形状错了，不是被测对象。）
    const samples = [
      '❌ 未实现',
      '❌ 未实现（**核对无误**）。分档需 W5',
      '⚠️ **部分实现** —— 此前登记为「❌ 未实现」是错的',
      '✅ **已实现**（⚠️ Δ298 更正）',
    ];
    expect(
      samples.filter(claimsNotImplemented),
      '四个样本里应当恰好两个被归为「未实现」—— 全 false 说明规则坏了',
    ).toEqual([samples[0], samples[1]]);
  });
});
