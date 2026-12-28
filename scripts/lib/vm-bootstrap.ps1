# Windows VM 一键引导脚本
#
# 在 Windows 10/11 VM 内（必须是真 NTFS、不能放在 OneDrive / 共享文件夹
# / 任何 reparse point 之后）装齐 ClawDao 桌面端构建依赖。
#
# 用法（在 VM 内以管理员 PowerShell 运行）:
#   # 如果是远程 clone 不到本地，先:
#   git clone <repo> C:\dev\clawdao
#   cd C:\dev\clawdao
#   # 然后:
#   powershell -ExecutionPolicy Bypass -File scripts\lib\vm-bootstrap.ps1
#
# 完成后:
#   yarn install
#   yarn build:win
#
# 关联:
#   - docs/guides/multi-platform-vm-dev.md
#   - docs/adr/021-multi-platform-vm-dev.md

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Self-check: refuse to run without admin so we fail fast with a clear
# error rather than partial-installing tools that need elevation (winget,
# registry writes for Developer Mode, etc.).
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host "[vm-bootstrap] ✗ 必须以管理员身份运行此脚本" -ForegroundColor Red
  Write-Host ""
  Write-Host "请用以下任一方式：" -ForegroundColor Yellow
  Write-Host "  1) 右键 PowerShell → '以管理员身份运行'，然后执行：" -ForegroundColor Yellow
  Write-Host "     powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  2) 或使用本仓库提供的自提升 .bat（自动弹 UAC）：" -ForegroundColor Yellow
  Write-Host "     $(Split-Path $PSCommandPath -Parent)\..\..\run-install-and-build.bat" -ForegroundColor Yellow
  exit 99
}

$ProgressPreference = "Continue"

function Step($n, $title) {
  Write-Host ""
  Write-Host "[vm-bootstrap] $n/5: $title" -ForegroundColor Cyan
}

function Done($msg) {
  Write-Host "[vm-bootstrap] ✓ $msg" -ForegroundColor Green
}

# ── 0. 路径守门 ──────────────────────────────────────────────────
# 如果当前所在路径穿越了 reparse point（OneDrive / 共享文件夹 / psf），
# 直接拒绝跑，提示用户换路径。
Step "0" "检查当前路径"
$currentPath = (Get-Location).Path
$nodeModulesParent = Join-Path $currentPath "node_modules"
$testDir = Join-Path $nodeModulesParent ".vm-bootstrap-probe"
if (-not (Test-Path $nodeModulesParent)) {
  New-Item -ItemType Directory -Path $nodeModulesParent -Force | Out-Null
}
$testJct = Join-Path $testDir "jct"
$testSrc = Join-Path $testDir "src"

try {
  New-Item -ItemType Directory -Path $testDir -Force -ErrorAction Stop | Out-Null
  New-Item -ItemType Directory -Path $testSrc -Force -ErrorAction Stop | Out-Null

  # junction
  $jctOutput = & cmd /c mklink /J "$testJct" "$testSrc" 2>&1
  if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[vm-bootstrap] ✗ 当前路径不支持 junction（reparse point 不可用）" -ForegroundColor Red
    Write-Host ""
    Write-Host "  路径: $currentPath"
    Write-Host "  原因: $jctOutput"
    Write-Host ""
    Write-Host "  推荐方案："
    Write-Host "    1) 在 VM 内的真 NTFS 路径下 clone，比如 C:\dev\clawdao"
    Write-Host "    2) 不要把项目放在 OneDrive / 共享文件夹 / Desktop 同步目录"
    Write-Host ""
    Remove-Item -Recurse -Force $testDir -ErrorAction SilentlyContinue
    exit 1
  } else {
    & cmd /c rmdir "$testJct" 2>&1 | Out-Null
    Done "junction 测试通过（项目路径 FS 正常）"
  }
} finally {
  Remove-Item -Recurse -Force $testDir -ErrorAction SilentlyContinue
}

# ── 1. Visual Studio Build Tools 2022（C++ + Windows SDK）────────
Step "1" "Visual Studio Build Tools 2022 (C++ workload)"
$vsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsPath = $null
if (Test-Path $vsWhere) {
  $vsPath = & $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
}

