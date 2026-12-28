#!/usr/bin/env node
/**
 * 文档链接完整性检查 —— 防止文档随文件移动而静默烂掉。
 *
 * 2026-09-16 首次跑出 385 条断链：文件搬进版本文件夹后相对深度没跟着改，
 * 以及整段子系统被删/改名后链接还指着旧路径。没有检查器时没人会发现。
 *
 * ── Δ295 扩展：锚点也查，并把它接进 CI ──────────────────────────────────
 * 此前**只查相对路径，`#锚` 一律跳过** ⇒ 标题被改过/挪走之后，
 * 指向它的页内链接会**静默失效**，而本脚本对此完全满意。
 *
 * ⚠️⚠️ 而且它**从未进过 CI**（Δ295 实测）：`git log --all -S'check:doc-links'
 *   -- .github/` **返回空**，而它是被 209 条断链逼出来的（`7a2421a3`）。
 *   ⇒ 「写下来的规则」与「会跑的规则」是两件事。
 *
 * ── 锚点分两类，判据完全不同，混在一起查必然一边假报一边漏报 ────────────
 *   ① **标题锚点** `#§7` / `foo.md#3-开发环境` —— 拿目标文件的标题 slug 比。
 *      slug 口径必须**与 GitHub 一致**，见 `slug()` 的注释（Δ295 在这里踩过，
 *      且症状极具欺骗性）。
 *   ② **源码行锚点** `agentRouter.ts#L1051` —— GitHub 在非 markdown 文件上用
 *      `#L<行号>` / `#L<起>-L<止>`，**与标题 slug 毫无关系**。
 *      ⚠️ 第一版探针把这两类当同一类查，**673 条里 272 条假报**（全是 `#L…`）。
 *
 * usage: node scripts/check-doc-links.mjs
 *   DOC_LINKS_FILES=a.md,b.md   只查这几个文件（测试性接缝，见下）
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const ROOT = process.cwd();

// 这些目录里的「链接」不是链接：
//   - packages/web/src/skills/   第三方 skill 包（从别处抄来）
//   - src-tauri/vendor/          vendored crate
//   - .claude/skills*            skill 编写模板：`{url}` / `path` / `url-1` 是占位符，
//                                `[file](./references/file.md)` 是被**引号引起来当反例**的
//   - .agents/                   .claude/ 的镜像
const SKIP = [
  'packages/web/src/skills/',
  'apps/desktop/src-tauri/vendor/',
  '.claude/skills/',
  '.claude/skills-agents/',
  '.agents/',
];

const tracked = new Set(
  // ⚠ 必须用 `-z`：默认的 `git ls-files` 会把**非 ASCII 路径**按 C 转义
  // 加引号输出（core.quotePath）⇒ `docs/guides/公众号+codex/…md` 在集合里
  // 变成 `"docs/guides/\345\205\254…md"` ⇒ 与豁免清单里的原始路径比不上
  // ⇒ 闸门误报"豁免的文件不在 git 索引里"（2026-10-24 实测）。
  // `-z` 是 NUL 分隔、**不做任何转义**，路径是原样。
  execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean),
);

/**
 * ⭐⭐ **slug 口径必须与 GitHub 一致** —— Δ295 在这里踩过，且症状极具欺骗性。
 *
 * GitHub（`github-slugger`）：小写 → 去 HTML → **去标点但保留下划线与连字符**
 * → 空格转连字符。
 *
 * ⚠️⚠️ 我第一版写的是 `/[^\p{L}\p{N}\s-]/gu`（**把下划线也剥掉**），
 *   然后用它去校验**同一个仓里用同一套错误口径生成的链接** ——
 *   ⇒ **量具与被测对象同源同缺陷，错误互相抵消，全绿**。
 *   实测漏掉的是 plan 065 里 `quota_expired` 那条（写成了 `quotaexpired`）。
 *   ⇒ **判据不能与被测对象共用同一个可能出错的口径。**
 */
function slug(t) {
  return t
    .trim()
    .toLowerCase()
    .replace(/<[!/a-z].*?>/ig, '')
    .replace(/[^-_\p{L}\p{N}\s]/gu, '')
    .replace(/\s/g, '-');
}

