; apps/desktop/src-tauri/scripts/nsis-preview-harness.nsi
;
; A *runnable* preview of the Windows installer pages — NOT part of the
; shipped bundle.
;
; WHY
;   `tauri build` for Windows takes ~30 minutes, so iterating on the
;   installer's look & feel through it is impossible. This harness compiles
;   the real installer.nsh (so the pages are exactly the ones that ship)
;   into a 100 KB stub you can double-click and click through.
;
;   It is the same file the compile guard uses (nsis-hooks-harness.nsi) with
;   two differences:
;     * the pages are NOT skipped (the guard aborts them on purpose),
;     * the install section does nothing — no preflight, no file copying.
;
;   Build it with:
;     node apps/desktop/src-tauri/scripts/preview-nsis-pages.mjs
;   then run the exe it prints. It installs into %TEMP%\clawdao-nsis-preview
;   and writes nothing else.
;
; NOTE ON PATHS: like the compile harness, NSIS resolves relative
; !include / File paths against the directory of the *top-level script*, so
; this file must live next to installer.nsh and be compiled from
; apps/desktop/src-tauri.
Unicode true
ManifestDPIAware true

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

!define PRODUCTNAME "ClawDao"
!define MAINBINARYNAME "clawdao"

; Preview-only diagnostics: the pages write what they actually created into
; %TEMP%\clawdao-page-debug.txt, so a machine where the GUI cannot be
; screenshotted can still be inspected. MUST be defined before installer.nsh
; is included — the !ifdef blocks inside it are evaluated at include time.
!define CLAWDAO_DEBUG_PAGE

!include "installer.nsh"

; Same defines the tauri template renders (installer.nsi lines 30-48).
!define VERSION "1.0.33"
!define VERSIONWITHBUILD "1.0.33.0"
; 官网由 preview-nsis-pages.mjs 通过 -DHOMEPAGE=… 注入（值来自
; tauri.conf.json 的 bundle.homepage / CLAWDAO_HOMEPAGE 环境变量），
; 这样预览里显示的域名与真实构建完全一致。
!ifndef HOMEPAGE
  !define HOMEPAGE "https://limschain.com"
!endif

!define INSTALLERICON "..\icons\icon.ico"
!define SIDEBARIMAGE "..\installer-assets\sidebar.bmp"
!define HEADERIMAGE "..\installer-assets\header.bmp"
!define MUI_ICON "${INSTALLERICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"

Name "ClawDao 安装向导（预览）"
; OutFile is overridable so preview-nsis-pages.mjs can send the stub to the
; OS temp dir instead of dropping a binary into the source tree.
!ifndef PREVIEW_OUTFILE
  !define PREVIEW_OUTFILE "nsis-preview-harness-out.exe"
!endif
OutFile "${PREVIEW_OUTFILE}"
InstallDir "$TEMP\clawdao-nsis-preview"

; Same version resource the real installer carries, so the runtime version
; read (installer.nsh §4) shows the same string.
VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "Copyright (C) ClawDao Labs"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

; The guard harness aborts every page on purpose; the preview must SHOW them.
!define MUI_PAGE_CUSTOMFUNCTION_PRE PreviewKeepPages
; Same as the vendored template: generate the overlay function here (after
; ${HOMEPAGE} is defined) so it can embed the configured homepage.
!insertmacro ClawDaoWelcomeOverlayImpl
!insertmacro MUI_PAGE_WELCOME
; Same order as the vendored template: 欢迎 → 安装前必读 → 安装位置 → …
!insertmacro ClawDaoAvNoticePage
!define MUI_PAGE_CUSTOMFUNCTION_PRE PreviewKeepPages
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_PAGE_CUSTOMFUNCTION_PRE PreviewKeepPages
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function PreviewKeepPages
FunctionEnd

Section PreviewInstall
  ; Intentionally empty: the preview must not run the preflight (it kills
  ; clawdao.exe / bun.exe) and must not copy anything.
SectionEnd
