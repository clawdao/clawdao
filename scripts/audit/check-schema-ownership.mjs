#!/usr/bin/env node
/**
 * **schema 所有权守卫** —— plan 076 W6。
 *
 * ## 它取代了什么
 *
 * 旧守卫 `scripts/extract-migrations.mjs`（590 行）做的是**双向**的事：
 * 从 Rust 的 `database/migrations.rs` **解析**出 DDL（要认 4 种 Rust 语法形态），
 * 再写进 `packages/clawdao/migrations/*.sql`，然后 `--check` 比对两边。
 *
 * ⭐ plan 076 W6：Rust 的业务 DB 层**整族退役** ⇒ Rust 侧**不再有 DDL**
 *   ⇒ `.sql` 就是**唯一**事实来源 ⇒ 「从 Rust 抽 DDL」这件事**没有来源可抽了**
 *   ⇒ 那个脚本留着就是**误导**（它会让人以为还能重新生成）。
 *
 * ⇒ 本脚本是**单向守卫**：只**读**，只回答一个问题 ——
 *   **「schema 有且只有一份吗？」**
 *
 * ## 三条检查
 *
 * ① `packages/clawdao/migrations/*.sql` 集合**自洽**
 *    （编号连续、每份有表头、表头里的序号与文件名一致、
 *      表头**不得**再引用已退役的抽取器 / Rust DDL 源）。
 * ② `packages/clawdao/src/server/generated/schema-conditions.ts` 里定义的
 *    **条件判据**与 `.sql` 表头里用到的判据**完全一致**（不多不少）。
 *    ⭐ 判据错了会**丢数据**（无条件化的重建 ⇒ 旧库上把表重建掉）⇒ 必须两边对齐。
 * ③ **Rust 侧不存在第二份 DDL 源** ——
 *    `apps/desktop/src-tauri/src` 下的 `*.rs` 里若出现 `CREATE TABLE` /
 *    `ALTER TABLE` / `DROP TABLE` … ⇒ **判负**。
 *    ⭐ 这条是「单一机制」这件事的**牙齿**：有了它，谁想在 Rust 侧再加一份
 *      schema，CI 会当场变红（而不是等到老库上两套 schema 打架）。
 *
 * ## ⭐ 本脚本**只读**
 *
 * 绝不写 `packages/clawdao/migrations/**`（旧脚本会写 —— 门禁写仓库文件是坏味道：
 * 跑一次 CI 就可能改工作区）。它只 `readFileSync`。
 *
 * 用法：
 *   node scripts/audit/check-schema-ownership.mjs           # 门禁（CI 用）
 *   node scripts/audit/check-schema-ownership.mjs --json    # 机读
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const DEFAULT_PATHS = {
  migrationsDir: join(ROOT, 'packages', 'clawdao', 'migrations'),
  conditionsFile: join(
    ROOT,
    'packages',
    'clawdao',
    'src',
    'server',
    'generated',
    'schema-conditions.ts',
  ),
  rustSrcDir: join(ROOT, 'apps', 'desktop', 'src-tauri', 'src'),
};

/** 表头最多读几行 —— 与 sidecar `loadMigrations()` 的 `slice(0, 8)` 对齐。 */
const HEADER_LINES = 8;

/** 已退役、**不得**再出现在表头里的东西（它们指向的文件/脚本已经不存在了）。 */
const RETIRED_REFERENCES = [
  'extract-migrations',
  'src-tauri/src/database',
];

/**
 * ⭐ 两条**承重**的条件判据 —— 它们错了会**丢数据**：
 *   - `needs_rebuild`     —— employees 表旧列带 NOT NULL 时要**重建**成可空
 *   - `needs_fts_rebuild` —— memories_v2_fts 缺 `tokenize=` 时要**重建** FTS
 *
 * ⚠️ 这是**数据**不是逻辑 ⇒ 做成可覆盖的选项（测试的 fixture 用自己的判据名）。
 */
const REQUIRED_CONDITIONS = ['needs_rebuild', 'needs_fts_rebuild'];

/** DDL 关键字（Rust 侧若出现 ⇒ 有第二份 schema 源）。 */
const DDL_RE =
  /\b(?:CREATE\s+(?:VIRTUAL\s+)?(?:TABLE|INDEX|UNIQUE\s+INDEX|TRIGGER|VIEW)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX|VIEW|TRIGGER))\b/i;

/* ------------------------------------------------------------------ 工具 */

