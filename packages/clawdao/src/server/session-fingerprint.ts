/**
 * session-fingerprint.ts — v1.0.27-pi follow-up
 *
 * Stable per-session fingerprint used by `getOrCreateEmployeeSession`
 * to detect when a cached Pi session must be disposed and rebuilt. The
 * fingerprint is a `|`-delimited string with four segments:
 *
 *   - `cwd=<effective cwd>`   — Stage 1.3 (v1.0.25-pi) added this so
 *                               switching project roots re-binds
 *                               Pi's read/write/edit/bash cwd.
 *   - `tools=<sorted names>`   — covers the case where the caller
 *                               passes a different `customTools` list.
 *   - `mcp=<sorted ids>`       — v1.0.27-pi follow-up. Sourced from
 *                               `process.env.CLAWDAO_MCP_ENABLED_*`
 *                               which the renderer mirrors via
 *                               `POST /api/mcp/env`. The
 *                               `clawdao-mcp-bridge` `loadAll()` reads
 *                               the same env vars to decide which
 *                               stdio servers to spawn, so this
 *                               segment is the renderer-side truth
 *                               about "which MCP tools should exist".
 *                               Without it, pinning a `browser-*`
 *                               skill in the chat input would flip
 *                               `CLAWDAO_MCP_ENABLED_PLAYWRIGHT=1` but
 *                               the cached session would still see
 *                               zero `mcp__playwright__*` tools,
 *                               because `setActiveToolsByName` can
 *                               only narrow, not add.
 *   - `bundle=<mtimeMs>`       — v1.0.29.2 hotfix. The agent-server
 *                               bundle (`bin/launcher.js`)
 *                               is rebuilt from `src/` whenever
 *                               `setup-embedded-services.cjs` detects a stale
 *                               mtime. But the **running** sidecar process
 *                               caches `_employeeEntries` keyed by
 *                               employeeId, so a bundle rebuild silently
 *                               has no effect on already-created sessions
 *                               (LLM keeps seeing the old extension set
 *                               even though plan 044 / 045 / 046 fixes
 *                               are now in the bundle). Embedding the bundle
 *                               file's mtime in the fingerprint forces
 *                               `getOrCreateEmployeeSession` to recreate on
 *                               any bundle change, with no restart of
 *                               the sidecar process. Read lazily (one
 *                               statSync per call) because the bundle
 *                               file path is only known after ESBuild
 *                               setup runs — see bundleFingerprint().
 *
 *   - `shell=<bash|powershell>` — v1.0.33 / fix-09. 会话装配用哪个 shell
 *                               取决于本机有没有 Git（Windows 上 Pi 的 bash
 *                               依赖 Git for Windows）。装配结果变了要重建会话。
 *
 * The fingerprint is intentionally cheap (string concat) so the
 * `getOrCreateEmployeeSession` hot path is a single Map lookup +
 * equality check. The bundle stat is O(1) and amortised across the
 * 60s LRU session idle eviction; ignore failures and return "" so a
 * transient FS hiccup doesn't evict every session.
 */

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";

/** v1.0.27-pi follow-up — list the MCP servers the renderer has enabled. */
export function enabledMcpServerFingerprint(): string {
  const prefix = "CLAWDAO_MCP_ENABLED_";
  const enabled: string[] = [];
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith(prefix) && v === "1") {
      enabled.push(k.slice(prefix.length).toLowerCase());
    }
  }
  return enabled.sort().join(",");
}

/**
 * v1.0.29.2 hotfix — return the mtime of the sidecar bundle artifact
 * the running process is currently executing. The sidecar runtime uses
 * `bin/launcher.js`（`bun build --target bun` 的自包含 bundle）。
 * `import.meta.url` gives us the entry path regardless of which
 * bundler produced it.
 *
 * If the stat fails (process restarted before bundle was written, or
 * running from a non-standard layout), return "" so we don't evict
 * sessions unnecessarily. Better a stale-but-working session than a
 * rebuild loop on transient I/O errors.
 */
export function bundleFingerprint(): string {
  try {
    // ponytail: import.meta.url is the absolute file:// URL of this
    // module, which the bundler transpiled INTO the bundle. Use it
    // to find the sibling `launcher.js`.
    const url = new URL(import.meta.url);
    const src = url.protocol === "file:" ? url.pathname : url.toString();
    // Walk up from this compiled file to find the bundle entry.
    // session-fingerprint.ts lives at <sidecar>/src/; the bundle is
    // at <sidecar>/bin/launcher.js.
    //
    // ⭐ plan 076：dev 与 release 已统一为 bun + 同一个 bundle ⇒
    //   不再需要找第二个候选（曾经的 `launcher.node.js`）。
    const { statSync, existsSync } = require("node:fs") as typeof import("node:fs");
    const { dirname, resolve } = require("node:path") as typeof import("node:path");
    const candidates = [
      resolve(dirname(src), "..", "bin", "launcher.js"),
    ];
    let newest = 0;
    for (const p of candidates) {
      if (!existsSync(p)) continue;
      try {
        const m = statSync(p).mtimeMs;
        if (m > newest) newest = m;
      } catch { /* ignore */ }
    }
    return newest > 0 ? String(newest) : "";
  } catch {
    return "";
  }
}

/**
 * v1.0.30 follow-up — stable hash of the system prompt content, so a
 * code change to `buildCeoSystemPrompt` / `buildEmployeeSystemPrompt`
 * (in the FE) automatically invalidates the cached Pi session.
 *
 * Without this segment, the fingerprint only catches tool/cwd/MCP/
 * bundle changes — the SDK pins `session.systemPrompt` at session
 * creation and there's no setter, so a stale cached session silently
 * keeps the old prompt. Observed 2026-09-07: the CEO chat kept
 * answering "我的工具集（5 个）" after `buildCeoSystemPrompt` added
 * an extension-tool section, because the in-memory `_employeeEntries`
 * map wasn't evicted.
 *
 * SHA-256 first 8 chars is enough for collision avoidance at the
 * per-employee scale (one fingerprint per employeeId).
 */
export function promptFingerprint(systemPrompt: string | undefined): string {
  if (!systemPrompt) return "";
  return createHash("sha256").update(systemPrompt).digest("hex").slice(0, 8);
}

/** Compute the full session fingerprint. */
export function sessionFingerprint(
  tools: ToolDefinition[] | undefined,
  cwd: string,
  systemPrompt?: string,
  /**
   * v1.0.33 / fix-09 —— 用了哪个 shell（`bash` / `powershell`）。
   * 进指纹的原因：会话创建时装配的工具集取决于它（Windows 无 Git ⇒ 换 powershell），
   * 指纹变了才会在「装配结果变化」时重建会话。
   */
  shell?: string,
): string {
  const toolNames = tools && tools.length > 0
    ? tools.map((t) => t.name).sort().join(",")
    : "";
  // ⚠️ 段序：`prompt=` 保持在**最后**（既有契约：指纹以 prompt 段收尾，
  //   session-fingerprint.test.ts 直接用 `$` 锚它）。
  //   `shell=` 插在它前面 —— 新增段不破坏既有断言。
  return `cwd=${cwd}|tools=${toolNames}|mcp=${enabledMcpServerFingerprint()}|bundle=${bundleFingerprint()}|shell=${shell ?? ""}|prompt=${promptFingerprint(systemPrompt)}`;
}

export const __test__ = { enabledMcpServerFingerprint, bundleFingerprint, promptFingerprint, sessionFingerprint };
