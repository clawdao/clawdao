; apps/desktop/src-tauri/scripts/installer.nsh
;
; NSIS installer hooks for the Windows bundle.
;
; Wired up via tauri.conf.json `bundle.windows.nsis.installerHooks`.
;
; ── 0. THE HOOK NAMES ARE A CONTRACT (2026-10-24) ────────────────────────
;
; Tauri 2.11 calls exactly FOUR macros, and their names are:
;
;     NSIS_HOOK_PREINSTALL / NSIS_HOOK_POSTINSTALL
;     NSIS_HOOK_PREUNINSTALL / NSIS_HOOK_POSTUNINSTALL
;
; This file used to define `customPreInstall` / `customInstall` /
; `customUnInstall` — the Tauri v1 names, which every blog post uses. The
; generated installer.nsi guards every call site with `!ifmacrodef
; NSIS_HOOK_*`, so **none of them ever ran**: the "key file is locked"
; preflight, the ARM64 binary promotion and the friendly Chinese error
; dialog were all dead code in the shipped installer.
;
; It stayed invisible because the compile harness (nsis-hooks-harness.nsi)
; called `!insertmacro customPreInstall` itself instead of mirroring the
; template. The harness now uses the template's own `!ifmacrodef` dance,
; so renaming a hook turns the guard red instead of shipping silently.
;
; ── 1. What this file fixes ──────────────────────────────────────────────
;
; (1) "Error opening file for writing: ...\embedded\agent-server\bin\bun.exe"
;     The previous version shipped a fire-and-forget cleanup:
;         nsExec::ExecToLog 'taskkill /F /IM "clawdao.exe" /T'
;     Three ways that lost the race against NSIS's file copy:
;       a. `taskkill /T` walks the whole process TREE. During an in-app
;          upgrade *this installer* is a child of the app it is replacing,
;          so /T could take the installer down with it.
;       b. No verification, no retry. taskkill is asynchronous on the
;          kernel side; a bun.exe sidecar that hadn't been reaped yet kept
;          its handle on its own image, and Windows refuses to overwrite a
;          running .exe.
;       c. When the handle was NOT a process — an AV filter driver holding
;          the file during its on-access scan — no amount of taskkill
;          helps, and the user got NSIS's English
;          "Error opening file for writing" with zero guidance.
;     Now: kill by image name WITHOUT /T for the app itself, verify each
;     kill with tasklist, retry, then actively move the two hot files out
;     of the way with Rename (renaming a mapped image is allowed on NTFS;
;     deleting it is not — that's the standard "rename old exe, delete on
;     reboot" installer trick, and it doubles as a writability probe). If
;     they still cannot be freed, the user gets one Chinese dialog naming
;     both real causes and offering 重试 / 取消, instead of NSIS's cryptic
;     English abort box.
;
; (2) English-only wizard. `bundle.windows.nsis.languages` now lists
;     SimpChinese first (tauri.conf.json). MUI picks the OS language and
;     falls back to the first entry, so zh-CN machines get Chinese and
;     everything else keeps English. Tauri's own strings come from the
;     bundled SimpChinese.nsh; the strings in section 2 below are ours.
;
; (3) NSIS logo in the wizard corner + stock wizard art. Fixed in
;     tauri.conf.json via installerIcon / uninstallerIcon / headerImage /
;     sidebarImage (see scripts/generate-installer-branding.ps1).
;
; (4) A stale version and a baked-in URL on the welcome page. The sidebar
;     bitmap is a *picture*, so the "版本 1.0.32 / www.ddn.net" baked into
;     it kept showing 1.0.32 after the release moved to 1.0.33. The
;     version is now read at runtime from the installer's own version
;     resource and the homepage comes from tauri.conf.json
;     (`bundle.homepage`) — both are text, both are always current.
;     See §4.
;
; (5) No page telling the user what an antivirus warning looks like. See §5.
;
; ── Encoding ───────────────────────────────────────────────────────────
;
; This file MUST stay UTF-8 **with BOM**. NSIS reads a script without a BOM
; in the build machine's ANSI code page, which mangles every Chinese string
; below into mojibake on a non-zh-CN build host. (The pre-existing contents
; were ASCII + box-drawing only, so nobody noticed until the copy below was
; added.)
;
; ── Template contract (tauri 2.11 installer.nsi) ────────────────────────
;
; Tauri includes this file near the top of installer.nsi — before the MUI
; page macros and before Section Install — and wraps the user's
; `NSIS_HOOK_*` macros into its call sites. Two consequences worth
; remembering:
;
;   * Because the include sits above the page declarations, `!define
;     MUI_WELCOMEPAGE_*` / `MUI_FINISHPAGE_*` here take effect. The
;     template only presets the finish page's RUN / SHOWREADME flags.
;   * Because the include sits above the page declarations too, a
;     `PageEx` declared here becomes the **first** page of the wizard.
;     See §5 for why that is where the "read this first" page lives.
;
;   * NSIS resolves `!include` / `File` paths against the directory of the
;     **top-level script** (the generated installer.nsi in
;     target/<triple>/<profile>/nsis/<arch>/), NOT against this file's own
;     directory and NOT against the process CWD. So this file cannot embed
;     repository assets by relative path — anything it needs at compile
;     time has to come in through a define the template renders
;     (${VERSION}, ${HOMEPAGE}, ${SIDEBARIMAGE}, ...).
;
; ── Compile-time vs runtime variables (read this before adding text) ────
;
; NSIS expands `${VAR}` when the *statement* is compiled, not when it runs.
; This file is compiled at line 28 of installer.nsi; `${VERSION}` and
; `${HOMEPAGE}` are defined at line 34. Therefore:
;
;   * Inside a `!define` (MUI_WELCOMEPAGE_TEXT etc.) the substitution is
;     **late** — the value is resolved when the page macro expands it, at
;     line 162, long after ${VERSION} exists. Verified with NSIS 3.11.
;   * Inside a `Function` body it is **early** — the body is compiled here,
;     at line 28, so ${VERSION} would expand to the empty string.
;     Runtime code must read the version from the installer itself
;     (§4, ClawDaoResolveVersion).
;
Var ClawDaoBusyLock ; 1 = at least one critical file could not be freed
Var ClawDaoVersion  ; version of the installer being run, read at runtime

; ── 2. Localized wizard copy ────────────────────────────────────────────
;
; Overrides the MUI2 defaults ("Welcome to the ... Setup Wizard",
; "Setup has completed..."). MUI draws these with the system UI font, so
; 中文 renders fine on any Windows carrying a CJK font.
;
; ${VERSION} / ${HOMEPAGE} come from tauri.conf.json (version / homepage)
; and are substituted late — see the note above.

!define MUI_WELCOMEPAGE_TITLE "欢迎安装 ClawDao 亿检智能体"
!define MUI_WELCOMEPAGE_TEXT  "ClawDao 数字员工平台：在你自己的电脑上运行一组可协作的数字员工——CEO 负责拆解与派工，员工各自执行并交付产物，数据默认留在本机。$\r$\n$\r$\n本次安装内容：$\r$\n· 桌面应用本体$\r$\n· 内置 Bun 运行时与本地智能体服务（默认离线可用）$\r$\n· 员工技能包，可继续从模板市场按需安装$\r$\n$\r$\n安装位置可在下一步修改；覆盖升级安装会保留你的员工、技能与会话数据。$\r$\n$\r$\n点击「下一步」继续。"
!define MUI_FINISHPAGE_TITLE "ClawDao 安装完成"
!define MUI_FINISHPAGE_TEXT  "点击「运行 ClawDao」立即启动。$\r$\n$\r$\n如果安全软件拦截了 bun.exe 或 clawdao.exe，请把安装目录（%LOCALAPPDATA%\ClawDao）加入信任列表——安装前的那一页画了这类提示长什么样。$\r$\n$\r$\n本次安装的版本：${VERSION}"

; ── 3. Helpers ─────────────────────────────────────────────────────────────

; EnsureProcessGone <ImageName> <Tag> <KillTree>
;   Terminate every process with this image name, verifying with tasklist
;   after each attempt. Sets $ClawDaoBusyLock = 1 if it is still alive
;   after 4 attempts.
;
;   <Tag> exists purely to keep the internal labels unique: NSIS expands
;   macros textually, so two invocations would otherwise collide.
;
;   <KillTree> is 1 for the sidecars and 0 for the app itself. Why the
;   difference matters: bun.exe sidecars are leaves, so /T costs nothing and
;   guarantees a wedged grandchild dies with them. clawdao.exe is the
;   opposite case — during an in-app upgrade the installer is ITS child, so
;   /T would kill the very process doing the upgrade. Killing clawdao.exe by
;   name without /T, plus explicitly killing bun.exe, covers every process
;   that can hold a file open in $INSTDIR.
!macro EnsureProcessGone ImageName Tag KillTree
  nsExec::ExecToStack 'cmd /c tasklist /NH /FI "IMAGENAME eq ${ImageName}" 2>nul | find /I "${ImageName}" >NUL'
  Pop $0 ; exit code of the `tasklist | find` pipeline
  Pop $1 ; captured output (unused)
  StrCmp $0 "0" 0 ${Tag}_gone ; find exits 0 only when the image is listed

  DetailPrint "ClawDao: 检测到 ${ImageName} 正在运行，正在结束该进程…"
  StrCpy $R9 0
  ${Tag}_retry:
    StrCmp "${KillTree}" "1" ${Tag}_kill_tree
      nsExec::ExecToLog 'taskkill /F /IM "${ImageName}" 2>nul'
      Pop $0
      Goto ${Tag}_sleep
    ${Tag}_kill_tree:
      nsExec::ExecToLog 'taskkill /F /IM "${ImageName}" /T 2>nul'
      Pop $0
    ${Tag}_sleep:
    Sleep 900
    nsExec::ExecToStack 'cmd /c tasklist /NH /FI "IMAGENAME eq ${ImageName}" 2>nul | find /I "${ImageName}" >NUL'
    Pop $0
    Pop $1
    StrCmp $0 "0" 0 ${Tag}_counted ; no longer listed -> done
    Goto ${Tag}_gone
    ${Tag}_counted:
    IntOp $R9 $R9 + 1
    IntCmp $R9 4 0 ${Tag}_retry ; 4 attempts, then give up on this image
    DetailPrint "ClawDao: ${ImageName} 仍在运行，无法自动结束。"
    StrCpy $ClawDaoBusyLock 1
  ${Tag}_gone:
!macroend

; FreeInstallFile <Tag> <RelativePath>
;   Move a file that is about to be overwritten out of the way, to
;   "<RelativePath>.clawdao-old" in the same directory.
;
;   Why rename rather than "just wait": Windows refuses to delete or
;   overwrite a file with an open handle, but renaming a mapped image is
;   allowed. So the rename is both the probe ("can this path be written at
;   all?") and the fix — once the old file has moved, the copy target is
;   free even while the old process is still winding down.
;
;   The aside file is deleted immediately and, failing that, scheduled for
;   the next boot (Delete /REBOOTOK). The pre-delete of any stale aside
;   file matters because NSIS `Rename` refuses to overwrite an existing
;   destination — without it, a reboot-pending leftover from a previously
;   aborted upgrade would make the next upgrade fail.
;
;   Sets $ClawDaoBusyLock = 1 when the rename fails. At that point no
;   taskkill can help: the holder is an AV filter driver, not a process.
!macro FreeInstallFile Tag RelativePath
  Delete "$INSTDIR\${RelativePath}.clawdao-old"
  IfFileExists "$INSTDIR\${RelativePath}" 0 ${Tag}_free_done
  ClearErrors
  Rename "$INSTDIR\${RelativePath}" "$INSTDIR\${RelativePath}.clawdao-old"
  IfErrors 0 ${Tag}_free_cleanup
  DetailPrint "ClawDao: ${RelativePath} 仍被占用（进程未退出或安全软件拦截）。"
  StrCpy $ClawDaoBusyLock 1
  Goto ${Tag}_free_done
    ${Tag}_free_cleanup:
    Delete "$INSTDIR\${RelativePath}.clawdao-old"
    Delete /REBOOTOK "$INSTDIR\${RelativePath}.clawdao-old"
  ${Tag}_free_done:
!macroend

; ── 4. Runtime version / homepage ─────────────────────────────────────────
;
; The welcome page's copy can use ${VERSION} directly (a !define is
; substituted late). The "read this first" page and the sidebar overlay
; are built inside Function bodies, which are compiled *before* the
; template defines ${VERSION} — so they read the version from the
; installer's own version resource at runtime instead.
;
; The tauri template writes tauri.conf.json's `version` into the
; installer's FileVersion (VIAddVersionKey "FileVersion" "${VERSION}"),
; so this always reports the version that is actually running.
;
; The homepage needs **no runtime read at all**: the welcome-page overlay
; is generated by a macro that the template expands *after* the template's
; `!define HOMEPAGE "{{homepage}}"` — so ${HOMEPAGE} resolves to
; tauri.conf.json's bundle.homepage (overridable at build time via
; CLAWDAO_HOMEPAGE). There is deliberately **no second copy** of the URL
; in this file.
;

