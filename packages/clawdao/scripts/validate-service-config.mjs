#!/usr/bin/env node
/**
 * validate-service-config.mjs — JSON-Schema validator for service manifests.
 *
 * Companion to the `clawdao-add-third-party-service` skill and to
 * `scripts/ci/setup-embedded-services.cjs`. Run as:
 *
 *   node apps/desktop/scripts/validate-service-config.mjs <path-to-manifest.json>
 *
 * Exits 0 on success, non-zero on any schema violation. Output is
 * human-readable, one error per line.
 *
 * We hand-roll the validator against the JSON-Schema in
 * `.claude/skills/clawdao-add-third-party-service/schema/service.schema.json`
 * rather than pulling in `ajv` or `zod` as a dependency — the schema is
 * small and stable, and a 200-line validator keeps the dev install zero
 * cost. Upgrade when the schema outgrows this file.
 */

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';
import { resolve } from 'node:path';

const args = argv.slice(2);
if (args.length < 1) {
  console.error('usage: validate-service-config.mjs <service-manifest.json>');
  exit(2);
}
const manifestPath = resolve(args[0]);

let raw;
try {
  raw = readFileSync(manifestPath, 'utf8');
} catch (e) {
  console.error(`cannot read ${manifestPath}: ${e.message}`);
  exit(1);
}

let manifest;
try {
  manifest = JSON.parse(raw);
} catch (e) {
  console.error(`${manifestPath}: invalid JSON: ${e.message}`);
  exit(1);
}

const errors = [];

