#!/usr/bin/env node
/**
 * 校验版本一致性。
 *
 * 用法：
 *   node check-version.mjs --root .
 *   node check-version.mjs --root . --version v1.0.34
 *   node check-version.mjs --root . --json
 *
 * 检查：
 *   - 版本目录存在
 *   - AGENTS.md 当前版本 = 目录名
 *   - package.json / workspace 包 / tauri.conf.json / Cargo.toml 版本 = 目录名
 *   - 每份计划的“归属” = 目录名
 *   - 版本 README 存在且有计划索引
 *   - release notes 是否存在（警告）
 *
 * 退出码：0 = 无 error；1 = 有 error。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  exists,
  readText,
  readJson,
  normalizeVersion,
  versionBare,
  versionFromAgents,
  latestVersion,
  lineFor,
} from './_shared.mjs';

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

function cargoPackageVersion(text) {
  const lines = text.split('\n');
  let inPackage = false;
  for (const line of lines) {
    if (/^\s*\[package\]\s*$/.test(line)) {
      inPackage = true;
      continue;
    }
    if (/^\s*\[/.test(line)) {
      if (inPackage) break;
      continue;
    }
    if (inPackage) {
      const m = line.match(/^\s*version\s*=\s*["']([^"']+)["']/);
      if (m) return m[1];
    }
  }
  return null;
}

function listMarkdown(dir) {
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.md') && d.name !== 'README.md')
    .map((d) => d.name);
}

function main() {
  const { flags, values } = parse(process.argv.slice(2));
  const root = path.resolve(values.root || process.cwd());
  const expected = normalizeVersion(values.version || versionFromAgents(root) || latestVersion(root));
  const json = flags.has('json');
  const errors = [];
  const warnings = [];

  const error = (msg) => errors.push(msg);
  const warn = (msg) => warnings.push(msg);

  if (!expected) {
    console.error('错误：无法确定版本。请传 --version vX.Y.Z，或确保 AGENTS.md 有“当前代码版本”。');
    process.exit(1);
  }
  const bare = versionBare(expected);
  const line = lineFor(expected);
  const versionDir = path.join(root, 'docs', 'plans', line, expected);

  if (exists(versionDir)) {
    // ok
  } else {
    error(`版本目录不存在：docs/plans/${line}/${expected}/`);
  }

  // AGENTS.md
  const agentsPath = path.join(root, 'AGENTS.md');
  if (!exists(agentsPath)) {
    warn('AGENTS.md 不存在（建议 scaffold.mjs 初始化）。');
  } else {
    const text = readText(agentsPath);
    const hasBare = new RegExp(`当前代码版本[^\\n]*?${bare.replace(/\./g, '\\.')}`).test(text);
    const hasV = new RegExp(`当前代码版本[^\\n]*?v${bare.replace(/\./g, '\\.')}`).test(text);
    if (!hasBare && !hasV) error(`AGENTS.md 的“当前代码版本”不是 ${bare}。`);
  }

  // package.json
  const packageFiles = [
    'package.json',
    'apps/desktop/package.json',
    'packages/web/package.json',
    'packages/clawdao/package.json',
  ];
  for (const relFile of packageFiles) {
    const p = path.join(root, relFile);
    if (!exists(p)) continue;
    const pkg = readJson(p);
    if (!pkg || !pkg.version) continue;
    if (pkg.version === bare) continue;
    if (pkg.version === '0.0.0') {
      warn(`${relFile}: version 是 0.0.0，未对齐 ${bare}。`);
      continue;
    }
    error(`${relFile}: version=${pkg.version} ≠ ${bare}`);
  }

  // tauri.conf.json
  const tauriCandidates = [
    'apps/desktop/src-tauri/tauri.conf.json',
    'src-tauri/tauri.conf.json',
    'apps/desktop/tauri.conf.json',
  ];
  let tauriFound = false;
  for (const relFile of tauriCandidates) {
    const p = path.join(root, relFile);
    if (!exists(p)) continue;
    tauriFound = true;
    const conf = readJson(p);
    if (conf && conf.version && conf.version !== bare) {
      error(`${relFile}: version=${conf.version} ≠ ${bare}`);
    }
  }
  if (!tauriFound && exists(path.join(root, 'apps', 'desktop', 'src-tauri'))) {
    warn('apps/desktop/src-tauri 存在，但未找到 tauri.conf.json。');
  }

  // Cargo.toml
  const cargoCandidates = ['apps/desktop/src-tauri/Cargo.toml', 'src-tauri/Cargo.toml'];
  let cargoFound = false;
  for (const relFile of cargoCandidates) {
    const p = path.join(root, relFile);
    if (!exists(p)) continue;
    cargoFound = true;
    const version = cargoPackageVersion(readText(p));
    if (version && version !== bare) {
      error(`${relFile}: [package] version=${version} ≠ ${bare}`);
    }
  }
  if (!cargoFound && exists(path.join(root, 'apps', 'desktop', 'src-tauri'))) {
    warn('apps/desktop/src-tauri 存在，但未找到 Cargo.toml。');
  }

  // 计划归属
  if (exists(versionDir)) {
    const files = listMarkdown(versionDir);
    if (!files.length) warn(`版本目录还没有计划：docs/plans/${line}/${expected}/`);
    for (const file of files) {
      const text = readText(path.join(versionDir, file));
      const head = text.split('\n').slice(0, 60).join('\n');
      const ownerLine = head.split('\n').find((l) => /归属(?:版本)?/.test(l));
      if (!ownerLine) {
        warn(`${file}: 缺少“归属：${expected}”头部。`);
        continue;
      }
      if (!ownerLine.includes(expected)) {
        error(`${file}: 归属行不是 ${expected} → ${ownerLine.trim()}`);
      }
      if (!/状态\**\s*[：:]/.test(head)) {
        warn(`${file}: 缺少“状态：”头部。`);
      }
    }

    const readme = path.join(versionDir, 'README.md');
    if (!exists(readme)) {
      error(`缺少版本看板：docs/plans/${line}/${expected}/README.md`);
    } else if (!readText(readme).includes('<!-- PLAN-INDEX:BEGIN -->')) {
      warn('版本 README 缺少 PLAN-INDEX 标记，索引可能不会自动刷新。');
    }
  }

  // release notes
  const notes = path.join(root, 'docs', 'release-notes', `RELEASE-NOTES-${expected}.md`);
  if (!exists(notes)) warn(`release notes 尚未创建：docs/release-notes/RELEASE-NOTES-${expected}.md`);

  // git tag（信息项，不作为 error）
  let tagExists = null;
  try {
    const out = execFileSync('git', ['tag', '-l', expected], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    tagExists = out === expected;
    if (!tagExists) warn(`git tag ${expected} 尚未创建（发布前需用户授权）。`);
  } catch {
    tagExists = null;
  }

  if (json) {
    console.log(JSON.stringify({ version: expected, root, tagExists, errors, warnings }, null, 2));
  } else {
    console.log(`版本一致性检查：${expected}`);
    console.log(`根目录：${root}`);
    console.log('');
    if (!errors.length && !warnings.length) {
      console.log('✅ 全部通过');
    }
    for (const w of warnings) console.log(`⚠️  ${w}`);
    for (const e of errors) console.log(`❌ ${e}`);
    console.log('');
    console.log(`错误 ${errors.length} / 警告 ${warnings.length}`);
  }

  process.exit(errors.length ? 1 : 0);
}

main();
