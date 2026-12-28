#!/usr/bin/env bash
# Locate a Bun binary from the local cache, optionally validating its version.
#
# Used by CI to skip re-downloading Bun when a previous job already cached it
# (e.g. via GitLab's `cache:` keyword or a shared workspace path). The matching
# setup-embedded-services.cjs can still download on cache miss; this script is
# purely a "find it first, otherwise signal failure so the caller downloads".
#
# Usage:
#   bash setup-bun-from-cache.sh                       # auto-discover, print path
#   bash setup-bun-from-cache.sh --path /opt/bun/bun   # use exact path, no search
#   bash setup-bun-from-cache.sh --required-version 1.2.18
#   bash setup-bun-from-cache.sh --export              # print `export BUN=...`
#   bash setup-bun-from-cache.sh --write ./env.sh      # write sourceable env file
#
# Environment variables (all optional):
#   BUN_PATH             Exact override — checked before any auto-discovery.
#   BUN_CACHE_DIR        Directory containing a `bun` binary (default: $HOME/.bun).
#   BUN_VERSION          Default version to require when --required-version is omitted.
#   CLAWDAO_REPO_ROOT    Repo root used to locate the bundled agent-server bun.
#                        Auto-detected from this script's location if unset.
#
# Exit codes:
#   0  — found a usable bun (version matches if --required-version was given)
#   1  — bad CLI usage
#   10 — no bun binary found in any search location
#   11 — found a bun but its version does not match --required-version
#   12 — --path was given but the file does not exist or is not executable
#
# Notes for CI integration:
#   - GitLab's `cache:` is per-key + per-branch. This script does NOT implement
#     the cache key/policy itself — that's the caller's job (see .gitlab-ci.yml's
#     `&cache_push` anchor). This script only knows how to FIND a bun binary once
#     the cache has been restored.
#   - To reuse the bundled agent-server bun without re-downloading, the build
#     job's `cache:` should include `apps/desktop/src-tauri/resources/embedded/`
#     so the binary that setup-embedded-services.cjs wrote on a previous run is
#     available to the next.

set -euo pipefail

# ── Configuration ────────────────────────────────────────────────

# Script lives at apps/desktop/scripts/ci/setup-bun-from-cache.sh → up 4 → repo root.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO_ROOT="$(cd "${SCRIPT_DIR}/../../../.." && pwd)"

# Required Bun version. Defaults to $BUN_VERSION; can be overridden by --required-version.
WANTED_VERSION="${BUN_VERSION:-}"

# Where to find a cached bun when auto-discovering. Most installs drop a `bun`
# symlink in ~/.bun/bin, but some package managers (Homebrew, scoop) install
# the binary directly without the wrapper dir. We probe both layouts.
CACHE_DIR="${BUN_CACHE_DIR:-${HOME:-}/.bun}"

REPO_ROOT="${CLAWDAO_REPO_ROOT:-${DEFAULT_REPO_ROOT}}"
BUNDLED_BUN="${REPO_ROOT}/packages/clawdao/bin/bun"

# ── CLI parsing ──────────────────────────────────────────────────

EXACT_PATH=""
MODE_PRINT=1
EXPORT_LINE=0
WRITE_FILE=""
REQUIRED_VERSION_OVERRIDE=""

usage() {
  sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --path)
      [[ $# -ge 2 ]] || { echo "--path requires an argument" >&2; exit 1; }
      EXACT_PATH="$2"; shift 2 ;;
    --required-version)
      [[ $# -ge 2 ]] || { echo "--required-version requires an argument" >&2; exit 1; }
      REQUIRED_VERSION_OVERRIDE="$2"; shift 2 ;;
    --export) EXPORT_LINE=1; shift ;;
    --write)
      [[ $# -ge 2 ]] || { echo "--write requires a file path" >&2; exit 1; }
      WRITE_FILE="$2"; shift 2 ;;
    --quiet) shift ;; # accepted for symmetry; this script only logs on miss
    -h|--help) usage 0 ;;
    --) shift; break ;;
    -*)
      echo "Unknown flag: $1" >&2
      usage 1 ;;
    *)
      echo "Unexpected positional argument: $1" >&2
      exit 1 ;;
  esac
done

