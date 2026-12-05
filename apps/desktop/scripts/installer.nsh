!include "LogicLib.nsh"
!include "${__FILEDIR__}\restart-banner.nsh"
!include "FileFunc.nsh"
!define INSTALLER_SOURCE_DIR "${__FILEDIR__}\..\installer"
!define /ifndef INSTALLER_BUILD_DIR "${__FILEDIR__}\..\.desktop-build\targets\win-x64\installer-ui"

ManifestDPIAware true
!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT InstallerGuiInit
!endif
!ifdef BUILD_UNINSTALLER
  ; 卸载器与安装器同版式(2026-11-15 统一):GUI 初始化走同一原生窗口框架。
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.UnGuiInit
!endif

!macro customHeader
  !define /ifndef INSTALLER_STRINGS_FILE "${INSTALLER_BUILD_DIR}\strings.nsh"
  !include "${INSTALLER_STRINGS_FILE}"
  !ifdef BUILD_UNINSTALLER
    BrandingText " "
    SetFont "Segoe UI" 9
    !ifdef LANG_SIMPCHINESE
      SetFont /LANG=${LANG_SIMPCHINESE} "Microsoft YaHei UI" 9
    !endif
    !include "${INSTALLER_SOURCE_DIR}\uninstall.nsh"
    !include "${INSTALLER_SOURCE_DIR}\theme.nsh"
    !include "${INSTALLER_SOURCE_DIR}\uninstall-pages.nsh"
  !endif
  !ifndef BUILD_UNINSTALLER
    !include "${INSTALLER_SOURCE_DIR}\theme.nsh"
    !include "${INSTALLER_SOURCE_DIR}\pages.nsh"
    !include "${INSTALLER_SOURCE_DIR}\lifecycle.nsh"
    Function InstallerCheckAppRunning
      !insertmacro customCheckAppRunning
    FunctionEnd
  !endif
!macroend

!macro customInit
  ${If} ${isForAllUsers}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_PER_USER)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_PER_USER)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  !insertmacro setInstallModePerUser
  StrCpy $hasPerMachineInstallation 0
  StrCpy $hasPerUserInstallation 1
  StrCpy $InstallerPath $INSTDIR
  ; Default destination for a FRESH install with no explicit /D: the first
  ; fixed drive that is not the system drive (users keep their system volume
  ; clean); fall back to the engine's per-user default when only the system
  ; drive exists. Upgrades keep the registered directory and /D keeps the
  ; user's explicit choice — the scan must never override either (a /S /D
  ; install previously landed on the scanned drive instead, 2026-11-20).
  ; NSIS has no chr(), so the letters come from a literal table walked by
  ; offset — the previous IntOp loop built "68:\"-style paths from the letter
  ; code and never matched a real drive, silently leaving the per-user C:
  ; default in place (2026-11-20 user report).
  !insertmacro GetDParameter $R0
  ${If} $R0 == ""
  ${AndIf} $perUserInstallationFolder == ""
    StrCpy $0 $WINDIR 3
    StrCpy $1 "DEFGHIJKLMNOPQRSTUVWXYZ"
    StrCpy $2 0 ; offset into the letter table
    ${Do}
      StrCpy $3 $1 1 $2
      ${If} $3 == ""
        ${ExitDo}
      ${EndIf}
      StrCpy $4 "$3:\"
      System::Call 'kernel32::GetDriveTypeW(w "$4") i.r5'
      ${If} $5 == 3
      ${AndIf} $4 != $0
        StrCpy $InstallerPath "$4${PRODUCT_FILENAME}"
        ${ExitDo}
      ${EndIf}
      IntOp $2 $2 + 1
    ${Loop}
  ${EndIf}
  StrCpy $InstallerTheme "auto"
  ${GetParameters} $0
  ${GetOptions} $0 "/THEME=" $1
  ${IfNot} ${Errors}
    ${If} $1 == "light"
    ${OrIf} $1 == "dark"
    ${OrIf} $1 == "auto"
      StrCpy $InstallerTheme $1
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_THEME_ERROR)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
  Call InstallerResolveTheme
  InitPluginsDir
  File "/oname=$PLUGINSDIR\window-frame.dll" "${INSTALLER_BUILD_DIR}\window-frame.dll"
  ; 运行时语言决定界面字体:日文用 Yu Gothic UI,其余用 Microsoft YaHei UI(品牌名恒为中文)。
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerSetUiLanguage(i $LANGUAGE) ?c'
  ; 浏览器选择的父目录会自动追加产品目录,与默认路径同为「<父目录>\<产品名>」形态。
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerSetProductFolder(w "${PRODUCT_FILENAME}") ?c'
  ${If} ${Silent}
  ${AndIf} ${isUpdated}
  ${AndIf} ${isForceRun}
    !insertmacro ShowRestartBanner
  ${EndIf}
  Call InstallerCheckAppRunning
  ${If} ${Silent}
    Call InstallerPreflight
    ${If} $InstallerError != ""
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstallMode
  ; Preserve the directory selected on the custom welcome page.
  StrCpy $installMode CurrentUser
  SetShellVarContext current
  Abort
