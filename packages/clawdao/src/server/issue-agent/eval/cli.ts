/**
 * 评测 CLI：bun run src/server/issue-agent/eval/cli.ts outputs.json
 * outputs.json 形如 `{ "crash-windows-startup": { "type":"crash", ... } }`
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { evaluate, type EvalCase, type TriageOutput } from './index';

const outputsPath = process.argv[2];
if (!outputsPath) {
  console.error('usage: bun run src/server/issue-agent/eval/cli.ts <outputs.json>');
  process.exit(2);
}
const cases = JSON.parse(readFileSync(join(__dirname, 'cases.json'), 'utf-8')) as EvalCase[];
const outputs = JSON.parse(readFileSync(outputsPath, 'utf-8')) as Record<string, TriageOutput>;
const report = evaluate(cases, outputs);
console.log(JSON.stringify(report, null, 2));
process.exit(report.passed === report.total ? 0 : 1);
