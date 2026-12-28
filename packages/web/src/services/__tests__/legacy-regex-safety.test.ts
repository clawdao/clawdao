/**
 * Guard against regex literals that older WebKit engines cannot parse.
 *
 * Safari < 16.4 (macOS < 13.3, including most Intel Macs stuck on
 * Monterey/Ventura) rejects lookbehind and named capture groups at
 * parse time. A literal such as `/(?<!x)/` therefore throws
 * `SyntaxError: Invalid regular expression: invalid group specifier name`
 * while the containing module is being evaluated, before any try/catch can
 * run. Runtime construction (`new RegExp('(?<=a)b')` inside try/catch) is safe.
 *
 * Two sources have already crashed the desktop app this way:
 *  - our own `artifactDerivation.ts` (lookbehind)
 *  - the bundled `marked` ESM build (named capture groups + `\k<name>`)
 *
 * This test uses the TypeScript AST so it only reports real regex literals,
 * not strings, templates, comments, or `new RegExp(...)` probes.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

interface RegexLiteralOffender {
  file: string;
  line: number;
  pattern: string;
}

function hasUnsupportedSyntax(pattern: string): boolean {
  for (const needle of ['(?<', '\\k<']) {
    let at = pattern.indexOf(needle);
    while (at !== -1) {
      // `\(?<` is a literal, not a group; count the escape slashes.
      let backslashes = 0;
      for (let i = at - 1; i >= 0 && pattern[i] === '\\'; i -= 1) backslashes += 1;
      if (backslashes % 2 === 0) return true;
      at = pattern.indexOf(needle, at + 1);
    }
  }
  return false;
}

function findOffenders(file: string, sourceText: string): RegexLiteralOffender[] {
  const scriptKind = file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.js')
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const offenders: RegexLiteralOffender[] = [];

  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const pattern = node.getText(sourceFile);
      if (hasUnsupportedSyntax(pattern)) {
        const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        offenders.push({ file, line: position.line + 1, pattern });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return offenders;
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      listSourceFiles(fullPath, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(fullPath);
    }
  }
  return out;
}

describe('legacy WebKit regex safety', () => {
  it('keeps lookbehind and named capture groups out of src regex literals', () => {
    const offenders = listSourceFiles(SRC_DIR).flatMap((file) =>
      findOffenders(file, readFileSync(file, 'utf8')),
    );

    expect(offenders).toEqual([]);
  });

  it('keeps the patched marked ESM bundle free of legacy-incompatible literals', () => {
    const markedEntry = require.resolve('marked');
    const markedEsm = join(dirname(markedEntry), 'marked.esm.js');

    expect(existsSync(markedEsm)).toBe(true);
    expect(findOffenders(markedEsm, readFileSync(markedEsm, 'utf8'))).toEqual([]);
  });
});
