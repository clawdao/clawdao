#!/usr/bin/env node
/**
 * 初始化 ClawCode 版本化研发规范。
 *
 * 用法：
 *   node scaffold.mjs --root . --version v1.0.0 --project-name "My Project"
 *   node scaffold.mjs --root . --version v1.0.1 --dry-run
 *
 * 行为：
 *   - 创建 docs/plans/<line>/<version>/、docs/plans/_templates/、docs/release-notes/、docs/audits/
 *   - 复制计划/审计/backlog/基线/checklist/release 模板
 *   - 写 docs/plans/README.md、docs/plans/<line>/README.md、版本 README
 *   - 在 AGENTS.md 注入/更新受管块（不覆盖已有正文）
 *   - 幂等；--force 覆盖模板与版本 README
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exists,
  ensureDir,
  readText,
  writeText,
  render,
  todayISO,
  normalizeVersion,
  versionBare,
  lineFor,
  readJson,
  versionFromAgents,
  compareVersions,
  replaceManagedBlock,
  insertAfterFirstH1,
  updateVersionIndexes,
} from './_shared.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..');
const ASSETS = path.join(SKILL_DIR, 'assets');

const BEGIN = '<!-- BEGIN clawcode-development-rules -->';
const END = '<!-- END clawcode-development-rules -->';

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

function main() {
  const { flags, values } = parse(process.argv.slice(2));
  const root = path.resolve(values.root || process.cwd());
  const version = normalizeVersion(values.version || 'v1.0.0');
  const dryRun = flags.has('dry-run');
  const force = flags.has('force');

  if (!version) {
    console.error('错误：--version 必须是 vX.Y.Z（例如 v1.0.0）。');
    process.exit(1);
  }

  const pkg = readJson(path.join(root, 'package.json'));
  const projectName =
    values['project-name'] ||
    (pkg && pkg.name ? String(pkg.name).replace(/^@[^/]+\//, '') : path.basename(root));
  const date = values.date || todayISO();
  const currentVersion = versionFromAgents(root);
  if (currentVersion && compareVersions(version, currentVersion) < 0 && !force) {
    console.error(`错误：${version} 低于 AGENTS.md 当前版本 ${currentVersion}，拒绝回退。`);
    console.error('确实要回退请加 --force，并同步所有包版本。');
    process.exit(1);
  }
  const bare = versionBare(version);
  const line = lineFor(version);
  const vars = { PROJECT_NAME: projectName, VERSION: version, VERSION_BARE: bare, LINE: line, DATE: date };

  const actions = [];
  const plan = (kind, target, content, options = {}) => {
    actions.push({ kind, target, content, options });
  };

  const dirs = [
    path.join(root, 'docs', 'plans', line, version),
    path.join(root, 'docs', 'plans', '_templates'),
    path.join(root, 'docs', 'release-notes'),
    path.join(root, 'docs', 'audits'),
  ];
  for (const dir of dirs) {
    if (!dryRun) ensureDir(dir);
  }

  const templateMap = [
    ['plan-template.md', 'plan.md'],
    ['fix-plan-template.md', 'fix-plan.md'],
    ['audit-plan-template.md', 'audit-plan.md'],
    ['backlog-template.md', 'backlog.md'],
    ['baseline-template.md', 'baseline.md'],
    ['version-README.md', 'version-readme.md'],
    ['acceptance-checklist.md', 'acceptance-checklist.md'],
    ['release-notes-template.md', 'release-notes.md'],
  ];
  for (const [src, dest] of templateMap) {
    const content = render(readText(path.join(ASSETS, src)), vars);
    plan('template', path.join(root, 'docs', 'plans', '_templates', dest), content, { force });
  }

  const plansReadme = render(readText(path.join(ASSETS, 'plans-README.md')), vars);
  plan('doc', path.join(root, 'docs', 'plans', 'README.md'), plansReadme, { force: false });

  const lineReadme = `# ${line} — 版本索引\n\n> 大版本索引。版本号以 \`docs/plans/${line}/\` 下的目录名为准。\n\n<!-- VERSION-INDEX:BEGIN -->\n<!-- VERSION-INDEX:END -->\n`;
  plan('doc', path.join(root, 'docs', 'plans', line, 'README.md'), lineReadme, { force: false });

  const versionReadme = render(readText(path.join(ASSETS, 'version-README.md')), vars);
  plan('doc', path.join(root, 'docs', 'plans', line, version, 'README.md'), versionReadme, { force });

  const releaseReadme = `# Release Notes\n\n> 每个版本一份：\`RELEASE-NOTES-<vX.Y.Z>.md\`。版本号必须等于 \`docs/plans/<版本线>/\` 下的目录名。\n`;
  plan('doc', path.join(root, 'docs', 'release-notes', 'README.md'), releaseReadme, { force: false });

  const changelog = `# Changelog\n\n> 面向开发者。格式参考 Keep a Changelog；版本号必须等于 \`docs/plans/<版本线>/\` 下的目录名。\n\n## [Unreleased]\n\n## [${version}] - ${date}\n\n- 初始化版本化研发规范。\n`;
  plan('doc', path.join(root, 'CHANGELOG.md'), changelog, { force: false });

  const notesContent = render(readText(path.join(ASSETS, 'release-notes-template.md')), vars);
  plan('doc', path.join(root, 'docs', 'release-notes', `RELEASE-NOTES-${version}.md`), notesContent, { force: false });

  // AGENTS.md：注入/更新受管块
  const agentsPath = path.join(root, 'AGENTS.md');
  const block = render(readText(path.join(ASSETS, 'AGENTS.md.block.md')), vars);
  if (!exists(agentsPath)) {
    plan('agents', agentsPath, `# AGENTS.md\n\n${block}\n`, { force: true });
  } else {
    const current = readText(agentsPath);
    const replaced = replaceManagedBlock(current, BEGIN, END, block);
    let next;
    if (replaced !== null) {
      next = replaced;
    } else {
      next = `${insertAfterFirstH1(current, block)}\n`;
    }
    plan('agents', agentsPath, next, { force: true });
  }

  for (const action of actions) {
    const rel = path.relative(root, action.target) || action.target;
    if (dryRun) {
      console.log(`[dry-run] ${action.kind.padEnd(8)} ${rel}`);
      continue;
    }
    if (exists(action.target) && !action.options.force) {
      console.log(`[skip]    ${action.kind.padEnd(8)} ${rel}（已存在）`);
      continue;
    }
    writeText(action.target, action.content);
    console.log(`[write]   ${action.kind.padEnd(8)} ${rel}`);
  }

  if (!dryRun) updateVersionIndexes(root);

  console.log('');
  console.log(`项目：${projectName}`);
  console.log(`版本：${version}（目录 docs/plans/${line}/${version}/）`);
  console.log('下一步：');
  console.log(`  1. 检查 AGENTS.md 顶部与 docs/plans/${line}/<version>/README.md`);
  console.log('  2. 新建第一份计划：');
  console.log(`     node ${path.relative(process.cwd(), path.join(SCRIPT_DIR, 'new-plan.mjs'))} --type plan --title "第一份计划" --slug first-plan`);
  console.log('  3. 校验版本一致性：');
  console.log(`     node ${path.relative(process.cwd(), path.join(SCRIPT_DIR, 'check-version.mjs'))} --root .`);
}

main();