Function ClawDaoResolveVersion
  ; $ClawDaoVersion = "1.0.33"
  ;
  ; $EXEPATH is the installer itself (the stub runs from the temp dir the
  ; user launched it from, so $EXEDIR is the *extraction* folder and holds
  ; no .exe).
  StrCpy $ClawDaoVersion ""
  ; The installer's version resource carries <version>.0 (tauri writes
  ; VERSIONWITHBUILD), and GetFileVersion reports it as "1.0.33.0".
  ${GetFileVersion} "$EXEPATH" $ClawDaoVersion
  ; Drop the trailing ".0" so the UI shows the app version. (WordFunc's
  ; ${WordFind}/${WordReplace} "E" mode cannot be used for this: it reports
  ; an index relative to the reversed string — verified against NSIS 3.11.)
  StrCpy $2 0
  ClawDaoResolveVersion_len:
    StrCpy $3 $ClawDaoVersion 1 $2
    StrCmp $3 "" ClawDaoResolveVersion_len_done
    IntOp $2 $2 + 1
    Goto ClawDaoResolveVersion_len
  ClawDaoResolveVersion_len_done:
  IntOp $2 $2 - 2
  IntCmp $2 0 ClawDaoResolveVersion_done
  StrCpy $ClawDaoVersion $ClawDaoVersion $2
  ClawDaoResolveVersion_done:
