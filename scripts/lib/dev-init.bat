@echo off
REM Self-elevating launcher for dev-init.ps1.
REM
REM What this does:
REM   1. Checks if we're already admin. If not, re-launches this .bat
REM      with UAC elevation (triggers "Do you want to allow?" dialog
REM      -- click Yes).
REM   2. Inside the elevated PowerShell, runs dev-init.ps1 which:
REM        - Installs MSVC + Rust + Node + LLVM + WebView2 + NSIS + Dev Mode
REM        - Configures Rust/cargo mirrors (USTC + Tuna, China-friendly)
REM        - Runs `yarn build` end-to-end
REM
REM This is a one-shot script for first-time VM setup. For a clean
REM re-install on a fresh machine, just run this and walk away.
REM
REM See ./README.md in this directory for the full menu of options.
REM See docs/guides/multi-platform-vm-dev.md for the longer story.

net session >nul 2>&1
if %errorLevel% == 0 (
    REM Already admin -- jump straight to the PowerShell driver
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev-init.ps1"
) else (
    REM Not admin -- trigger UAC and re-launch this .bat as Administrator
    powershell.exe -Command "Start-Process '%~f0' -Verb RunAs"
)