function fail(msg, path) {
  errors.push(path ? `${path}: ${msg}` : msg);
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkType(value, expected) {
  if (expected === 'string') return typeof value === 'string';
  if (expected === 'integer') return Number.isInteger(value);
  if (expected === 'number') return typeof value === 'number';
  if (expected === 'boolean') return typeof value === 'boolean';
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object') return isObject(value);
  if (Array.isArray(expected)) {
    return expected.some((t) => checkType(value, t));
  }
  return true;
}

function checkPattern(value, pattern) {
  if (typeof value !== 'string') return true;
  return new RegExp(pattern).test(value);
}

// ── top-level ────────────────────────────────────────────────────────

const REQUIRED_TOP = ['name', 'version', 'runtime'];
for (const k of REQUIRED_TOP) {
  if (!(k in manifest)) fail(`missing required key "${k}"`, '');
}

if ('name' in manifest) {
  if (!checkType(manifest.name, 'string')) {
    fail('name must be a string', 'name');
  } else if (!checkPattern(manifest.name, '^[a-z0-9][a-z0-9-_]{0,63}$')) {
    fail(
      `name "${manifest.name}" must match ^[a-z0-9][a-z0-9-_]{0,63}$ (lowercase, digits, '-', '_')`,
      'name',
    );
  }
  if (typeof manifest.name === 'string' && (manifest.name.includes('/') || manifest.name.includes('..'))) {
    fail(`name "${manifest.name}" contains forbidden characters ('/' or '..')`, 'name');
  }
}

if ('version' in manifest) {
  if (!checkType(manifest.version, 'string')) {
    fail('version must be a string', 'version');
  } else if (!checkPattern(manifest.version, '^[0-9]+\\.[0-9]+\\.[0-9]+([-.+][0-9A-Za-z.-]+)?$')) {
    fail(`version "${manifest.version}" is not semver-compatible`, 'version');
  }
}

const RUNTIMES = ['bun', 'node', 'remote'];
if ('runtime' in manifest && !RUNTIMES.includes(manifest.runtime)) {
  fail(`runtime must be one of ${RUNTIMES.join(', ')}, got ${JSON.stringify(manifest.runtime)}`, 'runtime');
}

if ('entry' in manifest && manifest.entry !== null && !checkType(manifest.entry, 'string')) {
  fail('entry must be a string or null', 'entry');
}

// conditional requirements
if (manifest.runtime === 'remote') {
  if (!('proxyBaseUrl' in manifest)) {
    fail('runtime=remote requires proxyBaseUrl', 'proxyBaseUrl');
  } else if (!checkType(manifest.proxyBaseUrl, 'string')) {
    fail('proxyBaseUrl must be a string', 'proxyBaseUrl');
  } else {
    try {
      new URL(manifest.proxyBaseUrl);
    } catch {
      fail(`proxyBaseUrl "${manifest.proxyBaseUrl}" is not a valid URL`, 'proxyBaseUrl');
    }
  }
}
if (manifest.runtime === 'bun' || manifest.runtime === 'node') {
  if (!('entry' in manifest) || manifest.entry === null) {
    fail(`runtime=${manifest.runtime} requires entry`, 'entry');
  }
}

// ── optional blocks ─────────────────────────────────────────────────

if ('description' in manifest && !checkType(manifest.description, 'string')) {
  fail('description must be a string', 'description');
}

if ('env' in manifest) {
  if (!isObject(manifest.env)) {
    fail('env must be an object', 'env');
  } else {
    for (const [k, v] of Object.entries(manifest.env)) {
      if (typeof v !== 'string') {
        fail(`env.${k} must be a string`, `env.${k}`);
      }
    }
  }
}

if ('healthcheck' in manifest) {
  if (!isObject(manifest.healthcheck)) {
    fail('healthcheck must be an object', 'healthcheck');
  } else {
    if (!('path' in manifest.healthcheck)) {
      fail('healthcheck.path is required', 'healthcheck.path');
    } else if (typeof manifest.healthcheck.path !== 'string') {
      fail('healthcheck.path must be a string', 'healthcheck.path');
    }
    if ('timeoutMs' in manifest.healthcheck && !checkType(manifest.healthcheck.timeoutMs, 'integer')) {
      fail('healthcheck.timeoutMs must be an integer', 'healthcheck.timeoutMs');
    }
  }
}

if ('vendors' in manifest) {
  if (!Array.isArray(manifest.vendors)) {
    fail('vendors must be an array', 'vendors');
  } else {
    manifest.vendors.forEach((v, i) => {
      if (typeof v !== 'string') {
        fail(`vendors[${i}] must be a string`, `vendors[${i}]`);
      }
    });
  }
}

if ('ports' in manifest) {
  if (!isObject(manifest.ports)) {
    fail('ports must be an object', 'ports');
  } else {
    if ('default' in manifest.ports && !checkType(manifest.ports.default, 'integer')) {
      fail('ports.default must be an integer', 'ports.default');
    }
    if ('env' in manifest.ports && typeof manifest.ports.env !== 'string') {
      fail('ports.env must be a string', 'ports.env');
    }
  }
}

if ('lifecycle' in manifest) {
  if (!isObject(manifest.lifecycle)) {
    fail('lifecycle must be an object', 'lifecycle');
  } else {
    for (const k of ['autoStart', 'restartOnCrash']) {
      if (k in manifest.lifecycle && typeof manifest.lifecycle[k] !== 'boolean') {
        fail(`lifecycle.${k} must be boolean`, `lifecycle.${k}`);
      }
    }
    if ('gracefulShutdownMs' in manifest.lifecycle && !checkType(manifest.lifecycle.gracefulShutdownMs, 'integer')) {
      fail('lifecycle.gracefulShutdownMs must be an integer', 'lifecycle.gracefulShutdownMs');
    }
  }
}

if ('platforms' in manifest) {
  if (!isObject(manifest.platforms)) {
    fail('platforms must be an object', 'platforms');
  } else {
    for (const [osKey, osEntry] of Object.entries(manifest.platforms)) {
      if (!isObject(osEntry)) {
        fail(`platforms.${osKey} must be an object`, `platforms.${osKey}`);
        continue;
      }
      if (!('bin' in osEntry)) {
        fail(`platforms.${osKey}.bin is required`, `platforms.${osKey}.bin`);
      } else if (typeof osEntry.bin !== 'string') {
        fail(`platforms.${osKey}.bin must be a string`, `platforms.${osKey}.bin`);
      }
      if ('arch' in osEntry) {
        if (!isObject(osEntry.arch)) {
          fail(`platforms.${osKey}.arch must be an object`, `platforms.${osKey}.arch`);
        } else {
          for (const [arch, p] of Object.entries(osEntry.arch)) {
            if (typeof p !== 'string') {
              fail(`platforms.${osKey}.arch.${arch} must be a string`, `platforms.${osKey}.arch.${arch}`);
            }
          }
        }
      }
    }
  }
}

if ('permissions' in manifest) {
  if (!Array.isArray(manifest.permissions)) {
    fail('permissions must be an array', 'permissions');
  } else {
    const ALLOWED = new Set(['chat', 'agent', 'mcp', 'memory', 'skills']);
    manifest.permissions.forEach((p, i) => {
      if (!ALLOWED.has(p)) {
        fail(`permissions[${i}] "${p}" not in allowlist (${[...ALLOWED].join(', ')})`, `permissions[${i}]`);
      }
    });
  }
}

// ── report ──────────────────────────────────────────────────────────

if (errors.length > 0) {
  console.error(`${manifestPath}: ${errors.length} validation error(s):`);
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  exit(1);
} else {
  const summary = `${manifestPath}: ok (name=${manifest.name}, version=${manifest.version}, runtime=${manifest.runtime})`;
  console.log(summary);
  exit(0);
}
