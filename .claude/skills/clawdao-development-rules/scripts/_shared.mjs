import fs from 'node:fs';
import path from 'node:path';

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function readText(p) {
  return fs.readFileSync(p, 'utf8');
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

export function writeText(p, content) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, content, 'utf8');
}

export function render(template, vars) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}

export function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function normalizeVersion(value) {
  if (!value) return null;
  const v = String(value).trim().replace(/^version\s*[:=]\s*/i, '');
  const withV = v.startsWith('v') ? v : `v${v}`;
  return /^v\d+\.\d+\.\d+$/.test(withV) ? withV : null;
}

export function versionBare(version) {
  return String(version).replace(/^v/, '');
}

/** 版本线：v1.0.34 -> v1；v2.1.0 -> v2 */
export function lineFor(version) {
  const normalized = normalizeVersion(version);
  if (!normalized) return null;
  return `v${normalized.replace(/^v/, '').split('.')[0]}`;
}

export function versionDir(root, version) {
  const line = lineFor(version);
  return path.join(root, 'docs', 'plans', line, version);
}

export function listVersionEntries(root) {
  const plans = path.join(root, 'docs', 'plans');
  if (!exists(plans)) return [];
  const entries = [];
  for (const lineDir of fs.readdirSync(plans, { withFileTypes: true })) {
    if (!lineDir.isDirectory() || !/^v\d+$/.test(lineDir.name)) continue;
    const base = path.join(plans, lineDir.name);
    for (const d of fs.readdirSync(base, { withFileTypes: true })) {
      if (d.isDirectory() && /^v\d+\.\d+\.\d+$/.test(d.name)) {
        entries.push({ line: lineDir.name, version: d.name, dir: path.join(base, d.name) });
      }
    }
  }
  return entries;
}

export function listVersionDirs(root) {
  return listVersionEntries(root).map((e) => e.version);
}

export function compareVersions(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function latestVersion(root) {
  const dirs = listVersionDirs(root).sort(compareVersions);
  return dirs.length ? dirs[dirs.length - 1] : null;
}

export function versionFromAgents(root) {
  const p = path.join(root, 'AGENTS.md');
  if (!exists(p)) return null;
  const text = readText(p);
  const matches = [...text.matchAll(/当前代码版本[^\n]*?(\d+\.\d+\.\d+)/g)];
  return matches.length ? `v${matches[0][1]}` : null;
}

export function slugify(input, fallback = 'plan') {
  const normalized = String(input || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || fallback;
}

export function readJson(p) {
  try {
    return JSON.parse(readText(p));
  } catch {
    return null;
  }
}

export function replaceManagedBlock(content, begin, end, block) {
  const start = content.indexOf(begin);
  const stop = content.indexOf(end);
  if (start !== -1 && stop !== -1 && stop > start) {
    return content.slice(0, start) + block + content.slice(stop + end.length);
  }
  return null;
}

export function insertAfterFirstH1(content, block) {
  const lines = content.split('\n');
  const h1 = lines.findIndex((line) => /^#\s+/.test(line));
  if (h1 === -1) return `${block}\n\n${content}`;
  lines.splice(h1 + 1, 0, '', block);
  return lines.join('\n');
}

export function upsertMarkedSection(content, begin, end, block) {
  const replaced = replaceManagedBlock(content, begin, end, block);
  if (replaced !== null) return replaced;
  const trimmed = content.replace(/\s+$/, '');
  return `${trimmed}\n\n${block}\n`;
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function rel(root, p) {
  return toPosix(path.relative(root, p));
}

/** 刷新 docs/plans/README.md 与每条版本线的 README 的版本索引。 */
export function updateVersionIndexes(root) {
  const plans = path.join(root, 'docs', 'plans');
  if (!exists(plans)) return;
  const entries = listVersionEntries(root).sort((a, b) => compareVersions(a.version, b.version));
  const statusOf = (dir) => {
    const readme = path.join(dir, 'README.md');
    if (!exists(readme)) return '—';
    const head = readText(readme).split('\n').slice(0, 12).join('\n');
    return (head.match(/状态[：:]\s*(🟢|🟡|🔴|📝|⏸|⛔)/) || [])[1] || '—';
  };

  const lines = [...new Set(entries.map((e) => e.line))].sort();
  for (const line of lines) {
    const lineEntries = entries.filter((e) => e.line === line);
    const block = [
      '<!-- VERSION-INDEX:BEGIN -->',
      '| 版本 | 状态 | 入口 |',
      '|---|---|---|',
      ...lineEntries.map(
        (e) => `| ${e.version} | ${statusOf(e.dir)} | [README](${e.version}/README.md) |`,
      ),
      '<!-- VERSION-INDEX:END -->',
    ].join('\n');
    const readme = path.join(plans, line, 'README.md');
    if (exists(readme)) {
      writeText(
        readme,
        upsertMarkedSection(
          readText(readme),
          '<!-- VERSION-INDEX:BEGIN -->',
          '<!-- VERSION-INDEX:END -->',
          block,
        ),
      );
    }
  }

  const allBlock = [
    '<!-- VERSION-INDEX:BEGIN -->',
    '| 版本 | 状态 | 入口 |',
    '|---|---|---|',
    ...entries.map(
      (e) => `| ${e.version} | ${statusOf(e.dir)} | [README](${e.line}/${e.version}/README.md) |`,
    ),
    '<!-- VERSION-INDEX:END -->',
  ].join('\n');
  const plansReadme = path.join(plans, 'README.md');
  if (exists(plansReadme)) {
    writeText(
      plansReadme,
      upsertMarkedSection(
        readText(plansReadme),
        '<!-- VERSION-INDEX:BEGIN -->',
        '<!-- VERSION-INDEX:END -->',
        allBlock,
      ),
    );
  }
}