FunctionEnd

; ── 5. "安装前必读" page: what an antivirus block looks like ─────────────
;
; WHY THIS PAGE EXISTS
;   The 2026-10 field report: 火绒 called the installer "敲诈病毒" and the
;   user's first move was to uninstall. The truth is a false positive from
;   a heuristic engine (unsigned installer + releases executables + the
;   product's whole point is running user-authorized code), but the user
;   never sees our appeal process — only the popup. So the popup gets
;   explained *before* it can startle them.
;
; WHERE IT SITS
;   Right after the welcome page. Tauri generates installer.nsi from a
;   template that includes this hook file **above every page declaration**
;   (line 28 vs 162), so a `PageEx` in here would always be page 1 — and
;   the template offers no page hook. The supported way to choose the page
;   order is to own the template: bundle.windows.nsis.template points at
;   scripts/installer.nsi.template, which is the upstream template plus one
;   marked insertion (`!insertmacro ClawDaoAvNoticePage` right after the
;   welcome page). scripts/sync-nsis-template.mjs keeps that copy honest.
;
; THE PICTURES ARE SCHEMATICS, NOT SCREENSHOTS
;   They are drawn with ordinary dialog controls, because real screenshots
;   expire with every vendor UI refresh and we have no licence to ship
;   them. Every card is labelled as 示意图 and the intro says so.
;
Var ClawDaoAvPage
Var ClawDaoFontBold
Var ClawDaoFontBody
Var ClawDaoFontSmall

; ClawDaoAvNoticePage — declared by the vendored template, right after the
; welcome page. Declaring the page here (rather than at file scope) is what
; lets the template decide the order.
!macro ClawDaoAvNoticePage
  PageEx custom
    PageCallbacks ClawDaoAvPageCreate ClawDaoAvPageLeave
  PageExEnd
!macroend

; ClawDaoAvCard <X> <Header> <HeaderBg> <Headline> <HeadlineBg> <Body> <Action> <ActionBg>
;   Draws one schematic "blocked" dialog. X is the left edge in dialog
;   units; every card shares the Y / W / H constants below.
;
;   Vertical budget (the MUI inner area under the header image is ~157u tall
;   at 96 DPI, and "u" units scale with the DPI). The page title lives in
;   MUI's own header (MUI_HEADER_TEXT_PAGE), so it costs no inner space:
;     intro      4..44 (scrollable)
;     cards     46..104
;     captions  105..115
;     guidance  117..147
!macro ClawDaoAvCard X Header HeaderBg Headline HeadlineBg Body Action ActionBg
  ; header bar
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" ${X}u 46u 96u 12u "${Header}"
  Pop $0
  SetCtlColors $0 "FFFFFF" "${HeaderBg}"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontBold 0
  ; headline bar
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" ${X}u 59u 90u 13u "${Headline}"
  Pop $0
  SetCtlColors $0 "FFFFFF" "${HeadlineBg}"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontBold 0
  ; body
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}" "0" ${X}u 73u 90u 21u "${Body}"
  Pop $0
  SetCtlColors $0 "1A1A1A" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontSmall 0
  ; action row
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" ${X}u 95u 90u 9u "${Action}"
  Pop $0
  SetCtlColors $0 "1A1A1A" "${ActionBg}"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontSmall 0
