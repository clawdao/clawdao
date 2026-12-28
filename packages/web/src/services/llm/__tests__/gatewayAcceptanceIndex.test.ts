/**
 * plan 065 **§7 验收门槛 G 系列的覆盖率索引** —— Δ240。
 *
 * ── 这条守卫是为了什么 ────────────────────────────────────────────────
 * Δ240 我派子代理去核「G 系列每一条到底被什么钉着」，它读了 10+ 个测试文件，
 * 交回 8 条判定，其中 **6 条是错的**。复盘发现它（和我）都犯了同一个错：
 *
 *   **G 编号在测试里是可寻址的，一条 grep 就能答，而我们去「读文件 + 推断」。**
 *
 * 实测：`grep -rho "G-[0-9]\+" <两仓测试>` 直接得到按编号自标注的覆盖点。
 * 而当时 5 条验收项在测试里**零按名引用** —— 逐条查证后 **4 条其实已覆盖**
 * （G-1 / G-3 / G-15 / G-16），只是它们引用的是 Δ 编号或 Q 编号；
 * 剩下 1 条（G-6 管理后台）是真的在本 plan 范围外。
 *
 * ⇒ 真正的缺陷不是「覆盖缺失」，是**可追溯性缺失**：
 * 覆盖一直在，而**按验收编号查不到它**。
 * ⇒ 本守卫把「索引必须完整」变成一条会红的东西：§7 新增一条 G 项、
 *   而没人决定它由什么钉着（或为什么不在范围内）时，本文件会红。
 *
 * ── ⭐⭐ 判据的诚实边界（先说清它**不**保证什么）────────────────────────
 * ① 它量的是**「按 G 编号自标注」**，不是「有没有测试」。
 *    「没有自标注」**不等于**「没覆盖」—— 本文件为此留了
 *    {@link DOCUMENTED_ELSEWHERE} 这张表，把「由谁钉着」写下来。
 * ② 服务端那半张索引是**手抄的**：客户端测试读不到另一个仓。
 *    ⚠️ 因此**服务端删掉一个 G 编号自标注，本守卫不会红**。
 *    这是本守卫明确承认的漏检面，不是遗漏说明。
 * ③ 它只钉**索引**，不钉**断言强度**。「自标注了但断言是恒真的」
 *    （Δ240 在 `officialGateway.test.ts` 抓到的空跑守卫）本守卫看不见。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crossRepoMissingMessage,
  crossRepoUnavailable,
  probeDdnHubFile,
} from '../../../test-utils/ddnHubRoot';

const __dirname_ = path.dirname(fileURLToPath(import.meta.url));
/** `apps/desktop`（本文件在 `src/services/llm/__tests__/`，往上四级）。 */
const DESKTOP_ROOT = path.resolve(__dirname_, '../../../..');
/** 仓库根 `apps/desktop` 的上两级。 */
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '../..');
const PLAN_PATH = path.join(
  REPO_ROOT,
  'docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md',
);

/** 递归列出目录下所有 `.test.ts` / `.test.tsx`。 */
function listTests(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) listTests(full, out);
    else if (/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** 剥掉注释，避免「注释里提了一句 G-5」被算成自标注。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const planSrc = readFileSync(PLAN_PATH, 'utf8');
const planLines = planSrc.split('\n');

/**
 * ⭐⭐ **唯一的「什么算一条 G 定义行」口径** —— `DEFINED` 与 `IN_SECTION_7`
 * **必须共用它**（Δ294）。
 *
 * 两侧各写一份正则，就会比出**只有一侧看得见的假差集**：
 * 本刀第一版验证脚本图省事没带行首锚点，结果自己补记里那句
 * 「全 plan 无任何 `G-22` 定义行」里的**字面量**被当成了一条定义 ——
 * 凭空造出第 21 条。同族：量具在给自己判卷。
 */
const G_ROW = /^\| \*\*(G-\d+)\*\*/;

/** 全 plan 任何位置定义过的 G 行（§7 + Δ5 + Δ12.5 的并集）。 */
const DEFINED = [
  ...new Set(
    [...planSrc.matchAll(/^\| \*\*(G-\d+)\*\*/gm)].map((m) => m[1]),
  ),
].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));

/**
 * **§7「验收门槛」节内**定义的 G 行 —— 权威表。
 *
 * ⚠️ 为什么要单独量它（Δ294 的起因）：本守卫此前**通篇自称「§7」却扫全文**，
 *   而 §7 当时**只有 12 条**、另外 8 条在 Δ5 与 Δ12.5 里 ⇒
 *   「§7 少 8 条」这件事全仓**没有任何一处会红**。
 *   Δ294 已把 8 条回填进 §7；本变量让这个事实**以后可核**。
 */
