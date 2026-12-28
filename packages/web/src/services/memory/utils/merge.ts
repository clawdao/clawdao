/**
 * services/memory/utils/merge.ts — small set-merge helpers.
 *
 * Used by manager.add's dedup path and elsewhere to combine tag / id arrays
 * from old + new memories without introducing duplicates. Set semantics are
 * unsurprising; the helpers exist so callers don't repeat the `new Set` dance
 * three or four times per file.
 */

export function mergeTags(a: string[] | undefined, b: string[] | undefined): string[] {
  return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}

export function mergeUnique<T>(a: T[] | undefined, b: T[] | undefined): T[] {
  return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}