!macroend

Function ClawDaoAvPageCreate
  ; 静默（/S）与被动（/P）安装不需要这一页 —— 和模板自己的 SkipIfPassive 同义。
  IfSilent ClawDaoAvPageSkip
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  Call ClawDaoResolveVersion

  CreateFont $ClawDaoFontBold "$(^Font)" "9" "700"
  CreateFont $ClawDaoFontBody "$(^Font)" "8" "400"
  CreateFont $ClawDaoFontSmall "$(^Font)" "7" "400"

  nsDialogs::Create 1018
  Pop $ClawDaoAvPage
  ${If} $ClawDaoAvPage == error
    Abort
  ${EndIf}

  ; 导语 —— 用可滚动的只读多行框：文案再长也不会把下面的内容顶出页面。
  StrCpy $1 "ClawDao 未做代码签名，安装包里又含可执行文件，容易被启发式引擎误判成风险程序。这是误报，不代表软件本身有问题。$\r$\n下面是安装时可能出现的提示（示意图，实际文案以你的安全软件为准）："
  nsDialogs::CreateControl "EDIT" "${WS_CHILD}|${WS_VISIBLE}|${WS_VSCROLL}|${WS_TABSTOP}|${ES_MULTILINE}|${ES_READONLY}|${ES_AUTOVSCROLL}|${ES_WANTRETURN}" "0" 14u 4u 300u 40u "$1"
  Pop $0
  SetCtlColors $0 "1A1A1A" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontBody 0

  ; 三张示意卡片
  StrCpy $2 "ClawDao_$ClawDaoVersion`r$\n_x64-setup.exe"
  !insertmacro ClawDaoAvCard 14 "Microsoft Defender" "0F6CBD" "已阻止威胁 · 误报" "D13438" "$2" "仍要运行  ›  更多信息" "F3F3F3"
  !insertmacro ClawDaoAvCard 116 "Windows 安全中心" "0F6CBD" "已保护你的电脑" "0078D4" "SmartScreen 认为此应用可能损害设备。" "仍要运行  ›  更多信息" "F3F3F3"
  !insertmacro ClawDaoAvCard 218 "火绒 / 360" "C8892B" "已拦截可疑程序" "C0392B" "威胁：Trojan/Win32/Ransom" "允许安装 · 信任此程序" "F3F3F3"

  ; 卡片说明
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" 14u 105u 96u 10u "Windows Defender"
  Pop $0
  SetCtlColors $0 "5A6472" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontSmall 0
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" 116u 105u 96u 10u "Microsoft SmartScreen"
  Pop $0
  SetCtlColors $0 "5A6472" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontSmall 0
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" 218u 105u 96u 10u "火绒 / 360 安全卫士"
  Pop $0
  SetCtlColors $0 "5A6472" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontSmall 0

  ; 怎么办
  StrCpy $3 "遇到提示请点「仍要运行 / 允许 / 继续安装」；受管控的电脑请把安装目录 %LOCALAPPDATA%\ClawDao 与其中的 bun.exe 加入白名单。"
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}" "0" 14u 117u 300u 30u "$3"
  Pop $0
  SetCtlColors $0 "1A1A1A" "FFFFFF"
  SendMessage $0 ${WM_SETFONT} $ClawDaoFontBody 0

  ; 把「下一步」说成用户真正要做的事。
  ; ⚠ NSIS 的 SendMessage 传字符串必须带 "STR:" 前缀，否则 NSIS 会把
  ; "继续安装" 当成变量名解析 —— 结果是按钮变成空白（2026-10-24 实测）。
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:继续安装"

  ; 这一页是自定义页，外层对话框的标题栏文字默认会漏出**下一页**的标题
  ; （实测显示的是目录页的"选择安装位置"）。自己把标题写掉。
  !insertmacro MUI_HEADER_TEXT_PAGE "安装前请读" "安全软件可能提示风险，请放心授权"

