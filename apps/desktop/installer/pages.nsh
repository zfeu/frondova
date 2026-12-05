; Native welcome and finish pages for the electron-builder installer.
!ifndef FRONDOVA_INSTALLER_UI
!define FRONDOVA_INSTALLER_UI

Var InstallerDialog
Var InstallerPhase
Var InstallerDpi
Var InstallerOverlay
Var InstallerEdit
Var InstallerStatus
Var InstallerField
Var InstallerRunApp
!include "${__FILEDIR__}\path.nsh"

; 2026-11-16 版式统一:欢迎/完成页的视觉全部交由 window-frame.dll 原生覆盖层
; (矢量蕨标任意 DPI 锐利、自绘按钮不受 NSIS 擦除影响,与进度页同架构)。
; 本页只保留隐藏状态控件——编辑框镜像 $InstallerPath、状态 Static 承载校验文案;
; DLL 以 editMirror/statusMirror 句柄读写它们。

Function InstallerCreate
    nsDialogs::Create 1018
    Pop $InstallerDialog
    ${If} $InstallerDialog == error
        Abort
    ${EndIf}
    ${NSD_CreateText} 0 0 0 0 "$InstallerPath"
    Pop $InstallerEdit
    SendMessage $InstallerEdit ${EM_SETLIMITTEXT} 180 0
    StrCpy $InstallerField "$InstallerPath"
    ${NSD_CreateLabel} 0 0 0 0 ""
    Pop $InstallerStatus
    !insertmacro InstallerControlColors $InstallerStatus
    ; 品牌欢迎页:原生覆盖层(矢量蕨标+安装位置行+通栏主按钮+校验状态)。
    StrCpy $1 0
    ${If} $InstallerTheme == "dark"
        StrCpy $1 1
    ${EndIf}
    ; 'u' is not a System plugin parameter type: every u-marshalled argument arrives as 0
    ; (file-log-proven 2026-11-17); DPI and ARGB colors pass bit-exact through 'i'.
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerShowWelcome(p $HWNDPARENT, p $InstallerEdit, p $InstallerStatus, i $1, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$(INSTALLER_LOCATION)", w "$(INSTALLER_BROWSE)", w "$(INSTALLER_CHOOSE_PATH)", w "$(INSTALLER_INSTALL)", w "$InstallerPath") p.s' ?c
    Pop $InstallerOverlay
    ${If} $InstallerOverlay == 0
        ; 小写 r0 即 $0:fail 码与 %TEMP%\frondova-installer-debug.log 同源可对照。
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerWelcomeFailCode() i.r0' ?c
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR) (fail $0)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Ready", p 1)'
    ShowWindow $HWNDPARENT 5
    ${If} $InstallerPhase == "welcome"
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerPresentWelcome(p $HWNDPARENT) i.r0 ?c'
    ${EndIf}
    ; 实时校验轮询必须在 nsDialogs::Show 之前启动:Show 阻塞到页面结束才返回,
    ; 其后创建的定时器会在 Leave 回调里被立即杀掉,第一个 tick 永远等不到。
    ; 覆盖层的编辑框不在 NSIS 对话树下,输入事件到不了本页;镜像文本由 DLL 以
    ; 120ms 定时同步,本轮询以 400ms 对比镜像并刷新按钮上方的校验状态行。
    ${NSD_CreateTimer} InstallerValidateEditedPath 400
    nsDialogs::Show
FunctionEnd

; Page leave callbacks also run when Enter activates NSIS's hidden default button.
Function InstallerWelcomeLeave
    ; 页面即将销毁隐藏控件,先停轮询;校验失败留在本页时再恢复。
    ${NSD_KillTimer} InstallerValidateEditedPath
    ${NSD_GetText} $InstallerEdit $InstallerPath
    Call InstallerPreflight
    ${If} $InstallerError != ""
        MessageBox MB_OK|MB_ICONEXCLAMATION "$InstallerError"
        ${NSD_CreateTimer} InstallerValidateEditedPath 400
        Abort
    ${EndIf}
FunctionEnd

; One-screen flow: the finish page's launch choice is checked by default; only
; an explicit launch launches the app.
Function InstallerFinishLeave
    ; The overlay (and its choice) is alive until the page is destroyed, so the
    ; launch decision is read here before NSIS tears the page down.
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFinishRunApp(p $InstallerOverlay) i.r0 ?c'
    StrCpy $InstallerRunApp $0
    HideWindow
    ${If} $InstallerRunApp == 0
        Return
    ${EndIf}
    StrCpy $0 ""
    ${If} ${isUpdated}
        StrCpy $0 "--updated"
    ${EndIf}
    ClearErrors
    ${If} ${UAC_IsAdmin}
        ; An explicitly elevated installer must still launch through the user's shell.
        ${StdUtils.ExecShellAsUser} $1 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "$0"
        ${If} $1 != "ok"
        ${AndIf} $1 != "fallback"
            SetErrors
        ${EndIf}
    ${Else}
        ; Per-user installation can create the process without Explorer/shortcut dispatch.
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $0'
    ${EndIf}
    ${If} ${Errors}
        ShowWindow $HWNDPARENT 5
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_LAUNCH_FAILED)"
        Abort
    ${EndIf}
FunctionEnd

; Live validation poll: compares the mirrored engine control with the last
; validated text, so typing, pasting, browsing and automation all converge without
; depending on change notifications from the overlay.
Function InstallerValidateEditedPath
    ${NSD_KillTimer} InstallerValidateEditedPath
    ${If} $InstallerPhase != "welcome"
        Return
    ${EndIf}
    ${NSD_GetText} $InstallerEdit $0
    ${If} $0 != $InstallerField
        StrCpy $InstallerField $0
        StrCpy $InstallerPath $0
        Call InstallerValidatePath
        ${NSD_SetText} $InstallerStatus "$InstallerError"
    ${EndIf}
    ${NSD_CreateTimer} InstallerValidateEditedPath 400
FunctionEnd
!endif
