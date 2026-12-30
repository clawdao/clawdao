#!/usr/bin/env node
/**
 * 新建版本计划，并刷新版本 README / docs/plans 索引。
 *
 * 用法：
 *   node new-plan.mjs --type plan --title "会话身份统一" --slug session-identity
 *   node new-plan.mjs --type fix  --title "派工死循环" --slug dispatch-deadloop
 *   node new-plan.mjs --type audit --title "弹窗审计" --slug dialog-audit
 *   node new-plan.mjs --type backlog --title "上一版未做" --slug v1.0.3-deferred
 *   node new-plan.mjs --type baseline --title "测试基线" --slug baseline
 *
 * 可选：--root . --version v1.0.34 --date 2026-11-08 --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exists,
  readText,
  writeText,
  render,
  todayISO,
  normalizeVersion,
  versionBare,
  slugify,
  versionFromAgents,
  latestVersion,
  upsertMarkedSection,
  updateVersionIndexes,
  lineFor,
} from './_shared.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..');
const ASSETS = path.join(SKILL_DIR, 'assets');

const TYPES = {
  plan: { template: 'plan-template.md', label: '主计划' },
  fix: { template: 'fix-plan-template.md', label: '修复' },
  audit: { template: 'audit-plan-template.md', label: '审计' },
  backlog: { template: 'backlog-template.md', label: 'backlog' },
  baseline: { template: 'baseline-template.md', label: '基线' },
};

function parse(argv) {
  const out = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out.values[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out.values[key] = next;
      i += 1;
    } else {
      out.flags.add(key);
    }
  }
  return out;
}

function listMarkdown(dir) {
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.md') && d.name !== 'README.md')
    .map((d) => d.name);
}

function parsePlan(file, dir) {
  const text = readText(path.join(dir, file));
  const lines = text.split('\n');
  const titleLine = lines.find((line) => /^#\s+/.test(line)) || '';
  const title = titleLine
    .replace(/^#\s+/, '')
    .replace(/^(fix-)?\d{2,4}\s*[—–-]\s*/, '')
    .trim();
  const head = lines.slice(0, 50).join('\n');
  const status = (head.match(/状态\**\s*[：:]\s*(🟢|🟡|🔴|📝|⏸|⛔)/) || [])[1] || '—';
  let number;
  let kind;
  if (/^fix-(\d+)-/.test(file)) {
    number = `fix-${file.match(/^fix-(\d+)-/)[1]}`;
    kind = '修复';
  } else {
    number = (file.match(/^(\d{2,4})-/) || [])[1] || '—';
    if (file.endsWith('-audit.md')) kind = '审计';
    else if (/-backlog(?:-|\.md$)/.test(file)) kind = 'backlog';
    else if (/-baseline(?:-|\.md$)/.test(file)) kind = '基线';
    else kind = '主计划';
  }
  const order = { 主计划: 0, 修复: 1, 审计: 2, backlog: 3, 基线: 4 };
  const sortKey = `${order[kind] ?? 9}-${number.replace(/\D/g, '').padStart(4, '0')}`;
  return { file, title: title || file, status, number, kind, sortKey };
}

function buildPlanIndex(dir) {
  const rows = listMarkdown(dir).map((f) => parsePlan(f, dir)).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  if (!rows.length) {
    return [
      '<!-- PLAN-INDEX:BEGIN -->',
      '| 编号 | 类型 | 文档 | 状态 |',
      '|---|---|---|---|',
      '| — | — | 还没有计划；用 `new-plan.mjs` 新建 | — |',
      '<!-- PLAN-INDEX:END -->',
    ].join('\n');
  }
  const body = rows.map((r) => {
    const label = r.title.replace(/\|/g, '\\|');
    return `| ${r.number} | ${r.kind} | [${label}](${r.file}) | ${r.status} |`;
  });
  return ['<!-- PLAN-INDEX:BEGIN -->', '| 编号 | 类型 | 文档 | 状态 |', '|---|---|---|---|', ...body, '<!-- PLAN-INDEX:END -->'].join('\n');
}