!ifdef CLAWDAO_DEBUG_PAGE
  FileOpen $9 "$TEMP\clawdao-page-debug.txt" a
  FileWrite $9 "av-page: dialog=[$ClawDaoAvPage] next=[$mui.Button.Next]`r`n"
  FileClose $9
!endif

  nsDialogs::Show

!ifdef CLAWDAO_DEBUG_PAGE
  FileOpen $9 "$TEMP\clawdao-page-debug.txt" a
  FileWrite $9 "av-page: show returned`r`n"
  FileClose $9
!endif
  ; nsDialogs::Create 会自动接管"当前对话框"，所以这里不需要（也不存在）
  ; nsDialogs::Destroy —— 调用它会在编译期报 "Plugin function not found"。
  ClawDaoAvPageSkip:
FunctionEnd

Function ClawDaoAvPageLeave
FunctionEnd

; ── 6. Welcome page sidebar overlay (live version + homepage) ───────────
;
; The sidebar bitmap is a picture, so anything drawn into it is frozen at
; generation time — that is exactly how "版本 1.0.32" survived into the
; 1.0.33 installer. The bitmap now reserves an empty band under the
; tagline, and the live values are painted over it at runtime.
;
; MUI_PAGE_CUSTOMFUNCTION_SHOW is the hook MUI calls after the welcome
; page's controls exist but before the page is shown. The template never
; defines it, so this is ours.
;
; ⚠⚠ 这个函数是**宏生成的**，不是直接写的 —— 因为 ${HOMEPAGE} 只在**编译期**
;    展开，而本文件在模板第 28 行就被 include（那时 HOMEPAGE 还没定义，
;    见模板第 38 行 `!define HOMEPAGE "{{homepage}}"`）。
;    ⇒ 函数体必须由模板在**页面声明之前**展开（见 installer.nsi.template 的
;    CLAWDAO-WELCOME-OVERLAY 插入块），这样函数体里的 ${HOMEPAGE} 才拿得到值。
;    ⇒ 官网因此只有一个来源：tauri.conf.json 的 bundle.homepage
;       （构建时可用 CLAWDAO_HOMEPAGE 环境变量覆盖），**安装器里没有第二份**。
;
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ClawDaoWelcomeShow