if ($vsPath -and (Test-Path $vsPath)) {
  Done "VS Build Tools 已安装: $vsPath"
} else {
  Write-Host "[vm-bootstrap] 未检测到 VS Build Tools 2022，尝试用 winget 装..."
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) {
    Write-Host "[vm-bootstrap] ✗ winget 不可用。" -ForegroundColor Red
    Write-Host "  请手动下载并安装 Build Tools for Visual Studio 2022："
    Write-Host "  https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio-2022"
    Write-Host "  勾选 'C++ build tools' workload + 'Windows 11 SDK'。"
    exit 2
  }

  # Detect host architecture — Windows 11 ARM64 (WoA) needs ARM64 MSVC
  # components in addition to x64. Without ARM64 components, Tauri
  # cannot build for the native aarch64-pc-windows-msvc target.
  $isArm64 = [System.Environment]::Is64BitOperatingSystem -and `
             ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or `
              [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'ARM64')
  if ($isArm64) {
    Done "检测到 Windows 11 ARM64 (WoA)，会额外装 ARM64 组件"
    $vsComponents = @(
      'Microsoft.VisualStudio.Workload.VCTools',
      'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      'Microsoft.VisualStudio.Component.Windows11SDK.22621'
    )
  } else {
    $vsComponents = @(
      'Microsoft.VisualStudio.Workload.VCTools',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      'Microsoft.VisualStudio.Component.Windows11SDK.22621'
    )
  }
  $vsAddArgs = ($vsComponents | ForEach-Object { "--add `"$_`"" }) -join ' '

  Write-Host "[vm-bootstrap] 装 VS Build Tools 2022（这会要 5-15 分钟）..."
  Write-Host "[vm-bootstrap] 组件: $($vsComponents -join ', ')"
  winget install --id Microsoft.VisualStudio.2022.BuildTools `
    --override "--quiet --wait $vsAddArgs --includeRecommended" `
    --accept-package-agreements --accept-source-agreements `
    --source winget

  if (Test-Path $vsWhere) {
    if ($isArm64) {
      $vsPath = & $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.ARM64 -property installationPath 2>$null
    } else {
      $vsPath = & $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
    }
  }
  if (-not $vsPath) {
    Write-Host "[vm-bootstrap] ✗ VS Build Tools 装失败。请手动安装。" -ForegroundColor Red
    exit 2
  }
  Done "VS Build Tools 安装完成: $vsPath"
}

# ── 2. Rust ──────────────────────────────────────────────────────
Step "2" "Rust"
$cargo = Get-Command cargo -ErrorAction SilentlyContinue
$isArm64 = [System.Environment]::Is64BitOperatingSystem -and `
           ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or `
            [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'ARM64')
if ($cargo) {
  Done "Rust 已存在: $(& rustc --version)"
} else {
  Write-Host "[vm-bootstrap] 装 Rust..."
  $rustupInit = "$env:TEMP\rustup-init.exe"
  # On Windows 11 ARM64, download the ARM64 rustup-init; on x64, use the
  # x64 one. rustup will pick the right default-host for us.
  if ($isArm64) {
    $rustupUrl = 'https://win.rustup.rs/aarch64'
    $defaultHost = 'aarch64-pc-windows-msvc'
  } else {
    $rustupUrl = 'https://win.rustup.rs/x86_64'
    $defaultHost = 'x86_64-pc-windows-msvc'
  }
  Invoke-WebRequest -Uri $rustupUrl -OutFile $rustupInit -UseBasicParsing
  & $rustupInit -y --default-toolchain stable --default-host $defaultHost
  Remove-Item $rustupInit -ErrorAction SilentlyContinue

  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  [Environment]::SetEnvironmentVariable("Path", "$env:USERPROFILE\.cargo\bin;$([Environment]::GetEnvironmentVariable('Path','User'))", "User")

  Done "Rust 安装完成: $(& rustc --version) (host: $defaultHost)"
}

# On x64, also add aarch64 target so we can cross-build for ARM64 if needed.
# On ARM64, no extra target needed (already default host).
if (-not $isArm64) {
  Write-Host "[vm-bootstrap] 添加 aarch64-pc-windows-msvc target（cross-build 备用）..."
  & rustup target add aarch64-pc-windows-msvc 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) {
    Done "aarch64-pc-windows-msvc target 已加"
  } else {
    Write-Host "[vm-bootstrap] ⚠ 添加 aarch64 target 失败（不影响默认 x64 build）" -ForegroundColor Yellow
  }
}