if [[ -n "${REQUIRED_VERSION_OVERRIDE}" ]]; then
  WANTED_VERSION="${REQUIRED_VERSION_OVERRIDE}"
fi

# ── Logging ──────────────────────────────────────────────────────

log()  { echo "[setup-bun-from-cache] $*" >&2; }
fail() { echo "[setup-bun-from-cache] ERROR: $*" >&2; exit "${2:-10}"; }

# ── Helpers ──────────────────────────────────────────────────────

# is_executable_bun <path> — returns 0 iff path exists, is a regular file,
# and has at least one executable bit set. Rejects directories and broken
# symlinks (a partial-download artifact — see the "stale Tauri binary gotcha"
# memory for why this matters).
is_executable_bun() {
  local p="$1"
  [[ -f "${p}" && -x "${p}" ]]
}

# bun_version <path> — prints "<version>" (e.g. "1.2.18") or returns non-zero
# if the binary won't run. We deliberately tolerate a missing runtime error
# (e.g. wrong arch on Linux runners) by returning non-zero so the caller can
# move on to the next candidate instead of failing the whole script.
bun_version() {
  local p="$1"
  "${p}" --version 2>/dev/null | tr -d '[:space:]'
}

# version_matches <have> <want> — true if `have` equals `want` OR `want` is empty.
# Loose: we don't compare build suffixes (e.g. "1.2.18+abc123" == "1.2.18").
version_matches() {
  local have="$1" want="$2"
  [[ -z "${want}" ]] && return 0
  local have_short="${have%%+*}"
  local want_short="${want%%+*}"
  [[ "${have_short}" == "${want_short}" ]]
}

# ── Search locations, in priority order ──────────────────────────

# Each entry is either a literal path or one of the special tokens
# `PATH` (search $PATH for any executable named `bun`) or `WALKUP`
# (walk up from CWD looking for bundled agent-server bun, then for
# any node_modules/.bin/bun). The first hit wins.
search_locations() {
  local locs=()

  # 1. Explicit env override — always wins, even with --path we honor it
  #    so a CI job can force a specific binary.
  if [[ -n "${BUN_PATH:-}" ]]; then
    locs+=("${BUN_PATH}")
  fi

  # 2. BUN_CACHE_DIR/bin/bun and BUN_CACHE_DIR/bun (two common layouts).
  if [[ -n "${CACHE_DIR}" ]]; then
    locs+=("${CACHE_DIR}/bin/bun")
    locs+=("${CACHE_DIR}/bun")
  fi

  # 3. Bundled agent-server binary from the repo. Restored by GitLab's
  #    `cache:` if the cache key covers `apps/desktop/src-tauri/resources/embedded/`.
  locs+=("${BUNDLED_BUN}")

  # 4. System install locations.
  locs+=("/opt/homebrew/bin/bun")      # Homebrew on Apple Silicon
  locs+=("/usr/local/bin/bun")         # Homebrew Intel, manual install
  locs+=("/usr/bin/bun")               # apt / dnf packaged bun (rare)
  locs+=("/snap/bin/bun")              # unlikely but cheap to check
  locs+=("C:\\\\Program Files\\\\bun\\\\bin\\\\bun.exe") # Windows native (skipped on POSIX)

  # 5. Walk-up from CWD. Useful when the script is invoked from a subdir
  #    of the repo (e.g. `apps/desktop/`) and a sibling job unpacked
  #    the cache under a known relative path.
  if [[ -n "${PWD:-}" ]]; then
    local dir="${PWD}"
    while [[ "${dir}" != "/" ]]; do
      locs+=("${dir}/packages/clawdao/bin/bun")
      locs+=("${dir}/.cache/bun/bin/bun")
      [[ "${dir}" == "${dir%/*}" ]] && break
      dir="${dir%/*}"
    done
  fi

  # 6. Finally, anything named `bun` already on PATH.
  locs+=("PATH")

  printf '%s\n' "${locs[@]}"
}

