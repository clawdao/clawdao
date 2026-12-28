/**
 * pathBasename — cross-platform file path basename helper.
 *
 * Windows paths use `\` as the segment separator (e.g.
 * `C:\Users\devuser\projects\Agents\MyApp`). The pre-existing
 * `path.split('/').filter(Boolean).pop()` pattern that lived in
 * half a dozen places (useProjectSync / CreateProjectMenu /
 * NewProjectMenu / CurrentAppHeader / SessionSidebar / AppRunnerModal)
 * silently returned the WHOLE path on Windows because a backslash
 * path has exactly one `'/'`-split element, so `.pop()` returns it
 * as-is. The downstream effect was that `project.name` got persisted
 * as the full absolute path, and the 3 UI places that show the
 * project name (top-right 当前应用 header, the create-project popover
 * list, the chat-input chip) all rendered paths instead of names.
 *
 * This helper is the single canonical implementation. All call
 * sites should use it instead of inline `split('/').pop()`.
 *
 * Edge cases:
 *   pathBasename('C:\\a\\b\\c')                       → 'c'
 *   pathBasename('/usr/local/bin/node')              → 'node'
 *   pathBasename('foo/bar/')                         → 'bar'   (trailing slash)
 *   pathBasename('mixed/separators\\here')            → 'here'  (mixed)
 *   pathBasename('C:\\')                             → ''      (root drive)
 *   pathBasename('')                                 → ''
 *   pathBasename(undefined | null)                   → ''
 *
 * The implementation normalizes both separators to `/`, then drops
 * empty segments, then takes the last one. Empty / falsy input
 * returns `''` so callers can do `pathBasename(p) || p` if they
 * want a final fallback.
 */
export function pathBasename(p: string | undefined | null): string {
  if (!p) return '';
  // Normalize Windows backslashes to forward slashes so we have
  // one separator to split on. Don't touch the original input.
  const normalized = p.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

/**
 * displayProjectName — return a user-friendly project name even when
 * the persisted `project.name` is missing, empty, or accidentally
 * equal to the full path (a Windows-side artifact of the old
 * `split('/').pop()` pattern: on a `C:\a\b\c` path, the legacy
 * code stored the entire string as the name, and now the user's UI
 * shows the path).
 *
 * Rules (in order):
 *   1. If `name` is a non-empty string AND it's NOT the same as
 *      `path` AND it doesn't look like an absolute path, return it.
 *   2. Otherwise, fall back to `pathBasename(path)`.
 *   3. If both are unusable, return the empty string so the caller
 *      can show its own placeholder.
 *
 * "Looks like an absolute path" covers Windows drive paths
 * (`C:\...`, `D:/...`), UNC paths (`\\server\share`), and POSIX
 * roots (`/foo`). Pure folder names like `MyProject` are left alone.
 *
 * Use this everywhere a `Project.name` is shown to the user —
 * `CurrentAppHeader`, `ProjectDirSelector`, `ProjectChip`,
 * `CreateProjectMenu` list rows. Keeping the rule in one place
 * means future path-basename regressions are caught at the
 * display boundary instead of leaking into 5+ components.
 */
export function displayProjectName(project: { name?: string; path?: string } | null | undefined): string {
  if (!project) return '';
  const name = (project.name ?? '').trim();
  const path = (project.path ?? '').trim();
  if (name && name !== path && !looksLikeAbsolutePath(name)) {
    return name;
  }
  return pathBasename(path);
}

/**
 * True iff `s` looks like an absolute filesystem path on any of
 * the platforms we support. Used to detect names that were
 * accidentally persisted as paths (Windows-side bug from the
 * `split('/').pop()` pattern) and bail out to a basename fallback.
 */
export function looksLikeAbsolutePath(s: string): boolean {
  if (!s) return false;
  // POSIX absolute: starts with `/`
  if (s.startsWith('/')) return true;
  // Windows drive letter: `C:\`, `C:/`, `D:\foo`...
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  // UNC path: `\\server\share`
  if (s.startsWith('\\\\')) return true;
  return false;
}
