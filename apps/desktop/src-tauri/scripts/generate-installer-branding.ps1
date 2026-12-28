# apps/desktop/src-tauri/scripts/generate-installer-branding.ps1
#
# Regenerates the two bitmaps the NSIS installer shows on its pages:
#
#   installer-assets/header.bmp    150x57   (tauri.conf `bundle.windows.nsis.headerImage`)
#   installer-assets/sidebar.bmp  164x314   (tauri.conf `bundle.windows.nsis.sidebarImage`)
#
# WHY THESE EXIST — the user-visible bug this fixes
# ----------------------------------------------------
# With neither field set, MUI2 falls back to NSIS's own artwork, so every
# ClawDao install showed the **NSIS logo** in the wizard header (reported by
# the user) and the stock wizard images on the Welcome / Finish pages.
# Tauri only accepts a `.bmp` for these two fields, so PNG is not an option —
# hence this generator.
#
# THE VERSION AND THE HOMEPAGE ARE **NOT** DRAWN HERE — ON PURPOSE
# ---------------------------------------------------------------
# A bitmap freezes whatever was drawn into it. The 2026-10 installer showed
# "版本 1.0.32" on every welcome page long after the release moved to
# 1.0.33, because the version had been baked into sidebar.bmp on 2026-10-14.
# The same trap applies to the homepage.
#
# So the band under the hairline (bitmap y = 236..286) is deliberately left
# EMPTY, and installer.nsh paints the live values over it at runtime
# (§4 "Runtime version / homepage" / §6 "Welcome page sidebar overlay"):
# the version comes from the installer's own version resource (which Tauri
# fills from tauri.conf.json's `version`), the homepage from tauri.conf.json's
# `bundle.homepage`.
#
# ⚠ If you change the sidebar layout, keep the reserved band where it is:
# installer.nsh computes the overlay position as `bitmapY / 314 * controlHeight`.
#
# The generated BMPs are **committed**, not generated at build time: the
# Windows bundle is often cross-built (macOS ARM64 Windows VM per
# docs/guides/multi-platform-vm-dev.md) and GDI+ / the Microsoft YaHei font
# only exist on a zh-CN Windows host. Re-run this script by hand only when
# the brand logo or the marketing copy changes.
#
# Usage (from anywhere):
#   powershell -ExecutionPolicy Bypass -File apps/desktop/src-tauri/scripts/generate-installer-branding.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SrcTauri  = Split-Path -Parent $ScriptDir              # .../src-tauri
$RepoRoot  = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $SrcTauri))  # repo root
$OutDir    = Join-Path $SrcTauri 'installer-assets'

$LogoPath  = Join-Path $SrcTauri 'icons\128x128.png'
$PkgPath   = Join-Path $RepoRoot 'apps\desktop\package.json'

if (-not (Test-Path $LogoPath)) { throw "logo not found: $LogoPath" }
if (-not (Test-Path $OutDir))  { New-Item -ItemType Directory -Path $OutDir | Out-Null }

$INK      = [System.Drawing.Color]::FromArgb(24, 86, 160)    # brand blue, matches the logo
$MUTED    = [System.Drawing.Color]::FromArgb(110, 120, 135)
$FAINT    = [System.Drawing.Color]::FromArgb(130, 138, 150)
$HAIRLINE = [System.Drawing.Color]::FromArgb(220, 226, 232)

# Resolve the CJK font by family name. Newer Windows ships "Microsoft YaHei
# UI"; older images ship "Microsoft YaHei". Pick whichever is installed
# instead of silently falling back to a font without Chinese glyphs.
$installed = (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }
function Resolve-CjkFont {
  foreach ($candidate in @('Microsoft YaHei UI', 'Microsoft YaHei', 'SimHei', 'SimSun')) {
    if ($installed -contains $candidate) { return $candidate }
  }
  throw 'no CJK font found (need Microsoft YaHei UI / Microsoft YaHei)'
}
$CJK = Resolve-CjkFont

$logo = New-Object System.Drawing.Bitmap($LogoPath)

# Square, white-padded logo tile at an arbitrary size. The inset keeps the
# rounded-square's own padding from looking cropped at 44px.
function New-LogoTile([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g   = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode       = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode   = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode     = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::White)
  $pad = [int]($size * 0.06)
  $w = $size - (2 * $pad)
  $g.DrawImage($logo, [System.Drawing.Rectangle]::new($pad, $pad, $w, $w))
  $g.Dispose()
  return $bmp
}

