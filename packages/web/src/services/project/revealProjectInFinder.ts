/**
 * services/project/revealProjectInFinder.ts — v1.0.29-pi plan 23 stage 3
 *
 * Opens the given project directory in the OS file manager (Finder on
 * macOS, Explorer on Windows) with the directory itself selected/highlighted.
 * Used by the ProjectActionsMenu's `⋯` → "在 Finder 中显示" action.
 *
 * ponytail: reuses `openInFolder` from `services/openFile.ts` — that
 * helper already wraps `revealItemInDir` from `@tauri-apps/plugin-opener`,
 * which is the correct API for "show in Finder" semantics. The earlier
 * `openPath` implementation opened the directory contents (new Finder
 * window) instead of highlighting the directory — easy to confuse, and
 * `revealItemInDir` is the only JS API that does what the menu label
 * promises. Errors are propagated so the caller can surface them.
 */

export { openInFolder as revealProjectInFinder } from '../openFile';