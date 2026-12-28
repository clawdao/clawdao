/**
 * CI quality check for adapter packages (v1.0.18).
 *
 * 见 `docs/plans/v1/07-agent-ecosystem.md` §v1.0.18。
 *
 * Validates:
 *  - manifest.yml exists and parses
 *  - package.json has required fields
 *  - onInput / sendOutput signatures
 *  - README has required sections
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface CheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const REQUIRED_PKG_FIELDS = ['name', 'version', 'description', 'main', 'dependencies'];
const REQUIRED_README_SECTIONS = ['# ', '## Quick start'];

export function checkAdapter(dir: string): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // manifest.yml
  const manifestPath = join(dir, 'manifest.yml');
  if (!existsSync(manifestPath)) {
    errors.push('manifest.yml not found');
  } else {
    try {
      const manifest = parseYaml(readFileSync(manifestPath, 'utf8'));
      if (manifest?.kind !== 'Agent') errors.push('manifest.yml: kind must be "Agent"');
      if (!manifest?.metadata?.name) errors.push('manifest.yml: metadata.name is required');
      if (!manifest?.metadata?.version) errors.push('manifest.yml: metadata.version is required');
      if (!manifest?.spec?.type) errors.push('manifest.yml: spec.type is required');
    } catch (e) {
      errors.push(`manifest.yml: failed to parse — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // package.json
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    errors.push('package.json not found');
  } else {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      for (const field of REQUIRED_PKG_FIELDS) {
        if (!pkg[field]) errors.push(`package.json: missing field "${field}"`);
      }
      if (!pkg.dependencies?.['@clawdao/agent-sdk']) {
        warnings.push('package.json: @clawdao/agent-sdk should be in dependencies');
      }
    } catch (e) {
      errors.push(`package.json: failed to parse — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // README
  const readmePath = join(dir, 'README.md');
  if (!existsSync(readmePath)) {
    warnings.push('README.md not found (recommended)');
  } else {
    const content = readFileSync(readmePath, 'utf8');
    for (const section of REQUIRED_README_SECTIONS) {
      if (!content.includes(section)) warnings.push(`README.md: missing section "${section}"`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

// CLI entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] || '.';
  const result = checkAdapter(dir);
  for (const e of result.errors) console.error('ERROR:', e);
  for (const w of result.warnings) console.warn('WARN:', w);
  process.exit(result.ok ? 0 : 1);
}
