; apps/desktop/src-tauri/scripts/nsis-hooks-harness.nsi
;
; Compile harness for installer.nsh — NOT part of the shipped bundle.
;
; WHY THIS EXISTS
;   scripts/installer.nsh is compiled by makensis during `tauri build`,
;   ~30 minutes into a Windows release build, on the machine that runs it.
;   Every mistake in it (a bad macro body, an unescaped `$` in a string, a
;   label collision between two macro instantiations, a Chinese string that
;   the compiler reads in the wrong code page) is a *build* failure, not a
;   runtime one — so it used to be discovered at the worst possible moment,
;   and only by whoever happened to run the next Windows build.
;
;   This harness reproduces the parts of tauri 2.11's installer.nsi that
;   matter, so the hook file can be compiled in ~1 second:
;
;     node apps/desktop/src-tauri/scripts/check-nsis-hooks.mjs
;
; WHAT IT MIRRORS FROM tauri 2.11 installer.nsi (and why each matters)
;   * installer.nsh is included near the top, before the page declarations
;     and before Section Install — so `!define MUI_WELCOMEPAGE_*` inside it
;     is still in effect when MUI_PAGE_WELCOME is expanded, and a `PageEx`
;     inside it becomes the FIRST page of the wizard.
;   * MUI2 + FileFunc + x64 + WordFunc + StrFunc are included (MUI2 pulls
;     in LogicLib, nsDialogs and WinMessages itself).
;   * MUI_ICON / MUI_WELCOMEFINISHPAGE_BITMAP / MUI_HEADERIMAGE* are defined
;     by the host from tauri.conf.json, so the branding assets get exercised
;     (a missing header.bmp must fail the build, and it does — here too).
;   * The hooks are invoked through the template's own
;     `!ifmacrodef NSIS_HOOK_*` dance. The harness used to call
;     `!insertmacro customPreInstall` directly, which HID a real bug: the
;     template never calls the v1 macro names, so the whole hook file was
;     dead code in the shipped installer. The harness must call the hooks
;     exactly the way the template does, or it stops being a guard.
;   * ${VERSION} / ${HOMEPAGE} are defined *after* the include, like the
;     template does — the welcome page's !define is substituted late, so
;     this is what proves the late-substitution assumption still holds.
;   * Both languages from tauri.conf.json are inserted with MUI_LANGUAGE,
;     so a missing SimpChinese.nsh also shows up here.
;
; NOTE ON PATHS: NSIS resolves relative !include / File paths against the
; directory of the *top-level script*, so check-nsis-hooks.mjs therefore
; chdirs into src-tauri before invoking makensis.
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

!include "installer.nsh"

; ── Mirrors tauri.conf.json → the template's own defines (installer.nsi
;    lines 30-48). The *values* are irrelevant to compilation; what matters
;    is that they exist AFTER the include, exactly like the real build, so
;    the late substitution of ${VERSION} / ${HOMEPAGE} is exercised.
!define VERSION "1.0.33"
!define VERSIONWITHBUILD "1.0.33.0"
!define HOMEPAGE "https://limschain.com"

; Mirrors bundle.windows.nsis.{installerIcon,sidebarImage,headerImage}
!define INSTALLERICON "..\icons\icon.ico"
!define SIDEBARIMAGE "..\installer-assets\sidebar.bmp"
!define HEADERIMAGE "..\installer-assets\header.bmp"
!define MUI_ICON "${INSTALLERICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"

Name "${PRODUCTNAME}"
; OutFile is overridable so check-nsis-hooks.mjs can send the stub to the OS
; temp dir (`-DHARNESS_OUTFILE=...`). Otherwise it lands next to this script,
; as a stray ~100 KB binary in the source tree — a relative OutFile resolves
; against the including script's directory, not the process CWD.
!ifndef HARNESS_OUTFILE
  !define HARNESS_OUTFILE "nsis-hooks-harness-out.exe"
!endif
OutFile "${HARNESS_OUTFILE}"

; The real template stamps the version into the installer's version resource
; (VIAddVersionKey "FileVersion" "${VERSION}"). installer.nsh reads that
; resource at runtime to show the live version, so the harness has to do the
; same or the version would come out empty here.
VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "Copyright (C) ClawDao Labs"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
; Mirrors the vendored template: the welcome-page overlay function is
; *generated* here (after ${HOMEPAGE} is defined, before the welcome page
; consumes MUI_PAGE_CUSTOMFUNCTION_SHOW).
!insertmacro ClawDaoWelcomeOverlayImpl
!insertmacro MUI_PAGE_WELCOME
; MUI's MUI_PAGE_FUNCTION_CUSTOM macro *undefines* the hook after calling it,
; so if the define is still alive here, the welcome page never consumed it —
; i.e. our overlay would silently never run. Compile-time proof, no GUI needed.
!ifdef MUI_PAGE_CUSTOMFUNCTION_SHOW
  !warning "WELCOME PAGE DID NOT CONSUME MUI_PAGE_CUSTOMFUNCTION_SHOW"
!endif
; Mirrors the vendored template's order: welcome → 安装前必读 → directory …
; The AV page is declared by installer.nsh's ClawDaoAvNoticePage macro (it is
; not a MUI page, so it does not consume MUI_PAGE_CUSTOMFUNCTION_PRE).
!insertmacro ClawDaoAvNoticePage
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_FINISHPAGE_RUN
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function SkipIfPassive
  Abort
FunctionEnd

Section EarlyChecks
SectionEnd

Section Install
  SetOutPath $INSTDIR

  ; Same call shape as the template: a hook that is not defined is simply
  ; not run. Renaming NSIS_HOOK_PREINSTALL in installer.nsh must therefore
  ; turn this harness into a *silent* no-op — which is why the guard test
  ; (nsis-installer-regressions.test.mjs) asserts the names, not the
  ; harness.
  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ; A real File statement: makensis must find it, and it stands in for the
  ; main binary so the section isn't optimised into nothing.
  File "..\Cargo.toml"
  CreateDirectory "$INSTDIR\embedded\agent-server\bin"
  File "..\Cargo.toml"

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif
SectionEnd

Section Uninstall
  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif
  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif
SectionEnd