# Configure Cargo registry mirror. rustup gets installed from
# win.rustup.rs (Microsoft CDN, generally OK from China), but cargo
# itself still pulls crates from crates.io by default — and crates.io
# is unreachable / super-slow from many restricted networks, with
# failures like "transfer too slow: failed to transfer more than 10
# bytes in 30s" when fetching transitive deps (e.g. `web-sys` for
# `cpal`). We append a registry-replacement block to
# %USERPROFILE%\.cargo\config.toml so cargo uses rsproxy.cn's sparse
# mirror. Idempotent: if the user (or a previous bootstrap) already
# configured [source.crates-io], we skip.
$cargoConfigDir = Join-Path $env:USERPROFILE ".cargo"
$cargoConfig = Join-Path $cargoConfigDir "config.toml"
$needsCargoMirrorConfig = $true
if (Test-Path $cargoConfig) {
  $existing = Get-Content $cargoConfig -Raw -ErrorAction SilentlyContinue
  if ($existing -match '\[source\.crates-io\]') {
    $needsCargoMirrorConfig = $false
  }
}
if ($needsCargoMirrorConfig) {
  if (-not (Test-Path $cargoConfigDir)) {
    New-Item -ItemType Directory -Path $cargoConfigDir -Force | Out-Null
  }
  # Append (do not overwrite) so user-defined [net], [http], custom
  # [source.*] blocks above remain intact.
  $mirrorBlock = @"

# clawdao-vm-bootstrap: Cargo registry mirror (rsproxy.cn, sparse protocol).
# Required when crates.io is unreachable / slow. Override or remove this
# block to fall back to the default crates.io. See:
#   https://doc.rust-lang.org/cargo/reference/source-replacement.html
[source.crates-io]
replace-with = 'rsproxy-sparse'

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"

[registries.rsproxy]
index = "sparse+https://rsproxy.cn/index/"
"@
  Add-Content -Path $cargoConfig -Value $mirrorBlock -Encoding UTF8
  Done "Cargo registry 镜像已配置: rsproxy.cn (sparse)"
} else {
  Write-Host "[vm-bootstrap] ✓ Cargo registry 镜像已配置（跳过）"
}

# ── 3. Node.js 22 ────────────────────────────────────────────────
Step "3" "Node.js 22"
$node = Get-Command node -ErrorAction SilentlyContinue
$needNode = $true
if ($node) {
  $v = & node -v
  if ($v -match '^v(\d+)\.') {
    $major = [int]$Matches[1]
    if ($major -ge 22) {
      $needNode = $false
      Done "Node 已存在: $v"
    }
  }
}
if ($needNode) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "[vm-bootstrap] ✗ winget 不可用，请手动装 Node 22 LTS" -ForegroundColor Red
    Write-Host "  https://nodejs.org/dist/latest-v22.x/"
    exit 2
  }
  winget install --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  Done "Node 安装完成: $(& node -v)"
}

# ── 4. Tauri 必备 (NSIS + WebView2) ─────────────────────────────
Step "4" "Tauri 依赖 (NSIS + WebView2 runtime)"

$webView2 = Get-ItemProperty -Path "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue
if ($webView2) {
  Done "WebView2 runtime 已存在"
} else {
  Write-Host "[vm-bootstrap] 装 WebView2 runtime (Evergreen)..."
  $wv2Installer = "$env:TEMP\MicrosoftEdgeWebview2Setup.exe"
  Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $wv2Installer -UseBasicParsing
  & $wv2Installer /silent /install
  Remove-Item $wv2Installer -ErrorAction SilentlyContinue
  Done "WebView2 runtime 安装完成"
}