!macroend

!macro customWelcomePage
  Page custom InstallerWelcome InstallerWelcomeLeave
!macroend

!macro customUnInstall
  ; 卸载段运行在 NSIS 的工作线程上(窗口操作绑定属主线程,不能在这里建窗)。
  ; un.UnProgressShow 只发出 UnProgressGo 信号;欢迎覆盖层的定时器在 UI 线程
  ; 完成到品牌进度页的交接(参数已在 GUIINIT 预备)。静默卸载无页面,零 UI。
  ; 数据清理逻辑原样保留;阶段文案由 DLL 时间模拟自然推进。
  ${IfNot} ${Silent}
    Call un.UnProgressShow
  ${EndIf}
  Call un.CleanData
  ; The CLI command state (user PATH entry + ownership registry keys) references
  ; the directory being removed; clear it in every mode, keep-data or not. The
  ; worker's ownership key moved to Software\Frondova\Command, and the uninstall
  ; also retires the pre-rename Software\DeepSeekHarness\Command from old builds.
  System::Call '$PLUGINSDIR\window-frame.dll::UninstallCleanCommandState(w "$INSTDIR") ?c'
  ; The branded INSTFILES page hides the stock buttons, so the completed page
  ; waits for a Next click that can never happen. electron-builder offers no
  ; section-end hook: customUnInstall expands BEFORE the template deletes the
  ; files, so success is authorized here, early in the section. This stays
  ; safe only while the remaining steps (RMDir, registry, shortcuts) never
  ; pump messages - the overlay's timer cannot dispatch its IDOK until NSIS
  ; resumes pumping after the section. If a pumping step (Sleep, DetailPrint,
  ; MessageBox) is ever added to this section, revisit this timing.
  ${IfNot} ${Silent}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Succeeded", p 1)'
  ${EndIf}
!macroend

; 卸载器品牌版式(2026-11-15 统一):主题解析、位图解包与三个自定义页面钩子;
; 页面实现在 installer/uninstall-pages.nsh,数据清理仍在 customUnInstall。
!macro customUnInit
  StrCpy $InstallerTheme "auto"
  ${GetParameters} $0
  ${GetOptions} $0 "/THEME=" $1
  ${IfNot} ${Errors}
    ${If} $1 == "light"
    ${OrIf} $1 == "dark"
    ${OrIf} $1 == "auto"
      StrCpy $InstallerTheme $1
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_THEME_ERROR)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
  Call un.UnResolveTheme
  ; 窗口框架 DLL 必须在 GUIINIT(首页)前就位: assisted 非静默卸载的
  ; checkAppRunning 在 section 内才运行,晚于首页呈现。静默路径下
  ; checkAppRunning 已在 un.onInit 提取并加载(文件锁定),重复 File 写锁失败
  ; 会卡死——因此两处提取点都由 FileExists 守卫,全流程恰好提取一次。
  ${IfNot} ${FileExists} "$PLUGINSDIR\window-frame.dll"
    InitPluginsDir
    File "/oname=$PLUGINSDIR\window-frame.dll" "${INSTALLER_BUILD_DIR}\window-frame.dll"
  ${EndIf}
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerSetUiLanguage(i $LANGUAGE) ?c'
!macroend

!macro customUnWelcomePage
  UninstPage custom un.UnWelcomeCreate un.UnWelcomeLeave
  ; 注意:不要在这里定义 MUI_PAGE_CUSTOMFUNCTION_SHOW 供 INSTFILES 使用——
  ; 模板页序是 customUnWelcomePage → PAGE_INSTALL_MODE → MUI_UNPAGE_INSTFILES,
  ; 该 define 会被 PAGE_INSTALL_MODE 消费(multiUserUi.nsh 的 PRE 函数内插
  ; MUI_PAGE_FUNCTION_CUSTOM SHOW),而其 PRE 在调用点之前已 Abort,钩子永不
  ; 执行(2026-11-18 实机复现)。进度覆盖层改由 customUnInstall 顶部接管。