function main() {
  const { flags, values } = parse(process.argv.slice(2));
  const root = path.resolve(values.root || process.cwd());
  const type = values.type || 'plan';
  const meta = TYPES[type];
  if (!meta) {
    console.error(`错误：--type 必须是 ${Object.keys(TYPES).join(' / ')}。`);
    process.exit(1);
  }
  const title = values.title;
  if (!title) {
    console.error('错误：缺少 --title。');
    process.exit(1);
  }

  const version = normalizeVersion(values.version || versionFromAgents(root) || latestVersion(root));
  if (!version) {
    console.error('错误：找不到当前版本。请先跑 scaffold.mjs，或传 --version vX.Y.Z。');
    process.exit(1);
  }
  const line = lineFor(version);
  const dir = path.join(root, 'docs', 'plans', line, version);
  if (!exists(dir)) {
    console.error(`错误：版本目录不存在：docs/plans/${line}/${version}/`);
    console.error('先建版本：node scaffold.mjs --version ' + version);
    process.exit(1);
  }

  const files = listMarkdown(dir);
  let number;
  if (type === 'fix') {
    const max = files.reduce((acc, f) => {
      const m = f.match(/^fix-(\d+)-/);
      return m ? Math.max(acc, Number(m[1])) : acc;
    }, 0);
    number = String(max + 1).padStart(max + 1 > 99 ? 3 : 2, '0');
  } else {
    // 主序列在同一大版本线内跨小版本全局递增
    let max = 0;
    const lineBase = path.join(root, 'docs', 'plans', line);
    const versionDirs = exists(lineBase)
      ? fs.readdirSync(lineBase, { withFileTypes: true }).filter((d) => d.isDirectory() && /^v\d+\.\d+\.\d+$/.test(d.name))
      : [];
    for (const versionDir of versionDirs) {
      for (const f of listMarkdown(path.join(lineBase, versionDir.name))) {
        const m = f.match(/^(\d{2,4})-/);
        if (m) max = Math.max(max, Number(m[1]));
      }
    }
    number = String(max + 1).padStart(3, '0');
  }

  const fallback = type === 'fix' ? 'fix' : 'plan';
  let slug = values.slug ? slugify(values.slug, fallback) : slugify(title, fallback);
  if (!values.slug && slug === fallback && /[^\x00-\x7F]/.test(title)) {
    console.warn('提示：标题含非 ASCII 字符，文件名使用回退 slug。建议传 --slug。');
  }
  if (type === 'audit' && !slug.endsWith('-audit')) slug = `${slug}-audit`;

  const filename = type === 'fix' ? `fix-${number}-${slug}.md` : `${number}-${slug}.md`;
  const target = path.join(dir, filename);
  if (exists(target)) {
    console.error(`错误：文件已存在：docs/plans/${line}/${version}/${filename}`);
    process.exit(1);
  }

  const localTemplate = path.join(root, 'docs', 'plans', '_templates', meta.template);
  const templatePath = exists(localTemplate) ? localTemplate : path.join(ASSETS, meta.template);
  const date = values.date || todayISO();
  const content = render(readText(templatePath), {
    PROJECT_NAME: values['project-name'] || path.basename(root),
    VERSION: version,
    VERSION_BARE: versionBare(version),
    DATE: date,
    NUMBER: number,
    TITLE: title,
    SLUG: slug,
    FILENAME: filename,
  });

  if (flags.has('dry-run')) {
    console.log(`[dry-run] 将创建 docs/plans/${line}/${version}/${filename}`);
    console.log(content.split('\n').slice(0, 12).join('\n'));
    return;
  }

  writeText(target, content);
  console.log(`[write] docs/plans/${line}/${version}/${filename}`);

  const versionReadme = path.join(dir, 'README.md');
  if (exists(versionReadme)) {
    const next = upsertMarkedSection(
      readText(versionReadme),
      '<!-- PLAN-INDEX:BEGIN -->',
      '<!-- PLAN-INDEX:END -->',
      buildPlanIndex(dir),
    );
    writeText(versionReadme, next);
    console.log(`[index] docs/plans/${line}/${version}/README.md`);
  } else {
    console.warn(`提示：缺少 ${version}/README.md，未刷新计划索引。`);
  }

  updateVersionIndexes(root);
  console.log('');
  console.log(`已创建 ${meta.label}：${filename}`);
  console.log('下一步：补 §0 取证与 §1 方案，拍板后再实施。');
}

main();