const IN_SECTION_7 = (() => {
  const start = planLines.findIndex((l) => l.startsWith('## 7. '));
  if (start < 0) return new Set<string>();
  let end = planLines.length;
  for (let i = start + 1; i < planLines.length; i += 1) {
    if (/^## /.test(planLines[i])) { end = i; break; }
  }
  const out = new Set<string>();
  for (let i = start; i < end; i += 1) {
    const m = planLines[i].match(G_ROW);
    if (m) out.add(m[1]);
  }
  return out;
})();

/**
 * 客户端测试里按编号自标注的 G 项（已剥注释）。
 *
 * ⭐⭐⭐ **必须把本文件自己排除掉**，否则量具在**给自己判卷**：
 * 本文件的头注释、{@link DOCUMENTED_ELSEWHERE} 的键、以及自证断言里
 * 到处都写着 G 编号（`G-1` / `G-6` / `G-16` …）⇒ 扫描若把自己算进去，
 * **表里每一条都会因「本文件提到过」而被判成「已自标注」**，
 * 主断言 `undocumented` 恒空 ⇒ 守卫变成恒真。
 * （与 Δ220 规则五同族：「先找自己跟自己配对这种自证」。）
 */
const NAMED_IN_CLIENT = (() => {
  const found = new Set<string>();
  const SELF = path.basename(fileURLToPath(import.meta.url));
  for (const file of listTests(path.join(DESKTOP_ROOT, 'src'))) {
    if (path.basename(file) === SELF) continue; // ← 见上
    const body = stripComments(readFileSync(file, 'utf8'));
    for (const m of body.matchAll(/G-\d+/g)) found.add(m[0]);
  }
  return found;
})();

/**
 * 客户端 grep 不到、但**确实已被钉住**的那些 —— 逐条写明钉在哪个文件哪一条。
 *
 * ⚠️ 这 **13** 条都落在 ddn-hub 仓（客户端测试读不到另一个仓）⇒
 *   **服务端删掉某个 G 编号的自标注，本守卫不会红**。这是明确承认的漏检面。
 */
const SERVER = 'ddn-hub/server';
const DOCUMENTED_ELSEWHERE: Record<string, string> = {
  'G-1': `ddn-hub/server/test/app/e2e/registrationFreeGift.e2e.test.js → describe「核心：注册成功 = 真拿到 100 万算力（G-1）」—— Δ240 补的标；真 DB 余额 / 有效期 7 天 / 重放不重复发放`,
  'G-2': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:1191 → describe「G-2 两侧对拍：读口径余额必须恒等于『发放 − 账本汇总』」`,
  'G-5': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:525 / :534 → 零余额 → 402、过期 → 402，两条都断言厂商零调用；客户端文案由 reasonCopyCoverage 兜`,
  'G-6': '**不在本 plan 能力范围**：管理后台页面在 ddn-hub admin/，该目录有 23 个未解决合并冲突（admin 11 / mobile 8 / docs 4），按用户「不动 admin」的指示不做。客户端与 server 两侧都零实现、零承诺',
  'G-12': `ddn-hub/server/test/app/e2e/officialGateway.e2e.test.js:398 → describe「D10 多租户隔离」：A 拿 B 的 X-Dao-Id 必须被拒，且 403 响应体不得含 stack`,
  'G-13': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:37 → MODEL_C 专门承担「≥2 个厂商」；A/B 同厂商留给换模，两件事不搅在一起`,
  'G-14': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:476 → it「a model outside the allowlist → 403 and the vendor is never called」（白名单外 → 403 + 厂商零调用）；:750 → it「白名单未配置 503 → 账本零新增」（Δ294 更正：原登记写 \`:470 / :736\`，**两处都指错** —— \`:470\` 落在前一个 \`invalid_api_key\` 用例的断言里，\`:736\` 落在**日 cap（G-15）**那个用例里）`,
  'G-15': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:633 / :708 → 日 cap 独立于余额；打满 402 → 账本零新增 + 余额与今日已用原样（Δ240 补的标）`,
  'G-16': `ddn-hub/server/test/app/e2e/officialGatewayChat.e2e.test.js:1396 → describe「同档位透明换模（Q-13）〔G-16〕」，账本只记 1 条（Δ240 补的标）`,
  'G-18': `ddn-hub/server/test/app/service/entitlement/freeGift.test.js:56 → G-18 should issue 1M tokens valid for 7 days with orderId NULL`,
  'G-19': `ddn-hub/server/test/app/service/entitlement/freeGift.test.js:109 → G-19 should be idempotent —— replaying the same campaign must not create a second row`,
  'G-20': `ddn-hub/server/test/app/service/entitlement/fulfillment.test.js → 付费发放链路的既有回归套件（freeGift.test.js:11 注明由它保证）`,
  'G-21': `ddn-hub/server/test/app/service/commerce/order_read.test.js:91 → Δ137 / G-21：orderNo 为空的行（赠送占位）正常读出`,
  // ⚠️ G-22 曾被 plan 记成「悬空引用、从未定义」（Δ294.4③），那是**错的**：
  //   Δ311 更正 —— 它是 §7 真漏掉的一条，服务端 consumption.test.js 有**已实现**用例，
  //   且这条门槛直接保护「7 天赠送不被月费额度挡住而白白过期」。
  //   本仓客户端零覆盖（客户端不碰扣费顺序），故登记在服务端这半张。
  'G-22': `ddn-hub/server/test/app/service/entitlement/consumption.test.js:690 → it「G-22 should draw from the earliest-expiring balance first」（Δ311 更正：原 plan 记为悬空引用，实为 §7 漏登记）`,
};

/* ══════════════════════════════════════════════════════════════════════════
 * Δ294：登记册的出处**本身**也要能核。
 *
 * 起因：Δ294 逐条核 `DOCUMENTED_ELSEWHERE` 的出处时，发现 **G-14 那条两处都指错**
 * （`:470` 落在前一个 `invalid_api_key` 用例内、`:736` 落在**日 cap（G-15）**那个用例内）。
 * 而本守卫对出处的唯一检查是「理由非空」⇒ **指错了也红不了**。
 *
 * ⚠️⭐ **本节的能力边界（写在代码里，不藏）**：
 *   它只能核「文件存在 + 行号在范围内 + 无同名歧义」。
 *   **抓不到 G-14 那一类语义漂移** —— `:470` 与 `:736` 都在文件范围内、都存在，
 *   本索引对它们**完全满意**。G-14 是靠**人读代码**发现的，不是靠它。
 *   ⇒ 别把「本守卫绿了」读成「所有出处都对」。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 探针文件：只要 ddn-hub 在，它必然存在。 */
const DDN_HUB_PROBE = 'server/package.json';
/** 缺对端**且**显式豁免**时才 skip；缺对端而没豁免 ⇒ 不 skip ⇒ 用例照跑并在断言处红。 */
const CITATIONS_SKIP = crossRepoUnavailable(DESKTOP_ROOT, DDN_HUB_PROBE);

/** `server/test` 下所有 `*.test.js` 的 basename → 绝对路径列表（同名会存多条）。 */
const SERVER_TEST_INDEX = (() => {
  const index = new Map<string, string[]>();
  if (CITATIONS_SKIP) return index;
  const { root } = probeDdnHubFile(DESKTOP_ROOT, DDN_HUB_PROBE);
  const testRoot = path.join(root, 'server', 'test');
  if (!existsSync(testRoot)) return index;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.test.js')) {
        const b = entry;
        index.set(b, [...(index.get(b) ?? []), full]);
      }
    }
  };
  walk(testRoot);
  return index;
})();

/** 登记册里所有 `xxx.test.js:NNN` 形式的出处。 */
const CITATIONS: { g: string; file: string; line: number }[] = (() => {
  const out: { g: string; file: string; line: number }[] = [];
  for (const [ g, why ] of Object.entries(DOCUMENTED_ELSEWHERE)) {
    for (const m of why.matchAll(/([\w.-]+\.test\.js):(\d+)/g)) {
      out.push({ g, file: m[1], line: Number(m[2]) });
    }
  }
  return out;
})();

describe('§7 G 系列：覆盖率索引必须完整（Δ240）', () => {
  it('⚠️ 量具自证：解析器必须真的读出了 G 系列（否则下面全是恒真）', () => {
    expect(DEFINED.length, '一条 G 定义行都没解析出来 —— 表格结构变了？本守卫会静默放行').toBeGreaterThanOrEqual(15);
    // 拿一个**已知存在的**编号自证（不是「数量非零」这种弱判据）
    expect(DEFINED, 'G-1 不在解析结果里').toContain('G-1');
    expect(DEFINED, 'G-16 不在解析结果里').toContain('G-16');
  });

  it('⚠️ 量具自证：客户端自标注集合本身不能是空的', () => {
    // 防空抽：NAMED 为空时「全部有登记」会退化成「靠表撑着」
    expect(NAMED_IN_CLIENT.size, '客户端测试里一个 G 编号都没有 —— grep 路径坏了吧').toBeGreaterThanOrEqual(5);
    expect(NAMED_IN_CLIENT.has('G-4')).toBe(true);
  });

  it('⭐ 主断言：每条 G 项要么在客户端按编号自标注，要么有书面登记', () => {
    const undocumented = DEFINED.filter(
      (g) => !NAMED_IN_CLIENT.has(g) && !(g in DOCUMENTED_ELSEWHERE),
    );
    expect(
      undocumented,
      `这些验收项既没有测试按编号自标注，也没写进 DOCUMENTED_ELSEWHERE：\n`
      + undocumented.join(', ')
      + '\n⇒ 要么补一条自标注，要么写清「为什么不在范围内」。'
      + '\n   ⚠️ 判据提醒：「没自标注」**不等于**「没覆盖」——'
      + '若确实已覆盖，请把编号补进对应测试的 describe/it 名字里。',
    ).toEqual([]);
  });

  it('⚠️ 登记必须承重：每条都要有非空理由，且理由要指向具体问题', () => {
    for (const [ g, why ] of Object.entries(DOCUMENTED_ELSEWHERE)) {
      expect(why.trim().length, `${g} 的登记理由是空的`).toBeGreaterThan(10);
      // 反向：登记的 G 项必须真的被定义过（全 plan 范围），否则打错字也看不出来
      expect(DEFINED, `${g} 被登记了，但它在 plan 里没有定义行 —— 登记过期了，还是编号打错了？`).toContain(g);
    }
  });

  it('ⓘ 覆盖面记录：哪些 G 项是客户端自标注的（改测试名时这条会提醒你）', () => {
    const inClient = DEFINED.filter((g) => NAMED_IN_CLIENT.has(g));
    // ⭐ 下界 = **实测值 7**（G-3 / G-4 / G-7 / G-8 / G-9 / G-10 / G-11），
    //   **不是**含注释的粗 grep 结果（那会数到 15 个，注释里的提及不算自标注）。
    //   只钉下界：新增自标注不会红（那不是退化），**变少才会红**。
    expect(inClient.length, '客户端自标注的 G 项变少了 —— 是被删了还是改名了？')
      .toBeGreaterThanOrEqual(7);
  });

  /* ────────────────────────── Δ294 新增 ────────────────────────── */

  it('⚠️ 量具自证：§7 的行范围必须真解析出来了（否则下一条恒真）', () => {
    expect(IN_SECTION_7.size, '§7 一条 G 行都没解析到 —— 「## 7.」标题写法变了？').toBeGreaterThanOrEqual(15);
    // 拿**已知的一对**自证，不是「数量非零」那种弱判据
    expect(IN_SECTION_7.has('G-1'), 'G-1 不在 §7 里').toBe(true);
    expect(IN_SECTION_7.has('G-21'), 'G-21 不在 §7 里 —— Δ294 回填的 8 条掉了？').toBe(true);
  });

  it('⭐ Δ294：任何被定义过的 G 项都必须出现在 §7 里（§7 是唯一权威表）', () => {
    const missing = DEFINED.filter((g) => !IN_SECTION_7.has(g));
    expect(
      missing,
      `这些 G 项在 plan 里有定义行，却不在 [§7 验收门槛](#7-验收门槛可测g-系列) 里：\n`
      + missing.join(', ')
      + '\n⇒ §7 是读者查「验收门槛」的**唯一**入口，缺一条就等于这条门槛不存在。'
      + '\n   请把它的定义行补进 §7（Δ294 已把 G-13~G-16 / G-18~G-21 回填过一次）。',
    ).toEqual([]);
  });

  it.skipIf(CITATIONS_SKIP)('⚠️ 量具自证：出处索引必须真读到文件，且解析出足够多的 file:line', () => {
    expect(
      SERVER_TEST_INDEX.size,
      crossRepoMissingMessage(DESKTOP_ROOT, DDN_HUB_PROBE),
    ).toBeGreaterThan(0);
    expect(
      CITATIONS.length,
      '登记册里一条 `xxx.test.js:NNN` 都没解析出来 —— 解析规则坏了？（空数组会让主断言恒真）',
    ).toBeGreaterThanOrEqual(5);
  });

  it.skipIf(CITATIONS_SKIP)('⭐ Δ294：登记册引用的 file:line 必须真存在、无同名歧义、且行号在文件内', () => {
    const bad: string[] = [];
    for (const c of CITATIONS) {
      const hits = SERVER_TEST_INDEX.get(c.file);
      if (!hits) { bad.push(`${c.g}：文件不存在 ${c.file}`); continue; }
      if (hits.length > 1) {
        bad.push(`${c.g}：${c.file} 在 server/test 下有 ${hits.length} 个同名文件，判定不了引用的是哪个`);
        continue;
      }
      const total = readFileSync(hits[0] as string, 'utf8').split('\n').length;
      if (c.line < 1 || c.line > total) {
        bad.push(`${c.g}：${c.file}:${c.line} 越界（该文件共 ${total} 行）`);
      }
    }
    expect(
      bad,
      `登记册的出处指不到东西：\n${bad.join('\n')}`
      + '\n⚠️ 本条**只**核「文件存在 + 行号在范围内」——'
      + '抓不到「行号存在但指的是别的东西」那一类语义漂移（Δ294 的 G-14 就是那种，是人读出来的）。',
    ).toEqual([]);
  });
});