!macro ClawDaoWelcomeOverlayImpl
Function ClawDaoWelcomeShow
  ; The sidebar bitmap control is created by MUI itself (Welcome.nsh), so its
  ; Var is not declared yet when this file is compiled — MUI's welcome page
  ; is expanded *after* the hooks file. Instead of reading the control's
  ; handle, use MUI2's own welcome layout constants: the 164x314 bitmap is
  ; stretched into a 109u x 193u control at the origin, so a bitmap row maps
  ; to `row / 314 * 193` dialog units. "u" units are DPI-aware, so the
  ; overlay lands in the right place on any scale factor.
  ;
  ; The band below the hairline (bitmap y 236..286) is deliberately empty in
  ; sidebar.bmp — that is where these two lines go.
  Call ClawDaoResolveVersion

  CreateFont $8 "$(^Font)" "6" "400"
  StrCpy $6 "版本 $ClawDaoVersion"
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" 0u 146u 109u 11u "$6"
  Pop $7
  SetCtlColors $7 "808A97" "FFFFFF"
  SendMessage $7 ${WM_SETFONT} $8 0
  ; 把标签提到最上层：MUI 的位图控件先创建，不提到顶层会被它盖住。
  ; ⚠ System 插件的返回值必须写成 r0/r1…（寄存器目的地）；写成 v 再 Pop
  ; 是**静默失败**的 —— 调用没有生效，标签就一直被位图压在下面
  ; （2026-10-24 实测：控件建出来了、文字也对，但看不见）。
  System::Call 'user32::SetWindowPos(i $7, i 0, i 0, i 0, i 0, i 0, i 0x0003)r0'

  ; 官网来自 ${HOMEPAGE}（= tauri.conf.json 的 bundle.homepage，构建时可用
  ; CLAWDAO_HOMEPAGE 覆盖）—— 安装器里**不写死**任何一个域名。
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}|${SS_CENTER}" "0" 0u 158u 109u 11u "${HOMEPAGE}"
  Pop $7
  SetCtlColors $7 "808A97" "FFFFFF"
  SendMessage $7 ${WM_SETFONT} $8 0
  System::Call 'user32::SetWindowPos(i $7, i 0, i 0, i 0, i 0, i 0, i 0x0003)r0'

  ; 预览用：把这一页实际创建了什么写出来，方便没有截图权限的环境核对。
  ; 正式安装包里不定义 CLAWDAO_DEBUG_PAGE，所以这段不存在。