!macroend

!macro customUninstallPage
  UninstPage custom un.UnFinishCreate un.UnFinishLeave
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_PRE InstallerBeforeInstall
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW InstallerProgressShow
!macroend

!macro customFinishPage
  Page custom InstallerFinish InstallerFinishLeave
!macroend

; Installation work publishes stage changes without disturbing the NSIS caller.
!macro InstallerPublishStage Stage
  ; Extraction owns the stack and error flag across these callbacks.
  Push $0
  StrCpy $0 0
  ${If} ${Errors}
    StrCpy $0 1
  ${EndIf}
  System::Store /NOUNLOAD "S"
  System::Call /NOUNLOAD 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Stage", p ${Stage})'
  System::Store "L"
  ${If} $0 == 1
    SetErrors
  ${Else}
    ClearErrors
  ${EndIf}
  Pop $0
!macroend

!macro customInstallerExtract Archive
  !insertmacro InstallerPublishStage 1
  System::Store /NOUNLOAD "S"
  System::Call /NOUNLOAD '$PLUGINSDIR\window-frame.dll::InstallerExtract(p $HWNDPARENT, w "$PLUGINSDIR\dsh-7za.exe", w "${Archive}", w "$INSTDIR", w "$PLUGINSDIR\extract.log") i.s ?c'
  System::Store "L"
  Pop $R0
  ; The failure report owns 7-Zip's UTF-8 output; the details view only needs the result code.
  StrCpy $R1 "$R0"
!macroend

; The report outlives $PLUGINSDIR so a user can send it; silent installs keep only the file. The updater cache
; directory is never an installation target and leaves with the application on uninstall.
; The directory smoke fixture predefines DSH_INSTALLER_LOG_DIR to keep reports inside its scratch tree.
!ifndef DSH_INSTALLER_LOG_DIR
  !define DSH_INSTALLER_LOG_DIR "$LOCALAPPDATA\${DSH_UPDATER_CACHE_NAME}\installer-logs"
!endif

!macro customInstallerExtractFailed Archive
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ; GetTime yields zero-padded day, month, year, weekday, hour, minute, second.
  ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  StrCpy $0 "${DSH_INSTALLER_LOG_DIR}\extract-failure-$2$1$0-$4$5$6.log"
  StrCpy $1 1
  ${If} ${Silent}
    StrCpy $1 0
  ${EndIf}
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerReportExtractFailure(p $HWNDPARENT, i R0, w "${Archive}", w "$dshNewDirectory", w "$PLUGINSDIR\extract.log", w r0, i r1, w "$(^SetupCaption)", w "$(INSTALLER_EXTRACT_FAILED)", w "$(INSTALLER_EXTRACT_HINT)", w "$(INSTALLER_EXTRACT_COPY)", w "$(INSTALLER_EXTRACT_EXPAND)", w "$(INSTALLER_EXTRACT_COLLAPSE)", w "$(INSTALLER_EXTRACT_SAVED)", w "$(INSTALLER_EXTRACT_UNSAVED)", w "$(INSTALLER_EXTRACT_COPIED)") i.r2 ?c'
  ${If} $2 == 1
    DetailPrint $0
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    ; un.onInit(非静默 assisted)不经过此处,customUnInit 才是首次提取点;静默卸载
    ; 的 onInit 先行走到这里。两处都必须只提取一次:InstallerSetUiLanguage 会把
    ; DLL 载入进程(文件锁定),重复 File 会在 NSIS 的「Error opening file for
    ; writing」Abort/Retry/Ignore 框上永久卡死(2026-11-18 实机复现)。
    ${IfNot} ${FileExists} "$PLUGINSDIR\window-frame.dll"
      InitPluginsDir
      File "/oname=$PLUGINSDIR\window-frame.dll" "${INSTALLER_BUILD_DIR}\window-frame.dll"
    ${EndIf}
  !endif
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerFindProcess(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}") i.R0 ?c'
  ${If} $R0 == 0
    ${If} ${isUpdated}
      StrCpy $R1 0
      ${DoWhile} $R0 == 0
        Sleep 250
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerFindProcess(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}") i.R0 ?c'
        IntOp $R1 $R1 + 1
        ${If} $R1 >= 40
          ${ExitDo}
        ${EndIf}
      ${Loop}
    ${EndIf}
    ${If} $R0 == 0
      MessageBox MB_OK|MB_ICONINFORMATION "$(INSTALLER_RUNNING)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
  ${If} $R0 < 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_UI_ERROR)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customInstallerDirectoryFailed
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  StrCpy $0 "$dshDirectoryLogDirectory\directory-failure-$2$1$0-$4$5$6.log"
  StrCpy $1 1
  ${If} ${Silent}
    StrCpy $1 0
  ${EndIf}
  StrCpy $3 "$(INSTALLER_DIRECTORY_HINT)"
  ${If} $dshRestoreError != 0
    StrCpy $3 "$(INSTALLER_DIRECTORY_RESTORE_HINT)"
  ${EndIf}
  System::Call '$PLUGINSDIR\window-frame.dll::InstallerReportDirectoryFailure(p $HWNDPARENT, i $dshDirectoryError, w "$dshDirectorySource", w "$dshDirectoryDestination", i $dshRestoreError, w "$dshOldDirectory", w "$PLUGINSDIR\directory-operations.log", w r0, i r1, w "$(^SetupCaption)", w "$(INSTALLER_DIRECTORY_FAILED)", w r3, w "$(INSTALLER_EXTRACT_COPY)", w "$(INSTALLER_EXTRACT_EXPAND)", w "$(INSTALLER_EXTRACT_COLLAPSE)", w "$(INSTALLER_EXTRACT_SAVED)", w "$(INSTALLER_EXTRACT_UNSAVED)", w "$(INSTALLER_EXTRACT_COPIED)") i.r2 ?c'
  ${If} $2 == 1
    DetailPrint $0
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!ifndef BUILD_UNINSTALLER
  !include "${__FILEDIR__}\installer-directories.nsh"