$nsisDir = "${env:ProgramFiles(x86)}\NSIS"
if (Test-Path $nsisDir) {
  Done "NSIS 已存在: $nsisDir"
} else {
  Write-Host "[vm-bootstrap] 装 NSIS..."
  # History of broken URLs (do not re-add to this script):
  #   - https://github.com/nsis-dev/nsis/releases/download/v3.10/nsis-3.10.zip
  #     ^ always 404: nsis-dev/nsis GitHub repo is a read-only mirror with NO
  #       release assets. NSIS releases live on SourceForge.
  #   - https://sourceforge.net/.../download and prdownloads.sourceforge.net/...
  #     ^ both return a 126 KB EU cookie-consent HTML interstitial (sandiego-cmp)
  #       for unattended downloads — not the actual binary.
  #   - winget install NSIS.NSIS — works but downloads the SourceForge setup.exe
  #     which then hits the same interstitial and times out.
  # Working source: Tauri's bundled NSIS at
  #   tauri-apps/binary-releases GitHub release nsis-3.11 (matches the version
  #   ClawDao's build-win.mjs fail-fasts against). Use gh-proxy.com for China.
  $nsisZip = "$env:TEMP\nsis-3.11.zip"
  $candidates = @(
    'https://gh-proxy.com/https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip',
    'https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip'
  )
  $downloaded = $false
  foreach ($url in $candidates) {
    try {
      Write-Host "[vm-bootstrap] trying $url"
      Remove-Item $nsisZip -ErrorAction SilentlyContinue
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -Uri $url -OutFile $nsisZip -UseBasicParsing -TimeoutSec 120 -MaximumRedirection 10
      $size = (Get-Item $nsisZip).Length
      $hdr = [System.IO.File]::ReadAllBytes($nsisZip)[0..3]
      $magic = [BitConverter]::ToUInt32($hdr, 0)
      if ($magic -eq 0x04034B50 -and $size -gt 1MB) {
        $downloaded = $true
        break
      }
      Write-Host "[vm-bootstrap] download did not yield a valid zip ($size bytes)"
    } catch {
      Write-Host "[vm-bootstrap] $url failed: $($_.Exception.Message)"
    }
  }
  if (-not $downloaded) {
    Write-Host "[vm-bootstrap] NSIS 下载全部失败；请手动从 SourceForge 浏览器下载 nsis-3.x-setup.exe 后静默安装到 `$nsisDir`，再重跑本步" -ForegroundColor Red
  } else {
    $stage = "$env:TEMP\nsis-stage"
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive -Path $nsisZip -DestinationPath $stage -Force
    # Zip top-level is `nsis-3.11/` — flatten into $nsisDir.
    $topDir = Get-ChildItem $stage -Directory | Select-Object -First 1
    if ($topDir) {
      New-Item -Path $nsisDir -ItemType Directory -Force | Out-Null
      Copy-Item -Path "$($topDir.FullName)\*" -Destination "$nsisDir\" -Recurse -Force
    }
    Remove-Item $nsisZip, $stage -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $nsisDir) {
      Done "NSIS 安装完成（$nsisDir）"
    } else {
      Write-Host "[vm-bootstrap] NSIS 安装失败；请手动装 NSIS 后重跑本步" -ForegroundColor Red
    }
  }
}

# ── 5. Developer Mode（symlink 必备）─────────────────────────────
Step "5" "Developer Mode (允许非管理员创建 symlink)"
$devKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
$current = (Get-ItemProperty -Path $devKey -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
if ($current -eq 1) {
  Done "Developer Mode 已开（机器级）"
} else {
  Set-ItemProperty -Path $devKey -Name "AllowDevelopmentWithoutDevLicense" -Value 1
  Done "Developer Mode 已开启（机器级）"
}

# 也开 user 级的（更稳）
$devKeyUser = "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
if (-not (Test-Path $devKeyUser)) {
  New-Item -Path $devKeyUser -Force | Out-Null
}
Set-ItemProperty -Path $devKeyUser -Name "AllowDevelopmentWithoutDevLicense" -Value 1
Done "Developer Mode 已开启（用户级）"

# ── 6. Yarn (via corepack) ───────────────────────────────────────
Step "(bonus)" "Yarn (via corepack)"
corepack enable 2>$null
& yarn --version
Done "Yarn 已就绪"

Write-Host ""
Write-Host "[vm-bootstrap] ✓ 全部完成。" -ForegroundColor Green
Write-Host ""
Write-Host "下一步："
Write-Host "  cd $currentPath"
Write-Host "  yarn install"
Write-Host "  yarn build:win"
Write-Host ""
Write-Host "提示：tier 2 上传 release 需装 aws cli + minisign；"
Write-Host "     日常打 unsigned dev build 不需要。详见 docs/guides/multi-platform-vm-dev.md。"