/** markdown 文件里所有标题的锚点集合（重复标题按 GitHub 补 `-1`/`-2`）。 */
const anchorCache = new Map();
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const out = new Set();
  const seen = new Map();
  let src = '';
  try {
    src = readFileSync(join(ROOT, file), 'utf8');
  } catch {
    anchorCache.set(file, out);
    return out;
  }
  // ⚠ 必须按 /\r?\n/ 切：仓库的 core.autocrlf=true ⇒ **Windows 签出的 .md 是
  // CRLF**，而 JS 正则里的 `.` **不匹配 \r**（行终止符）⇒ 带 \r 的标题行
  // 一条都匹配不上 ⇒ 目标文件的标题集合是空的 ⇒ 所有指向它的锚点都被误判成
  // 断链（Windows 上 480 条假断链；CI 是 Linux/LF，所以一直没暴露）。
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^#{1,6} (.+)$/);
    if (!m) continue;
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  anchorCache.set(file, out);
  return out;
}

/** 一个文件的行数；读不到返回 -1。 */
function lineCountOf(file) {
  try {
    // 同上：Windows 签出是 CRLF，按 /\r?\n/ 切才不会多算一行。
    return readFileSync(join(ROOT, file), 'utf8').split(/\r?\n/).length;
  } catch {
    return -1;
  }
}

// ⚠️ 每行都用**同一个** `g` 正则迭代 —— 每次 `matchAll` 内部会克隆正则并
//    从 `R.lastIndex` 起算，所以 `lastIndex` 必须是 0。构造后从未被 test/exec
//    动过；下面每行都断言一次（Δ295 在这里排查过一次计数对不上）。
const LINK_SRC = '\\[[^\\]]*\\]\\(([^)\\s]+?)(?:\\s+"[^"]*")?\\)';
const LINE_ANCHOR = /^L\d+(-L\d+)?$/;

/** 只查这几个文件（测试性接缝）。**造假的被测对象，而不是改真文档。** */
const ONLY = (process.env.DOC_LINKS_FILES ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * 已知断链豁免清单（`scripts/.doc-links-exempt`）—— **逐条链接**登记，
 * 每条必须带理由，且**不许养僵尸**（条目对应的那条链接现在必须仍然断着）。
 *
 * ⚠️ 豁免的**粒度是「这一条链接」而不是「这个文件」**：
 *    原来一行只写文件，于是该文件里的**任何**断链都被一起放行 ——
 *    往一个已豁免的文件里新写错一个链接，检查器一声不吭。
 *    ⇒ 豁免从「对这个文件开免检」变成「对这一条具体链接放行」，
 *      新增的断链立刻会红。
 *    清单格式：`<仓库内路径>  <断链原文>  # 理由`
 *
 * ⚠️ 豁免的**文件照样被扫**，只是没被登记的那条断链不计入失败 ——
 *    这样才能执行「不许养僵尸」那条判据。若豁免的文件直接不扫，
 *    清单就会变成一个只增不减的坟场（Δ292 同一族纪律）。
 */
const EXEMPT_FILE = 'scripts/.doc-links-exempt';
/** key = `<file>\t<link原文>` */
const exemptKey = (file, raw) => `${file}\t${raw}`;
const exempt = new Map();
if (existsSync(join(ROOT, EXEMPT_FILE))) {
  readFileSync(join(ROOT, EXEMPT_FILE), 'utf8')
    // ⚠ 必须按 /\r?\n/ 切：JS 正则里的 `.` **不匹配 \r**（行终止符），
    // 而 .doc-links-exempt 是 CRLF 文件 ⇒ 行尾那个 \r 会让下面那条正则
    // 匹配失败 ⇒ 每一条豁免都被判成"格式不对" ⇒ 闸门在扫任何文档之前
    // 就退出了（2026-10-24 实测）。
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim() || line.trimStart().startsWith('#')) return;
      // ⭐ 链接原文用**双引号**包起来再解析 —— 不用引号的话，
      //    一条纯锚点链接（`#5-项目介绍ppt大纲`）会被「`#` 后面是理由」这条规则
      //    从中间切开，解析出一个空链接 + 半句理由。引号让切分无歧义，
      //    链接里含空格或 `#` 都不受影响。
      const q = line.match(/^\s*(\S+)\s+"([^"]*)"\s*(.*)$/);
      if (!q) {
        console.error(
          `✗ ${EXEMPT_FILE}:${i + 1}  豁免条目格式不对：${line.trim()}`
            + `\n  ⇒ 格式必须是 \`<文件>  "<断链原文>"  # 理由\`（链接原文用双引号包住，`
            + `否则纯锚点链接会被理由分隔符切开）。`,
        );
        process.exit(1);
      }
      const [ , file, link, tail ] = q;
      const why = tail.replace(/^#\s*/, '').trim();
      if (!why) {
        console.error(`✗ ${EXEMPT_FILE}:${i + 1}  豁免条目没有理由：${file}  ${link}`);
        process.exit(1);
      }
      const key = exemptKey(file, link);
      if (exempt.has(key)) {
        console.error(`✗ ${EXEMPT_FILE}:${i + 1}  豁免条目重复：${key.replace('\t', '  ')}`);
        process.exit(1);
      }
      exempt.set(key, why);
    });
}
for (const key of exempt.keys()) {
  const [ p ] = key.split('\t');
  if (!tracked.has(p)) {
    console.error(`✗ ${EXEMPT_FILE}  豁免的文件不在 git 索引里（打错字？）：${p}`);
    process.exit(1);
  }
}

