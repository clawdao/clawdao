/**
 * src/scripts.d.ts — Ambient declarations for the script registry's
 * dynamic `.mjs` imports. The actual `main(input)` shape is duplicated
 * in `script-runner.ts`'s `ScriptModule` type; keep both in sync if
 * the contract changes. .mjs files have no .d.ts by design (they're
 * run by Bun, not compiled by tsc), so this shim is the only way for
 * `import('./scripts/*.mjs') as Promise<ScriptModule>` to typecheck
 * without `// @ts-ignore`.
 *
 * Dynamic `import()` returns a module *namespace* object, so the
 * declaration needs to expose `main` as a named export rather than as
 * `default`.
 */

declare module '*.mjs' {
  export function main(input: Record<string, unknown>): Promise<unknown> | unknown;
}