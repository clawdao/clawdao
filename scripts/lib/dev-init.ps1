# dev-init.ps1 — One-shot "install everything + first build" for Windows.
#
# What this does:
#   1. Refuses to run unless elevated (Self-check at the top).
#   2. Runs vm-bootstrap.ps1 (installs MSVC + Rust + Node + LLVM + NSIS + WebView2 + Dev Mode).
#   3. Refreshes PATH so the freshly-installed tools are visible.
#   4. Runs `yarn build` end-to-end and logs everything.
#
# All output goes to <repo-root>/install-and-build.log so you can
# monitor a long install from another shell with:
#     Get-Content install-and-build.log -Wait
#
# The companion .bat (dev-init.bat) handles UAC elevation for you.
# Run that one from Explorer (double-click) or from a regular
# PowerShell -- you don't need to manually elevate.
#
# See ./README.md in this directory for the menu of options.
# See docs/guides/multi-platform-vm-dev.md for the long story.

$ErrorActionPreference = 'Continue'

# Resolve our own location so the script works no matter where the
# project is checked out. $PSScriptRoot = the directory this .ps1
# lives in = scripts/lib/. The project root is two levels up.
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = (Resolve-Path (Join-Path $ScriptDir '..\..')).Path
$BootstrapScript = Join-Path $ScriptDir 'vm-bootstrap.ps1'
$LogFile = Join-Path $ProjectRoot 'install-and-build.log'

$startTime = Get-Date

# === Self-check: refuse to run without admin ============================
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host '[dev-init] ✗ 必须以管理员身份运行此脚本' -ForegroundColor Red
  Write-Host ''
  Write-Host '请用以下任一方式：' -ForegroundColor Yellow
  Write-Host '  1) 在资源管理器中双击 scripts\lib\dev-init.bat（自动弹 UAC）' -ForegroundColor Yellow
  Write-Host "  2) 或者手动开管理员 PowerShell 后执行：powershell -File `"$PSCommandPath`"" -ForegroundColor Yellow
  exit 99
}

# === Header ============================================================
@"
=== dev-init.ps1 started at $startTime ===
User: $(whoami)
PWD: $(Get-Location)
PSVersion: $($PSVersionTable.PSVersion)
IsElevated: $isAdmin
ProjectRoot: $ProjectRoot
"@ | Out-File -FilePath $LogFile -Encoding utf8

# === Step 1: toolchain install =========================================
try {
  Set-Location $ProjectRoot
  Add-Content -Path $LogFile -Value "`n[dev-init] changed to: $(Get-Location)"

  Add-Content -Path $LogFile -Value "`n[dev-init] === Step 1: toolchain install (vm-bootstrap.ps1) ==="
  & $BootstrapScript *>&1 | ForEach-Object { Add-Content -Path $LogFile -Value $_ }
  Add-Content -Path $LogFile -Value "`n[dev-init] vm-bootstrap.ps1 exit: $LASTEXITCODE"

  if ($LASTEXITCODE -ne 0) {
    Add-Content -Path $LogFile -Value '[dev-init] vm-bootstrap.ps1 FAILED, skipping yarn build'
  } else {
    # === Step 2: refresh PATH so freshly-installed tools are visible ====
    Add-Content -Path $LogFile -Value "`n[dev-init] === Step 2: refresh PATH and run yarn build ==="
    $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machinePath;$userPath"
    Add-Content -Path $LogFile -Value '[dev-init] refreshed PATH'
    Add-Content -Path $LogFile -Value "[dev-init] cargo:  $(cargo --version 2>&1)"
    Add-Content -Path $LogFile -Value "[dev-init] rustc:  $(rustc --version 2>&1)"
    Add-Content -Path $LogFile -Value "[dev-init] node:   $(node -v 2>&1)"
    Add-Content -Path $LogFile -Value "[dev-init] yarn:   $(yarn -v 2>&1)"
    Add-Content -Path $LogFile -Value "[dev-init] clang:  $(clang --version 2>&1 | Select-Object -First 1)"

    # === Step 3: run the build =========================================
    & yarn build 2>&1 | ForEach-Object { Add-Content -Path $LogFile -Value $_ }
    Add-Content -Path $LogFile -Value "`n[dev-init] yarn build exit: $LASTEXITCODE"
  }
} catch {
  Add-Content -Path $LogFile -Value "`n[dev-init] EXCEPTION: $($_.Exception.Message)"
  Add-Content -Path $LogFile -Value $_.ScriptStackTrace
}

# === Footer ============================================================
$endTime = Get-Date
$elapsed = $endTime - $startTime
Add-Content -Path $LogFile -Value "`n=== dev-init.ps1 finished at $endTime (elapsed: $elapsed) ==="
Add-Content -Path $LogFile -Value 'Press Enter to close (or check the log file)'
[Console]::WriteLine("DONE. Log: $LogFile")
[Console]::WriteLine('Press Enter to close...')
try {
  [void][Console]::In.ReadLine()
} catch {}
