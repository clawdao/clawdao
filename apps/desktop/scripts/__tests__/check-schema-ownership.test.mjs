/**
 * `scripts/audit/check-schema-ownership.mjs` 的测试 —— plan 076 W6。
 *
 * ⭐ 这个守卫取代了旧的 `scripts/extract-migrations.mjs`（590 行）——
 *   后者从 Rust 的 `database/migrations.rs` **解析**出 DDL（要认 4 种 Rust 语法形态）
 *   再写进 `.sql`。Rust 的业务 DB 层整族退役后，它**没有来源可抽了** ⇒ 已删除。
 *   ⇒ 新的守卫是**单向**的：只回答「schema 有且只有一份吗？」。
 *
 * ## 这个测试要证明什么
 *
 * ① **正常态绿**（真实仓库 + 隔离的 fixture 目录）。
 * ② ⭐⭐ **ABAB：守卫有牙齿** ——
 *    在 Rust 侧放一个 `CREATE TABLE` ⇒ 守卫**必须红** ⇒ 撤掉 ⇒ **回绿**。
 *    （没有这条，守卫可能是个「永远绿」的摆设。）
 * ③ ⭐ **守卫是只读的** —— 跑一遍之后 `migrations/**` **一个字节都不能变**
 *    （旧脚本会写 `.sql` ⇒ 门禁写仓库文件是坏味道）。
 * ④ 条件判据两边不一致 ⇒ 红（判据错了会**丢数据**）。
 *
 * 运行：`node --test apps/desktop/scripts/__tests__/check-schema-ownership.test.mjs`
 * （也被 `yarn workspace @clawdao/desktop run test` 的通配符带上。）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkSchemaOwnership } from '../../../../scripts/audit/check-schema-ownership.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../..');

/* ------------------------------------------------------------------ 工具 */

/** 建一个隔离的 fixture 目录（migrations / conditions / rust src）。 */
function makeFixture({ rustDdl = null, conditions = null, sqlFiles = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'clawdao-schema-guard-'));
  const migrationsDir = join(root, 'migrations');
  const conditionsFile = join(root, 'generated', 'schema-conditions.ts');
  const rustSrcDir = join(root, 'rust-src');
  mkdirSync(migrationsDir, { recursive: true });
  mkdirSync(dirname(conditionsFile), { recursive: true });
  mkdirSync(rustSrcDir, { recursive: true });

  const files =
    sqlFiles ??
    [
      {
        name: '001_schema.sql',
        body: 'CREATE TABLE IF NOT EXISTS t1 (id TEXT PRIMARY KEY);',
      },
      {
        name: '002_schema.sql',
        body: 'ALTER TABLE t1 ADD COLUMN note TEXT',
        flags: '（原实现容错：失败也继续）（⛔ 条件执行：判据 needs_x）',
      },
    ];
  for (const f of files) {
    writeFileSync(
      join(migrationsDir, f.name),
      [
        `-- ${f.name} —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。`,
        '--',
        `-- 条目：${Number(f.name.slice(0, 3))} / ${files.length}${f.flags ?? ''}`,
        '-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。',
        '--',
        '-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。',
        '',
        f.body,
        '',
      ].join('\n'),
      'utf-8',
    );
  }

  writeFileSync(
    conditionsFile,
    conditions ??
      [
        'export const SCHEMA_CONDITIONS = {',
        '  "needs_x": {',
        '    "kind": "columnsNotNull",',
        '    "table": "t1",',
        '    "columns": ["note"]',
        '  }',
        '} as const satisfies Record<string, SchemaCondition>;',
        '',
      ].join('\n'),
    'utf-8',
  );

  if (rustDdl) {
    writeFileSync(join(rustSrcDir, 'probe.rs'), rustDdl, 'utf-8');
  }

  return { root, migrationsDir, conditionsFile, rustSrcDir };
}

/** 把整个目录树的内容哈希成一个串（用来证明「守卫没写过任何文件」）。 */
function hashTree(dir) {
  const h = createHash('sha256');
  for (const f of readdirSync(dir).sort()) {
    h.update(f);
    h.update(readFileSync(join(dir, f)));
  }
  return h.digest('hex');
}

/** 把检查结果里所有 problem 拼成一段可断言的文本。 */
function problemsText(result) {
  return result.checks.flatMap((c) => c.problems).join('\n');
}

/* ------------------------------------------------------------------ 测试 */

test('① 正常态：真实仓库绿', () => {
  const result = checkSchemaOwnership();
  assert.equal(
    result.ok,
    true,
    `守卫判负：\n${problemsText(result)}`,
  );
});