const files = [...tracked]
  .filter((f) => /\.mdx?$/.test(f))
  .filter((f) => !SKIP.some((p) => f.startsWith(p)))
  .filter((f) => ONLY.length === 0 || ONLY.includes(f));

let hits = 0;
let skippedScheme = 0;
let relChecked = 0;
let relBroken = 0;
let anchorChecked = 0;
let anchorBroken = 0;
/** 被豁免的**具体链接**数（按 `文件\t链接` 去重）。
 *  ⭐ 必须去重：同一个 `a.md#L12` 会先在「相对路径」判一次（文件不存在 ⇒ +1）、
 *    再在「锚点」判一次（锚点目标不存在 ⇒ 又 +1）—— 不去重会把一条断链报成两条。 */
const exemptHits = new Set();
const problems = [];

/** 这条链接（在本文件里）是不是被**逐条**豁免了 */
const isExemptLink = (file, raw) => exempt.has(exemptKey(file, raw));

for (const file of files) {
  const base = dirname(file);
  const text = readFileSync(join(ROOT, file), 'utf8');
  const lines = text.split('\n');

  // ⭐⭐⭐ **跳过围栏代码块**（2026-10-23 修）：
  //   markdown 渲染器**不会**把代码块里的 `[...](...)` 变成链接 ⇒ 它不是链接
  //   ⇒ 不该被当成断链。
  //   现场：plan 076 §3.6.20 里贴了一段抽取正则
  //     `const re = /invoke(?:<[^>]*>)?\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;`
  //   它被 LINK_SRC 匹成了「链接」，target = `[a-zA-Z_][a-zA-Z0-9_]*`
  //   ⇒ 报成一条断链 ⇒ **文档写得越具体，闸门越容易误报**（方向完全错了）。
  //   ⇒ 判据：进入围栏（``` 或 ~~~）后，其间（含围栏行本身）全部不算链接。
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    // 围栏行：行首（≤3 空格）可有 ``` 或 ~~~（3 个以上）
    const fence = lines[i].match(/^ {0,3}(`{3,}|~{3,})/);
    if (inFence) {
      if (fence) inFence = false; // 收尾围栏
      continue; // 围栏内的内容不是链接
    }
    if (fence) {
      inFence = true;
      continue; // 开围栏那一行
    }

    // ⭐ 每行新建正则：杜绝 `lastIndex` 跨行漂移（Δ295 踩过计数对不上）
    const re = new RegExp(LINK_SRC, 'g');
    const found = [...lines[i].matchAll(re)];
    hits += found.length;

    for (const m of found) {
      const raw = m[1].trim();
      if (/^(https?:|mailto:|tel:|data:)/.test(raw)) {
        skippedScheme += 1;
        continue;
      }
      const hash = raw.indexOf('#');
      const target = hash < 0 ? raw : raw.slice(0, hash);
      const frag = hash < 0 ? '' : raw.slice(hash + 1);

      // ── 相对路径（原有逻辑，判据未改）──
      if (target !== '') {
        relChecked += 1;
        const resolved = normalize(join(base, target));
        if (!tracked.has(resolved) && !existsSync(join(ROOT, resolved))) {
          if (isExemptLink(file, raw)) exemptHits.add(exemptKey(file, raw));
          else { console.error(`${file}:${i + 1}  ${raw}`); relBroken += 1; }
        }
      }

      // ── 锚点（Δ295 新增）──
      if (frag === '') continue;
      anchorChecked += 1;
      const resolvedFile = target === '' ? file : normalize(join(base, target));
      const isExempt = isExemptLink(file, raw);
      const flag = () => {
        if (isExempt) exemptHits.add(exemptKey(file, raw));
        else anchorBroken += 1;
      };

      // ② 源码行锚点：核文件存在 + 行号在范围内（**与标题 slug 无关**）
      if (LINE_ANCHOR.test(frag)) {
        if (!existsSync(join(ROOT, resolvedFile))) {
          if (isExempt) { flag(); continue; }
          problems.push(`${file}:${i + 1}  ${raw}  → 文件不存在`);
          anchorBroken += 1;
        } else {
          const total = lineCountOf(resolvedFile);
          const first = Number(frag.match(/^L(\d+)/)[1]);
          if (first > total) {
            if (isExempt) { flag(); continue; }
            problems.push(
              `${file}:${i + 1}  ${raw}  → 行号越界（该文件共 ${total} 行）`,
            );
            anchorBroken += 1;
          }
        }
        continue;
      }

      // ① 标题锚点：核目标文件里有这个 slug
      if (!existsSync(join(ROOT, resolvedFile))) {
        if (isExempt) { flag(); continue; }
        problems.push(`${file}:${i + 1}  ${raw}  → 锚点目标文件不存在`);
        anchorBroken += 1;
      } else if (/\.mdx?$/.test(resolvedFile)) {
        if (!anchorsOf(resolvedFile).has(frag)) {
          if (isExempt) { flag(); continue; }
          problems.push(`${file}:${i + 1}  ${raw}  → 目标文件里没有这个标题`);
          anchorBroken += 1;
        }
      }
      // 非 markdown 文件上的非行号锚点：GitHub 不生成，本脚本不管
    }
  }
}

// ── ⭐ 防空抽：链接一条都没匹配到时，上面全是恒真，必须硬失败 ──
//   （Δ293 教训：空扫描与「一切正常」长得一模一样。）
const EXPECT_MIN_HITS = 500;
if (ONLY.length === 0) {
  if (hits < EXPECT_MIN_HITS) {
    console.error(
      `\n✗ 只匹配到 ${hits} 条 markdown 链接（预期 ≥${EXPECT_MIN_HITS}）——`
        + `LINK 正则或文件清单坏了，本次检查等于没跑。请修脚本，不要当成「全绿」。`,
    );
    process.exit(1);
  }
  if (anchorChecked === 0) {
    console.error(
      `\n✗ 一条锚点链接都没解析到（anchorChecked = 0）—— 锚点判定写坏了，`
        + `本次锚点检查等于没跑。请修脚本，不要当成「全绿」。`,
    );
    process.exit(1);
  }
}

if (problems.length) {
  console.error('\n断锚点：');
  for (const p of problems) console.error(`  ${p}`);
}

// ── ⭐ 不许养僵尸：豁免条目对应的文件**现在必须仍然有断链** ──
//   有人把链接修好之后条目就失效了，必须删掉，否则豁免清单只增不减。
//   判据是「**现在**还断着吗」，不是「被访问过吗」。
const zombies = [...exempt.keys()].filter((k) => !exemptHits.has(k));
if (zombies.length) {
  console.error(
    `\n✗ ${EXEMPT_FILE} 里有 ${zombies.length} 条**僵尸豁免**（这条链接已经不断了）：`
      + `\n${zombies.map((z) => `  · ${z.replace('\t', '  ')}`).join('\n')}`
      + `\n  ⇒ 请把这些行从豁免清单里删掉 —— 豁免是为了「暂时修不了」，`
      + `不是永久免除检查。`,
  );
  process.exit(1);
}

const exemptTotal = exemptHits.size;
const broken = relBroken + anchorBroken;
console.log(
  `\n检查 ${files.length} 个文件 · 命中 ${hits} 条（协议跳过 ${skippedScheme}）`
  + `\n  · 相对链接 ${relChecked} 条（断 ${relBroken}）`
  + `\n  · 锚点 ${anchorChecked} 条（断 ${anchorBroken}）`
  + `\n  · 断链合计 ${broken}`
  + (exempt.size
    ? `\n  · 已按 ${EXEMPT_FILE} 逐条豁免 ${exempt.size} 条具体链接`
      + `（覆盖 ${new Set([...exempt.keys()].map((k) => k.split('\t')[0])).size} 个文件；`
      + `理由逐条写在清单里，且不许养僵尸）`
    : ''),
);
if (broken) {
  console.error(
    '\n修法：\n'
      + '  · 相对路径：目标搬走了 → 改成新相对路径；目标已删除 → 去掉链接只留文字。\n'
      + '  · 标题锚点：标题被改过 → 按**现在的标题**重算 slug（口径见 slug() 的注释）；\n'
      + '    整节被删 → 去掉锚点只留文字。\n'
      + '  · 源码行锚点：文件或行号漂了 → 更新行号；文件没了 → 去掉锚点。\n'
      + '**不要**指到"看起来像"的东西上。',
  );
  process.exit(1);
}