function New-Text([string]$name, [string]$family, [single]$size, [System.Drawing.FontStyle]$style, [System.Drawing.Color]$color) {
  $font = New-Object System.Drawing.Font($family, $size, $style)
  return @{ Font = $font; Brush = (New-Object System.Drawing.SolidBrush($color)) }
}

$center = New-Object System.Drawing.StringFormat
$center.Alignment = [System.Drawing.StringAlignment]::Center

# ---------------------------------------------------------------- header.bmp
# MUI renders this stretched across the top of the non-welcome pages, so the
# logo sits left and the wordmark follows it — same reading order as the app.
$header = New-Object System.Drawing.Bitmap(150, 57)
$gh = [System.Drawing.Graphics]::FromImage($header)
$gh.Clear([System.Drawing.Color]::White)
$gh.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$tile = New-LogoTile 44
$gh.DrawImage($tile, [System.Drawing.Rectangle]::new(6, 7, 44, 44))
$t = New-Text 'wordmark' 'Segoe UI Semibold' 15 ([System.Drawing.FontStyle]::Bold) $INK
$gh.DrawString('ClawDao', $t.Font, $t.Brush, [System.Drawing.PointF]::new(56, 11))
$t2 = New-Text 'tagline' $CJK 8 ([System.Drawing.FontStyle]::Regular) $MUTED
# Short on purpose: MUI stretches this bitmap to the full 150px page width,
# and the sidebar (164x314) is where the long tagline lives. The full string
# "亿检智能体 · 数字员工平台" is ~46px too wide here and gets clipped.
$gh.DrawString('亿检智能体', $t2.Font, $t2.Brush, [System.Drawing.PointF]::new(57, 34))
$gh.Dispose()
$header.Save((Join-Path $OutDir 'header.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp)

# -------------------------------------------------------------- sidebar.bmp
# This is the wizard image MUI shows on the Welcome and Finish pages (MUI
# maps `sidebarImage` to MUI_WELCOMEFINISHPAGE_BITMAP), so it carries the
# wordmark and the tagline. The version and the homepage are NOT drawn —
# see the header comment; the band below the hairline is reserved for them.
$sidebar = New-Object System.Drawing.Bitmap(164, 314)
$gs = [System.Drawing.Graphics]::FromImage($sidebar)
$gs.Clear([System.Drawing.Color]::White)
$gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$big = New-LogoTile 104
$gs.DrawImage($big, [System.Drawing.Rectangle]::new(30, 44, 104, 104))
$t3 = New-Text 'sidebar-wordmark' 'Segoe UI Semibold' 17 ([System.Drawing.FontStyle]::Bold) $INK
$gs.DrawString('ClawDao', $t3.Font, $t3.Brush, (New-Object System.Drawing.RectangleF(0, 160, 164, 26)), $center)
$t4 = New-Text 'sidebar-tagline' $CJK 9 ([System.Drawing.FontStyle]::Regular) $MUTED
$gs.DrawString('亿检智能体 · 数字员工平台', $t4.Font, $t4.Brush, (New-Object System.Drawing.RectangleF(0, 188, 164, 18)), $center)
$pen = New-Object System.Drawing.Pen($HAIRLINE, 1)
$gs.DrawLine($pen, [System.Drawing.PointF]::new(28, 224), [System.Drawing.PointF]::new(136, 224))
# ── reserved band ─────────────────────────────────────────────────────────
# bitmap y = 236..286 stays empty: installer.nsh paints
#   "版本 <live version>"   at bitmap y = 240
#   "<live homepage>"       at bitmap y = 260
# over it at runtime. Keep this band empty and keep those two y values in
# sync with installer.nsh §6.
$gs.Dispose()
$sidebar.Save((Join-Path $OutDir 'sidebar.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp)

$logo.Dispose(); $tile.Dispose(); $big.Dispose()
$header.Dispose(); $sidebar.Dispose()

Write-Output "wrote:"
Get-ChildItem $OutDir -Filter '*.bmp' | ForEach-Object { "  $($_.Name)  $($_.Length) bytes" }
