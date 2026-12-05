Var InstallerProgressWindow

Function InstallerGuiInit
    HideWindow
    ; WS_CLIPCHILDREN(0x02000000):父层擦背景不得覆盖子控件——否则不自绘的
    ; Static(如「安装位置」标签)会在一次背景擦除后从屏幕上消失。
    System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -16, i 0x820A0000)'
    System::Call 'user32::GetDC(p $HWNDPARENT) p.r0'
    System::Call 'gdi32::GetDeviceCaps(p r0, i 88) i.s'
    Pop $InstallerDpi
    System::Call 'user32::ReleaseDC(p $HWNDPARENT, p r0)'
    System::Call 'kernel32::MulDiv(i ${INSTALLER_WINDOW_WIDTH}, i $InstallerDpi, i 96) i.s'
    Pop $InstallerWidth
    System::Call 'kernel32::MulDiv(i ${INSTALLER_WINDOW_HEIGHT}, i $InstallerDpi, i 96) i.s'
    Pop $InstallerHeight
    System::Call 'user32::GetSystemMetrics(i 0) i.r0'
    System::Call 'user32::GetSystemMetrics(i 1) i.r1'
    IntOp $0 $0 - $InstallerWidth
    IntOp $0 $0 / 2
    IntOp $1 $1 - $InstallerHeight
    IntOp $1 $1 / 2
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r0, i r1, i $InstallerWidth, i $InstallerHeight, i 0x34)'
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerApplyFrame(p $HWNDPARENT) i.r0 ?c'
    ${If} $0 < 0
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT 1
    ShowWindow $0 0
    GetDlgItem $0 $HWNDPARENT 2
    ShowWindow $0 0
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 0
    GetDlgItem $0 $HWNDPARENT 1028
    ShowWindow $0 0
    GetDlgItem $0 $HWNDPARENT 1256
    ShowWindow $0 0
FunctionEnd

Function InstallerWelcome
    ${If} ${isUpdated}
        Abort
    ${EndIf}
    StrCpy $InstallerPhase "welcome"
    Call InstallerCreate
FunctionEnd

Function InstallerBeforeInstall
    Call InstallerPreflight
    ${If} $InstallerError != ""
        MessageBox MB_OK|MB_ICONEXCLAMATION "$InstallerError" /SD IDOK
        SetErrorLevel 2
        Quit
    ${EndIf}
    Call InstallerCheckAppRunning
FunctionEnd

Function InstallerProgressShow
    ; Only the stock worker executes installation; this overlay runs on the UI thread.
    System::Call 'user32::DestroyWindow(p $InstallerOverlay)'
    ShowWindow $mui.InstFilesPage 0
    StrCpy $0 0
    ${If} $InstallerTheme == "dark"
        StrCpy $0 1
    ${EndIf}
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerShowProgress(p $HWNDPARENT, p $mui.InstFilesPage.ProgressBar, i r0, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$(INSTALLER_NATIVE_PROGRESS)", w "$(INSTALLER_PROGRESS_EXTRACT)", w "$(INSTALLER_PROGRESS_COPY)", w "$(INSTALLER_PROGRESS_REGISTER)", w "$(INSTALLER_PROGRESS_CLEAN)") p.s ?c'
    Pop $InstallerProgressWindow
    ${If} $InstallerProgressWindow == 0
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Ready", p 1)'
    ShowWindow $HWNDPARENT 5
FunctionEnd

Function .onInstFailed
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(INSTALLER_FAILED)" /SD IDOK
    SetErrorLevel 2
    Quit
FunctionEnd

Function InstallerFinish
    ; NSIS keeps a custom page on screen only when the page owns a dialog; the
    ; branded overlay is drawn on top of it.
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}
    ; Acknowledge the progress overlay's transition delivery: the click that
    ; reached this page runs this create synchronously, and the marker stops
    ; the overlay from sending another one into the freshly created page.
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.FinishStarted", p 1)'
    ; Bounded closing animation; a missing overlay must not end the flow silently.
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFinishProgress(p $InstallerProgressWindow) i.r0 ?c'
    System::Call 'user32::DestroyWindow(p $InstallerProgressWindow)'
    StrCpy $InstallerPhase "success"
    ; 完成页交由原生覆盖层:品牌 + 安装完成文案 + 启动勾选 + 完成键。
    StrCpy $1 0
    ${If} $InstallerTheme == "dark"
        StrCpy $1 1
    ${EndIf}
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerShowFinish(p $HWNDPARENT, i $1, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$(INSTALLER_INSTALLED_DONE)", w "$(INSTALLER_FINISH)", w "$(INSTALLER_RUN_APP)") p.s' ?c
    Pop $InstallerOverlay
    ${If} $InstallerOverlay == 0
        ; 完成页覆盖层创建失败同样 fail-loud:内层页已被钉死隐藏,静默继续只会
        ; 留给用户一个空白窗口。此时安装本体已完成,退出码仅表达 UI 故障。
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerWelcomeFailCode() i.r0' ?c
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR) (fail $0)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Ready", p 1)'
    ShowWindow $HWNDPARENT 5
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFocusPage(p $InstallerOverlay) ?c'
    nsDialogs::Show
FunctionEnd