# probe_path <path> — if path is a usable bun whose version matches, prints
# the path to stdout and returns 0. Otherwise returns non-zero and emits a
# one-line reason on stderr so the user can see why each candidate was rejected.
probe_path() {
  local p="$1"
  if [[ "${p}" == "PATH" ]]; then
    local found
    if ! found="$(command -v bun 2>/dev/null)" || [[ -z "${found}" ]]; then
      return 1
    fi
    p="${found}"
  fi

  # The Windows-style path on POSIX systems always fails the file check; skip
  # the log line to keep --quiet callers quiet.
  if [[ ! -f "${p}" ]]; then
    return 1
  fi

  if ! is_executable_bun "${p}"; then
    log "skip ${p}: not executable"
    return 1
  fi

  local ver
  if ! ver="$(bun_version "${p}")" || [[ -z "${ver}" ]]; then
    log "skip ${p}: --version failed (wrong arch or corrupted binary?)"
    return 1
  fi

  if ! version_matches "${ver}" "${WANTED_VERSION}"; then
    log "skip ${p}: version ${ver} != required ${WANTED_VERSION}"
    return 11
  fi

  echo "${p}"
  return 0
}

# ── Main ─────────────────────────────────────────────────────────

resolve_from_cache() {
  local candidate rc=0
  while IFS= read -r candidate; do
    [[ -z "${candidate}" ]] && continue
    if resolved="$(probe_path "${candidate}")"; then
      printf '%s\n' "${resolved}"
      return 0
    fi
    # 11 = version mismatch — bail out entirely so the caller knows the cache
    # is poisoned (not just empty) and should re-download. 1 = ordinary skip,
    # try the next candidate.
    rc=$?
    if [[ ${rc} -eq 11 ]]; then
      return 11
    fi
  done < <(search_locations)
  return 10
}

RESOLVED=""
EXIT_CODE=0

if [[ -n "${EXACT_PATH}" ]]; then
  # --path skips discovery entirely. Validate strictly so a typo doesn't
  # silently fall back to system PATH.
  if [[ ! -f "${EXACT_PATH}" ]]; then
    fail "--path ${EXACT_PATH} does not exist" 12
  fi
  if [[ ! -x "${EXACT_PATH}" ]]; then
    fail "--path ${EXACT_PATH} is not executable (try: chmod +x ${EXACT_PATH})" 12
  fi
  ver="$(bun_version "${EXACT_PATH}" || true)"
  if [[ -z "${ver}" ]]; then
    fail "--path ${EXACT_PATH} did not respond to --version" 12
  fi
  if ! version_matches "${ver}" "${WANTED_VERSION}"; then
    fail "--path ${EXACT_PATH} is Bun ${ver}, required ${WANTED_VERSION}" 11
  fi
  RESOLVED="${EXACT_PATH}"
  log "using --path ${RESOLVED} (version ${ver})"
else
  if RESOLVED="$(resolve_from_cache)"; then
    log "found cached bun: ${RESOLVED}"
  else
    EXIT_CODE=$?
    if [[ ${EXIT_CODE} -eq 11 ]]; then
      fail "cached bun found but version did not match required ${WANTED_VERSION:-<any>}" 11
    else
      fail "no cached bun found (searched: BUN_PATH, ${CACHE_DIR}/bin/bun, ${CACHE_DIR}/bun, ${BUNDLED_BUN}, common system paths, PATH). Set BUN_PATH or re-run setup-embedded-services.cjs to populate one." 10
    fi
  fi
fi

# ── Output ───────────────────────────────────────────────────────

if [[ -n "${WRITE_FILE}" ]]; then
  mkdir -p "$(dirname "${WRITE_FILE}")"
  {
    echo "# Generated by setup-bun-from-cache.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "export BUN=\"${RESOLVED}\""
    echo "export BUN_PATH=\"${RESOLVED}\""
  } > "${WRITE_FILE}"
  log "wrote ${WRITE_FILE}"
fi

if [[ ${EXPORT_LINE} -eq 1 ]]; then
  # Same shape as --write, so `eval "$(... --export)"` and `source <(...)`
  # both yield an equivalent environment.
  echo "export BUN=\"${RESOLVED}\""
  echo "export BUN_PATH=\"${RESOLVED}\""
elif [[ -z "${WRITE_FILE}" ]]; then
  # Default mode: print just the path so callers can do
  #   BUN="$(bash setup-bun-from-cache.sh)"
  echo "${RESOLVED}"
fi

exit 0