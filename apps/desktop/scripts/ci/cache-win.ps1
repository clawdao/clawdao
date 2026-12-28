# cache-win.ps1 — prewarm the Windows build cache.
#
# Idempotent: safe to run multiple times. Run this in the CI
# before_script (or locally on a Windows dev box) to:
#
#   1. Install the Rust MSVC targets (x86_64 + aarch64)
#   2. Pre-download the Tauri NSIS template by running a dry build
#      (this populates src-tauri/target/release/bundle/nsis/)
#   3. Check that WebView2 runtime is available (warn if missing)
#
# Usage (CI):
#   powershell -ExecutionPolicy Bypass -File apps\desktop\scripts\ci\cache-win.ps1
#
# Usage (local):
#   > cd apps\desktop
#   > powershell -ExecutionPolicy Bypass -File scripts\ci\cache-win.ps1
#
# Exit codes:
#   0 — success (warnings OK)
#   1 — rustup missing
#   2 — required target install failed

$ErrorActionPreference = "Stop"

Write-Host "[cache-win] Pre-warming Windows build cache..."

# 1. Ensure MSVC Rust targets
if (-not (Get-Command rustup -ErrorAction SilentlyContinue)) {
  Write-Error "[cache-win] rustup not found. Install via https://rustup.rs"
  exit 1
}

$targets = @("x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc")
$installed = rustup target list --installed
foreach ($t in $targets) {
  if ($installed -notcontains $t) {
    Write-Host "[cache-win] Adding rustup target $t"
    rustup target add $t
  } else {
    Write-Host "[cache-win] rustup target $t already installed"
  }
}

# 2. Pre-download the Tauri NSIS template by triggering a no-bundle
#    build. This populates:
#      - %CARGO_HOME%/registry/...
#      - src-tauri/target/release/bundle/nsis/...
# We guard it with a sentinel file so we only do this once per
# (Tauri version, target) pair.
$nsisSentinel = Join-Path $PSScriptRoot "..\..\src-tauri\target\.nsis-warmed"
if (-not (Test-Path $nsisSentinel)) {
  Write-Host "[cache-win] Triggering dry tauri build to warm NSIS template..."
  Push-Location (Join-Path $PSScriptRoot "..\..")
  try {
    yarn tauri build --no-bundle 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "[cache-win] tauri build --no-bundle exited $LASTEXITCODE; NSIS template may not be cached"
    } else {
      New-Item -ItemType File -Path $nsisSentinel -Force | Out-Null
      Write-Host "[cache-win] NSIS template warmed (sentinel created)"
    }
  } finally {
    Pop-Location
  }
} else {
  Write-Host "[cache-win] NSIS template already warmed (sentinel present)"
}

# 3. WebView2 runtime check
$wv2Paths = @(
  "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application",
  "${env:ProgramFiles}\Microsoft\EdgeWebView\Application",
  "${env:LocalAppData}\Microsoft\EdgeWebView\Application"
)
$wv2Found = $false
foreach ($p in $wv2Paths) {
  if (Test-Path $p) { $wv2Found = $true; break }
}
if (-not $wv2Found) {
  Write-Warning "[cache-win] Microsoft Edge WebView2 runtime not detected."
  Write-Warning "  Tauri-built apps require WebView2 to launch. Install via:"
  Write-Warning "  https://developer.microsoft.com/microsoft-edge/webview2/"
  Write-Warning "  (most Windows Server 2022+ runners have it pre-installed)"
} else {
  Write-Host "[cache-win] WebView2 runtime detected"
}

Write-Host "[cache-win] Pre-warm complete."