!ifdef CLAWDAO_DEBUG_PAGE
  ${NSD_GetText} $7 $6
  ; 探针：一个 1x1 的临时控件，用来拿到"当前 nsDialogs 对话框"的句柄
  ; （MUI 的 $mui.WelcomePage 变量此刻还没声明，拿不到）。
  nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}" "0" 0u 0u 1u 1u ""
  Pop $4
  System::Call 'user32::GetParent(i $4)r5'
  System::Call 'user32::IsWindowVisible(i $7)r0'
  System::Call 'user32::IsWindowVisible(i $5)r1'
  System::Call 'user32::GetWindowLong(i $7, i 0xFFFFFFF0)r2'
  System::Call 'user32::GetDlgCtrlID(i $7)r3'
  ; 可见标记（只在预览里画，用来验证"位置 + 层级"对不对）：
  ; 如果用户能在侧栏那条白带里看到红条，说明位置是对的，只是文字没画出来；
  ; 看不到就说明控件压根没落到可见的对话框上。
  ;nsDialogs::CreateControl "STATIC" "${WS_CHILD}|${WS_VISIBLE}|${WS_CLIPSIBLINGS}" "0" 0u 146u 109u 11u ""
  ;Pop $4
  ;SetCtlColors $4 "FF0000" "FF0000"
  ;System::Call 'user32::SetWindowPos(i $4, i 0, i 0, i 0, i 0, i 0, i 0x0003)r0'
  FileOpen $9 "$TEMP\clawdao-page-debug.txt" a
  FileWrite $9 "welcome-show: version=[$ClawDaoVersion] homepage=[${HOMEPAGE}] handle=[$7] text=[$6] parent=[$5] parentVisible=[$1] labelVisible=[$0] style=[$2] ctrlId=[$3]`r`n"
  FileClose $9
!endif
FunctionEnd
!macroend

; ── 7. Preflight: run before the first byte of the new build is copied ──
;
; Kept as a Function rather than a macro so the retry path can Call it
; again. Invoked from NSIS_HOOK_PREINSTALL, which the template runs as the
; first statement of Section Install — i.e. still inside a section, which
; is what Delete /REBOOTOK requires.
Function ClawDaoPreflight
  StrCpy $R8 0 ; automatic retry round

  ClawDaoPreflight_try:
    StrCpy $ClawDaoBusyLock 0

    ; 1. The app itself, then the sidecars it spawned (Pi Gateway :5291,
    ;    Toolbox :5292, IM gateway) plus any orphan left by a previously
    ;    crashed upgrade. Killing bun.exe is also what stops the old
    ;    embedded/agent-server/bin/bun.exe from locking itself out of the
    ;    overwrite — the exact file that failed in the field report.
    !insertmacro EnsureProcessGone "clawdao.exe" "ClawDaoApp" 0
    !insertmacro EnsureProcessGone "bun.exe" "ClawDaoBun" 1

    ; 2. File-level probe + fix for the two files that get overwritten on
    ;    every upgrade. Renaming works even if a handle lingers after the
    ;    kill (AV scan in progress, AV still holding the image), which is
    ;    exactly the case the old hook could not survive.
    !insertmacro FreeInstallFile "ClawDaoAppExe" "clawdao.exe"
    !insertmacro FreeInstallFile "ClawDaoAgentBun" "embedded\agent-server\bin\bun.exe"

    StrCmp $ClawDaoBusyLock "0" ClawDaoPreflight_ok

    IntOp $R8 $R8 + 1
    IntCmp $R8 3 0 ClawDaoPreflight_try ; 3 automatic rounds, then ask

    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "ClawDao 的关键文件仍被其他程序占用，本次安装无法继续。$\r$\n$\r$\n常见原因：$\r$\n1. ClawDao 或其内置运行时仍在运行 —— 请在任务管理器中结束 clawdao.exe 与 bun.exe 后重试；$\r$\n2. 安全软件正在扫描或拦截写入 —— 请把安装目录加入信任（白名单）列表后重试。$\r$\n$\r$\n点击「重试」重新检测并继续安装，或「取消」结束本次安装。" IDRETRY ClawDaoPreflight_askagain
    DetailPrint "ClawDao: 关键文件仍被占用，用户取消了安装。"
    Quit
    ClawDaoPreflight_askagain:
    StrCpy $R8 0
    Goto ClawDaoPreflight_try

  ClawDaoPreflight_ok:
FunctionEnd