/** 递归列出目录下的 `*.rs` 文件。 */
function listRustFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...listRustFiles(abs));
    else if (abs.endsWith('.rs')) out.push(abs);
  }
  return out;
}

/**
 * 剥掉 Rust 注释 —— 注释里提一嘴 `CREATE TABLE` 不算 DDL。
 *
 * ⭐ **字符串字面量的内容原样保留** —— 因为 Rust 里的 DDL **就住在字符串里**
 *   （`sqlx::query("CREATE TABLE …")`）⇒ 把字符串抹掉等于**把真 DDL 一起抹掉**
 *   （实测：守卫对着一个 `const _: &str = "CREATE TABLE …"` 判绿 ⇒ 没牙齿）。
 *   字符串是**整体**消费的 ⇒ 字符串里的 `//` 不会被误当成行注释。
 * ⭐ 块注释里的换行**原样保留** ⇒ 剥完之后行号与原文**一致**。
 * ⚠️ `'` **不**当字符串界定符：Rust 的生命周期 `'a` 长得像字符字面量，
 *   当成字符串会把后面一大片代码吞掉 ⇒ 反而**漏检**真 DDL。
 */
function stripRustComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    // 行注释
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    // 块注释（可嵌套）—— 换行保留 ⇒ 行号不变
    if (c === '/' && src[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (src[i] === '\n') out += '\n';
          i++;
        }
      }
      continue;
    }
    // 字符串字面量 —— **内容原样保留**
    if (c === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      out += src.slice(start, i);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** 从 `.sql` 表头里读「条目：N / M」与「判据 X」。 */
function parseHeader(header) {
  const entry = /条目：\s*(\d+)\s*\/\s*(\d+)/.exec(header);
  const cond = /判据\s+([a-z_][a-z0-9_]*)/.exec(header);
  return {
    index: entry ? Number(entry[1]) : null,
    total: entry ? Number(entry[2]) : null,
    condition: cond ? cond[1] : null,
  };
}

/**
 * 读 `SCHEMA_CONDITIONS` 里定义的判据名（**只取顶层键**）。
 *
 * ⚠️ 嵌套对象里也有 `"kind"` / `"table"` / `"columns"` / `"marker"` 这些键
 *   ⇒ 不能用「所有 `"xxx":`」来数 ⇒ 这里按**花括号深度**只取第 1 层。
 */
function parseDefinedConditions(ts) {
  const start = ts.indexOf('SCHEMA_CONDITIONS');
  if (start < 0) return null;
  const body = ts.slice(ts.indexOf('{', start));
  const names = new Set();
  const re = /"([a-z_][a-z0-9_]*)"\s*:\s*\{/g;
  let m;
  while ((m = re.exec(body))) {
    const before = body.slice(0, m.index);
    const depth = (before.match(/\{/g) || []).length - (before.match(/\}/g) || []).length;
    if (depth === 1) names.add(m[1]);
  }
  return names;
}

/* ------------------------------------------------------------------ 检查 */

/** ① `.sql` 集合自洽 + 表头不引用已退役的东西。 */
function checkMigrations(migrationsDir) {
  const problems = [];
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const usedConditions = new Set();

  const numbered = files.map((f) => {
    const m = /^(\d{3})_schema\.sql$/.exec(f);
    return { file: f, num: m ? Number(m[1]) : null };
  });

  for (const { file, num } of numbered) {
    if (num === null) {
      problems.push(`${file}：文件名不合法（必须是 NNN_schema.sql）`);
    }
  }
  const good = numbered.filter((n) => n.num !== null);
  for (let i = 0; i < good.length; i++) {
    if (good[i].num !== i + 1) {
      problems.push(
        `编号不连续：第 ${i + 1} 个文件是 ${good[i].file}（期望 ${String(i + 1).padStart(3, '0')}_schema.sql）`,
      );
    }
  }

  for (const { file, num } of good) {
    const abs = join(migrationsDir, file);
    const content = readFileSync(abs, 'utf-8');
    const header = content.split('\n').slice(0, HEADER_LINES).join('\n');
    const firstLine = content.split('\n')[0] ?? '';

    if (!firstLine.startsWith('-- ') || !firstLine.includes(file)) {
      problems.push(`${file}：第 1 行不是「以 -- 开头且含自己文件名」的表头`);
    }
    const parsed = parseHeader(header);
    if (parsed.index === null) {
      problems.push(`${file}：表头里没有「条目：N / M」`);
    } else if (parsed.index !== num) {
      problems.push(`${file}：表头写「条目 ${parsed.index}」，与文件名序号 ${num} 不符`);
    } else if (parsed.total !== good.length) {
      problems.push(`${file}：表头写「共 ${parsed.total} 条」，实际 ${good.length} 条`);
    }
    for (const dead of RETIRED_REFERENCES) {
      if (header.includes(dead)) {
        problems.push(`${file}：表头仍引用已退役的「${dead}」`);
      }
    }
    if (parsed.condition) usedConditions.add(parsed.condition);
  }

  return { problems, usedConditions, count: good.length };
}

/** ② 判据定义与使用必须完全一致。 */
function checkConditions(defined, used, required) {
  const problems = [];
  if (defined === null) {
    problems.push('schema-conditions.ts 里找不到 `SCHEMA_CONDITIONS`');
    return problems;
  }
  for (const name of used) {
    if (!defined.has(name)) problems.push(`.sql 用到了判据「${name}」，但 schema-conditions.ts 里没定义`);
  }
  for (const name of defined) {
    if (!used.has(name)) problems.push(`schema-conditions.ts 定义了判据「${name}」，但没有任何 .sql 用到它`);
  }
  for (const name of required) {
    if (!defined.has(name)) problems.push(`承重判据「${name}」不见了`);
  }
  return problems;
}

/** ③ Rust 侧不得有第二份 DDL 源。 */
function checkNoRustDdl(rustSrcDir, root) {
  const problems = [];
  for (const abs of listRustFiles(rustSrcDir)) {
    const src = readFileSync(abs, 'utf-8');
    const code = stripRustComments(src);
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (DDL_RE.test(lines[i])) {
        problems.push(
          `${relative(root, abs).split(sep).join('/')}:${i + 1}：Rust 侧出现 DDL「${lines[i].trim().slice(0, 80)}」`,
        );
      }
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ 主流程 */

/**
 * 跑全部三条检查。
 *
 * @param {object} [options]
 * @param {string} [options.root]         仓库根（用于相对路径显示）
 * @param {string} [options.migrationsDir] `.sql` 目录
 * @param {string} [options.conditionsFile] 判据文件
 * @param {string} [options.rustSrcDir]    Rust 源码目录
 * @param {string[]} [options.requiredConditions] 必须存在的「承重」判据名
 */
export function checkSchemaOwnership(options = {}) {
  const paths = { ...DEFAULT_PATHS, ...options };
  const root = options.root ?? ROOT;
  const required = options.requiredConditions ?? REQUIRED_CONDITIONS;

  const mig = checkMigrations(paths.migrationsDir);
  const defined = parseDefinedConditions(readFileSync(paths.conditionsFile, 'utf-8'));
  const condProblems = checkConditions(defined, mig.usedConditions, required);
  const rustProblems = checkNoRustDdl(paths.rustSrcDir, root);

  const checks = [
    {
      name: '① migrations/*.sql 集合自洽（编号连续 / 表头齐全 / 不引用已退役的来源）',
      problems: mig.problems,
    },
    {
      name: '② 条件判据：.sql 用到的 == schema-conditions.ts 定义的',
      problems: condProblems,
    },
    {
      name: '③ Rust 侧不存在第二份 DDL 源（CREATE/ALTER/DROP TABLE…）',
      problems: rustProblems,
    },
  ];

  return {
    ok: checks.every((c) => c.problems.length === 0),
    checks,
    stats: {
      sqlFiles: mig.count,
      conditionsDefined: defined ? [...defined].sort() : [],
      conditionsUsed: [...mig.usedConditions].sort(),
    },
    root,
  };
}

function main() {
  const asJson = process.argv.includes('--json');
  const result = checkSchemaOwnership();

  if (asJson) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exit(result.ok ? 0 : 1);
  }

  console.log('🔒 schema 所有权守卫（plan 076 W6）—— schema 有且只有一份\n');
  for (const c of result.checks) {
    if (c.problems.length === 0) {
      console.log(`   ✅ ${c.name}`);
    } else {
      console.log(`   ❌ ${c.name}`);
      for (const p of c.problems) console.log(`      - ${p}`);
    }
  }
  console.log(
    `\n   .sql 文件：${result.stats.sqlFiles} 份；` +
      `判据 定义=[${result.stats.conditionsDefined.join(', ')}] 使用=[${result.stats.conditionsUsed.join(', ')}]`,
  );

  if (!result.ok) {
    console.error('\n❌ schema 所有权守卫判负。');
    process.exit(1);
  }
  console.log('\n✅ schema 所有权守卫通过。');
}

// 作为脚本直接运行时才执行（被 import 时不跑）。
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
