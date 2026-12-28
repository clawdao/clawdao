#!/usr/bin/env node
/**
 * Shared Tauri bundle path resolver.
 *
 * After the .cargo/config.toml redirect (apps/desktop/src-tauri/.cargo/config.toml),
 * Cargo puts the build target at the monorepo root:
 *
 *   <repo>/target/release/bundle/                    # default-arch build
 *   <repo>/target/<triple>/release/bundle/            # explicit --target <triple>
 *
 * This helper centralizes that mapping so every script that touches a
 * bundle path agrees on the same convention. All paths are absolute.
 *
 * Usage:
 *   import { TAURI_BUNDLE_DIR, TAURI_BUNDLE_DIR_TRIPLE, REPO_ROOT } from "./lib/tauri-paths.mjs";
 *
 *   const dir = TAURI_BUNDLE_DIR;                         // → /abs/path/to/clawdao/target/release/bundle
 *   const dir2 = TAURI_BUNDLE_DIR_TRIPLE("aarch64-apple-darwin");
 *                                                       // → /abs/path/to/clawdao/target/aarch64-apple-darwin/release/bundle
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/lib
//   ↑ 1: apps/desktop/scripts
//   ↑ 2: apps/desktop
//   ↑ 3: apps
//   ↑ 4: <repo root>
const REPO_ROOT_ = path.resolve(__dirname, "..", "..", "..", "..");

export const REPO_ROOT = REPO_ROOT_;
export const TAURI_TARGET_DIR = path.join(REPO_ROOT_, "target");

/** Default-arch bundle directory (no explicit --target). */
export const TAURI_BUNDLE_DIR = path.join(REPO_ROOT_, "target", "release", "bundle");

/** Bundle directory for an explicit `--target <triple>` build. */
export function TAURI_BUNDLE_DIR_TRIPLE(triple) {
  return path.join(REPO_ROOT_, "target", triple, "release", "bundle");
}