test('① 正常态：隔离 fixture 绿', () => {
  const fx = makeFixture();
  try {
    const result = checkSchemaOwnership({
      root: fx.root,
      migrationsDir: fx.migrationsDir,
      conditionsFile: fx.conditionsFile,
      rustSrcDir: fx.rustSrcDir,
      requiredConditions: ['needs_x'],
    });
    assert.equal(result.ok, true, `守卫判负：\n${problemsText(result)}`);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('② ABAB（fixture）：Rust 侧放一个 CREATE TABLE ⇒ 守卫必须红 ⇒ 撤掉 ⇒ 回绿', () => {
  const fx = makeFixture();
  try {
    const opts = {
      root: fx.root,
      migrationsDir: fx.migrationsDir,
      conditionsFile: fx.conditionsFile,
      rustSrcDir: fx.rustSrcDir,
      requiredConditions: ['needs_x'],
    };

    // A —— 绿
    assert.equal(checkSchemaOwnership(opts).ok, true);

    // B —— 变异：Rust 侧出现第二份 DDL 源
    const probe = join(fx.rustSrcDir, 'probe.rs');
    writeFileSync(
      probe,
      'pub async fn migrate(pool: &Pool<Sqlite>) {\n    sqlx::query("CREATE TABLE IF NOT EXISTS sneaky (id TEXT)");\n}\n',
      'utf-8',
    );
    const red = checkSchemaOwnership(opts);
    assert.equal(red.ok, false, '守卫没抓到 Rust 侧的第二份 DDL 源 ⇒ 它没牙齿');
    assert.match(problemsText(red), /Rust 侧出现 DDL/);

    // C —— 还原 ⇒ 回绿
    rmSync(probe);
    assert.equal(checkSchemaOwnership(opts).ok, true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('② ABAB（真实仓库）：临时放一个 CREATE TABLE ⇒ 红 ⇒ 撤掉 ⇒ 回绿', () => {
  // ⭐ 用**唯一**文件名 ⇒ 并发跑不会互相踩。
  //   （这个 .rs 文件不被任何 `mod` 声明 ⇒ cargo 不会编译它 ⇒ 不会打断构建。）
  const probeName = `__schema_ownership_probe_${process.pid}_${Date.now()}.rs`;
  const probe = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src', probeName);
  try {
    const before = checkSchemaOwnership();
    assert.equal(before.ok, true, `变异前就不绿：\n${problemsText(before)}`);

    writeFileSync(
      probe,
      '// 临时探针：模拟「有人在 Rust 侧又写了一份 DDL」。\nconst _DDL: &str = "CREATE TABLE sneaky (id TEXT)";\n',
      'utf-8',
    );
    const red = checkSchemaOwnership();
    assert.equal(red.ok, false, '守卫没抓到真实仓库里的第二份 DDL 源 ⇒ 它没牙齿');
    assert.match(problemsText(red), /Rust 侧出现 DDL/);

    rmSync(probe);
    const after = checkSchemaOwnership();
    assert.equal(after.ok, true, `撤掉探针后没回绿：\n${problemsText(after)}`);
  } finally {
    if (existsSync(probe)) rmSync(probe);
  }
});

test('③ 守卫是只读的：跑一遍后 migrations/** 一个字节都没变', () => {
  const migrationsDir = join(REPO_ROOT, 'packages', 'clawdao', 'migrations');
  const before = hashTree(migrationsDir);
  const result = checkSchemaOwnership();
  assert.equal(result.ok, true, `守卫判负：\n${problemsText(result)}`);
  const after = hashTree(migrationsDir);
  assert.equal(after, before, '守卫改了 migrations/** ⇒ 它不是只读的');
});

test('④ 判据两边不一致 ⇒ 红', () => {
  // ④-a：conditions 定义了 `needs_x`，但没有任何 .sql 用到它 ⇒ 孤儿判据
  const a = makeFixture({
    sqlFiles: [
      {
        name: '001_schema.sql',
        body: 'CREATE TABLE IF NOT EXISTS t1 (id TEXT PRIMARY KEY);',
      },
    ],
  });
  try {
    const result = checkSchemaOwnership({
      root: a.root,
      migrationsDir: a.migrationsDir,
      conditionsFile: a.conditionsFile,
      rustSrcDir: a.rustSrcDir,
      requiredConditions: ['needs_x'],
    });
    assert.equal(result.ok, false, '孤儿判据没被抓到');
    assert.match(problemsText(result), /没有任何 \.sql 用到它/);
  } finally {
    rmSync(a.root, { recursive: true, force: true });
  }

  // ④-b：conditions 定义了 `needs_x`，但 .sql 表头里用的是别的名字
  const b = makeFixture({
    conditions: [
      'export const SCHEMA_CONDITIONS = {',
      '  "needs_other": {',
      '    "kind": "columnsNotNull",',
      '    "table": "t1",',
      '    "columns": ["note"]',
      '  }',
      '} as const satisfies Record<string, SchemaCondition>;',
      '',
    ].join('\n'),
    sqlFiles: [
      {
        name: '001_schema.sql',
        body: 'CREATE TABLE IF NOT EXISTS t1 (id TEXT PRIMARY KEY);',
        flags: '（⛔ 条件执行：判据 needs_x）',
      },
    ],
  });
  try {
    const result = checkSchemaOwnership({
      root: b.root,
      migrationsDir: b.migrationsDir,
      conditionsFile: b.conditionsFile,
      rustSrcDir: b.rustSrcDir,
      requiredConditions: [],
    });
    assert.equal(result.ok, false, '判据对不上没被抓到');
    assert.match(problemsText(result), /没定义/);
  } finally {
    rmSync(b.root, { recursive: true, force: true });
  }
});

test('⑤ 表头仍引用已退役的抽取器 / Rust DDL 源 ⇒ 红', () => {
  const fx = makeFixture();
  try {
    const p = join(fx.migrationsDir, '001_schema.sql');
    const content = readFileSync(p, 'utf-8').replace(
      '-- 守卫：',
      '-- 数据源：apps/desktop/src-tauri/src/database/migrations.rs\n-- 守卫：',
    );
    writeFileSync(p, content, 'utf-8');
    const result = checkSchemaOwnership({
      root: fx.root,
      migrationsDir: fx.migrationsDir,
      conditionsFile: fx.conditionsFile,
      rustSrcDir: fx.rustSrcDir,
      requiredConditions: ['needs_x'],
    });
    assert.equal(result.ok, false, '表头里的死引用没被抓到');
    assert.match(problemsText(result), /已退役/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