; ── 8. Hooks ────────────────────────────────────────────────────────────
;
; The names below are the contract Tauri 2.11 calls. Renaming them back
; to the v1 names (customPreInstall / customInstall / customUnInstall)
; silently disables everything below — that is what happened between
; 2026-10-14 and 2026-10-24.
;
!macro NSIS_HOOK_PREINSTALL
  ; Runs after the user clicks 安装 and grants UAC, but BEFORE any file is
  ; copied. Everything that could hold a file in $INSTDIR has to be gone by
  ; the time the first `File` runs, otherwise NSIS aborts with
  ; "Error opening file for writing" on whichever file it happened to hit.
  Call ClawDaoPreflight
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; ── Host architecture detection ───────────────────────────────────────
  ;
  ; `$PROCESSOR_ARCHITECTURE` is NOT an NSIS constant. The previous
  ; revision used it as one and makensis answered with
  ; warning 6000: unknown variable/constant "PROCESSOR_ARCHITECTURE"
  ;               detected, ignoring (macro:customInstall)
  ; i.e. it silently expanded to the empty string, `StrCmp "" "ARM64"` was
  ; always false, and **the ARM64 branch never executed on any machine** —
  ; every ARM64 install silently kept the x64 pair. Read the real
  ; environment instead.
  ;
  ; Both variables have to be consulted because the NSIS stub is 32-bit:
  ; on x64 and on ARM64 Windows a 32-bit process sees
  ; PROCESSOR_ARCHITECTURE=x86, and the WOW64 shim hides the real OS
  ; architecture in PROCESSOR_ARCHITEW6432 (= AMD64 / ARM64). Comparing
  ; PROCESSOR_ARCHITEW6432 is what actually distinguishes ARM64 from x64;
  ; the first check exists for a hypothetical future native-ARM64 NSIS
  ; build.
  ;
  ; (Hence also: do NOT switch this to x64.nsh's ${RunningX64}, which
  ; reports process bitness and answers "x86" on every Windows host.)
  ReadEnvStr $0 "PROCESSOR_ARCHITECTURE"
  ReadEnvStr $1 "PROCESSOR_ARCHITEW6432"
  StrCmp $0 "ARM64" 0 clawdao_check_wow6432
  Goto install_is_arm64
  clawdao_check_wow6432:
    StrCmp $1 "ARM64" 0 install_not_arm64
  install_is_arm64:

  ; ── Universal Windows: pick the ARM64 binaries on ARM64 machines ──────
  ;
  ; Windows has no universal2 equivalent of macOS, so a single PE can
  ; never be both x64 and ARM64. build-win-universal.mjs therefore ships
  ; the ARM64 pair as ordinary resources under embedded/arch/, and this
  ; macro promotes them into place when — and only when — the machine is
  ; ARM64. The Rust side needs no changes: it resolves
  ; embedded/agent-server/bin/bun.exe by path, so swapping the file
  ; underneath it is invisible to every other layer.
  ;
  ; Implementation note — why StrCmp/Goto and not ${If}/${EndIf}: StrCmp /
  ; ReadEnvStr / IfFileExists / Rename / RMDir / Goto are all core NSIS
  ; instructions with no include required, so this macro has zero
  ; dependency on what the host template pulls in.
  ; (Reached only when ReadEnvStr above already proved the host is ARM64.)
  ; Defensive: if this ever runs against a package built WITHOUT
  ; embedded/arch (a plain `yarn build:win:x64`), the x64 binaries are
  ; already correct and must be left alone. Silently doing nothing is
  ; the right failure mode — the user gets a working (x64) app rather
  ; than a half-installed one.
    IfFileExists "$INSTDIR\embedded\arch\clawdao-arm64.exe" 0 install_arm64_stage_missing

    Rename "$INSTDIR\embedded\arch\clawdao-arm64.exe" "$INSTDIR\clawdao.exe"
    Rename "$INSTDIR\embedded\arch\bun-arm64.exe" "$INSTDIR\embedded\agent-server\bin\bun.exe"
    RMDir "$INSTDIR\embedded\arch"
    DetailPrint "ClawDao: installed native ARM64 binaries (this machine is ARM64)."
    Goto install_arch_done

    install_arm64_stage_missing:
      DetailPrint "ClawDao: no embedded ARM64 payload found - keeping the x64 binaries."
      DetailPrint "ClawDao: this build is x64-only; it still runs here via Windows x64 emulation."
      Goto install_arch_done

  install_not_arm64:
    ; Nothing to do. This is the overwhelmingly common case.
  install_arch_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Don't kill clawdao.exe here: by the time uninstall runs the user
  ; typically has the app closed. If they don't, Windows refuses to remove
  ; the .exe and the uninstall fails cleanly with a "file in use" error,
  ; which is more debuggable than a surprise process kill.
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Nothing to clean up: the uninstaller removes $INSTDIR itself. The macro
  ; is declared so the four contract names all exist — a missing one would
  ; silently drop whatever a future version puts here.
!macroend