!endif

; Harden the product install tree: the owner (the installing user), SYSTEM and
; Administrators keep full control; inherited Authenticated Users write access is
; removed so another local account cannot replace the signed/unsigned payload or
; app-update.yml (local update poisoning). Owner rights use the SID form so no
; localized group name or domain username resolution is involved.
;
; Only the root receives explicit ACEs. /T + /inheritance:r writes a protected,
; empty DACL on every file (icacls drops (OI)(CI) ACEs for files), which locks
; the installing user out of app.asar and the executables. Children must inherit.
!macro dshHardenInstallDirectory
  Push $1
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /inheritance:r /grant:r "*S-1-3-4:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"'
  Pop $1
  ${If} $1 != 0
    DetailPrint "Directory ACL hardening failed ($1)"
    Call dshRollbackDirectories
    SetErrorLevel 2
    Quit
  ${EndIf}
  Pop $1
!macroend

!macro customInstall
  Push $0
  StrCpy $0 0
  ${If} ${Errors}
    StrCpy $0 1
  ${EndIf}
  !insertmacro InstallerPublishStage 4
  !insertmacro dshFinishDirectories
  !insertmacro dshHardenInstallDirectory
  ; URL protocol must exist before the first app launch: the runtime registers it
  ; too, but double-clicking a frondova: link on a fresh install otherwise has
  ; no handler until the app has been opened once. Uninstaller removes the key.
  WriteRegStr SHELL_CONTEXT "Software\Classes\frondova" "" "URL:frondova"
  WriteRegStr SHELL_CONTEXT "Software\Classes\frondova" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\frondova\shell\open\command" "" '"$INSTDIR\Frondova.exe" "%1"'
  ${If} $RestartStatusJob != ""
  ${AndIf} $RestartStatusJob != 0
    System::Call 'kernel32::CloseHandle(p $RestartStatusJob)'
    StrCpy $RestartStatusJob 0
  ${EndIf}
  ; Standard uninstall-entry metadata read by inventory tools; the upstream template records it only under its private key.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
  ${If} $0 == 1
    SetErrors
  ${Else}
    ClearErrors
  ${EndIf}
  ; The branded INSTFILES page hides the stock buttons and the custom finish
  ; page replaces MUI_PAGE_FINISH, so NSIS's completed-page handling waits for
  ; a Next click that can never happen. Authorize success here (the section
  ; end); the progress overlay's timer delivers the page transition and
  ; retries until the branded finish page acknowledges it.
  ${IfNot} ${Silent}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Succeeded", p 1)'
  ${EndIf}
  Pop $0
!macroend
