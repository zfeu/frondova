; The uninstaller mirrors the installer's one-screen brand presentation.
!ifndef FRONDOVA_UNINSTALLER_UI
!define FRONDOVA_UNINSTALLER_UI

; 2026-11-16 版式统一:欢迎/完成页的视觉全部交由 window-frame.dll 原生覆盖层
; (与安装器同架构);INSTFILES 进度同样由 DLL 原生覆盖层呈现。数据清理逻辑
; 仍在 uninstall.nsh 的 un.CleanData,由模板的 customUnInstall 钩子调用。

Var UnWelcomeOverlay
Var UnProgressWindow
Var InstallerDpi

Function un.UnGuiInit
    ; 与安装器 InstallerGuiInit 同式：去边框 900x600 横向居中 + 原生框架 + 隐藏原生控件。
    HideWindow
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
    ; 卸载器的每个原生页(#32770)从创建起就必须钉死隐藏:INSTFILES 页在离开
    ; 欢迎页时创建并置顶,其 1004 绿色进度条会先于品牌覆盖层绘制出来(2026-11-18
    ; 连续截屏实证)。window-frame.dll 的宿主子类据此在 WM_PARENTNOTIFY 中同步隐藏。
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.HideStockPages", p 1)'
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
    ; 进度覆盖层参数在 GUIINIT(UI 线程)预备:卸载段运行在 NSIS 的工作线程上,
    ; 窗口创建/销毁/子类化都绑定属主线程(2026-11-18 实测两线程分离),工作线程
    ; 只能通过 UnProgressGo 属性发信号;欢迎覆盖层的定时器在 UI 线程完成交接。
    StrCpy $0 0
    ${If} $InstallerTheme == "dark"
        StrCpy $0 1
    ${EndIf}
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerStageUnProgress(p $HWNDPARENT, i $0, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$(INSTALLER_UN_PROGRESS)", w "$(INSTALLER_UN_FILES)", w "$(INSTALLER_UN_REGISTRY)", w "$(INSTALLER_UN_DATA)", w "$(INSTALLER_UN_CLEAN)") ?c'
FunctionEnd

; 安装器 InstallerResolveTheme 的卸载器副本:解析明暗主题并填充调色板变量,
; 供 DLL 覆盖层参数使用(un. 上下文不可跨调安装器函数)。
Function un.UnResolveTheme
    ${If} $InstallerTheme == "auto"
        ClearErrors
        ReadRegDWORD $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "AppsUseLightTheme"
        ${If} ${Errors}
            StrCpy $0 1
        ${EndIf}
        ${If} $0 == 0
            StrCpy $InstallerTheme "dark"
        ${Else}
            StrCpy $InstallerTheme "light"
        ${EndIf}
    ${EndIf}
    ${If} $InstallerTheme == "dark"
        StrCpy $InstallerBgHex "151517"
        StrCpy $InstallerBgArgb 0xFF151517
        StrCpy $InstallerBgColorref 0x171515
        StrCpy $InstallerPrimary 0xFFF9FAFB
        StrCpy $InstallerPrimaryHover 0xFFE9ECF2
        StrCpy $InstallerPrimaryPressed 0xFFD4DBE9
        StrCpy $InstallerControlHover ${INSTALLER_DARK_CONTROL_HOVER}
        StrCpy $InstallerControlPressed ${INSTALLER_DARK_CONTROL_PRESSED}
        StrCpy $InstallerButtonText 0x15110F
        StrCpy $InstallerBorder 0xFF61666B
    ${Else}
        StrCpy $InstallerBgHex "FFFFFF"
        StrCpy $InstallerBgArgb 0xFFFFFFFF
        StrCpy $InstallerBgColorref 0xFFFFFF
        StrCpy $InstallerPrimary ${INSTALLER_PRIMARY}
        StrCpy $InstallerPrimaryHover ${INSTALLER_PRIMARY_HOVER}
        StrCpy $InstallerPrimaryPressed ${INSTALLER_PRIMARY_PRESSED}
        StrCpy $InstallerControlHover ${INSTALLER_CONTROL_HOVER}
        StrCpy $InstallerControlPressed ${INSTALLER_CONTROL_PRESSED}
        StrCpy $InstallerButtonText 0xFFFFFF
        StrCpy $InstallerBorder 0xFFBBC0C8
    ${EndIf}
FunctionEnd

Function un.UnWelcomeCreate
    ; NSIS only keeps a custom page on screen when its dialog exists; without
    ; nsDialogs::Create the page would be skipped and the uninstall would run
    ; before the user ever confirms it.
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}
    StrCpy $1 0
    ${If} $InstallerTheme == "dark"
        StrCpy $1 1
    ${EndIf}
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerShowUnWelcome(p $HWNDPARENT, i $1, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$(INSTALLER_LOCATION)", w "$(INSTALLER_UNINSTALL)", w "$(INSTALLER_KEEP_DATA)", w "$INSTDIR") p.s' ?c
    Pop $UnWelcomeOverlay
    ${If} $UnWelcomeOverlay == 0
        ; 与安装器同款诊断:小写 r0 即 $0,fail 码与 %TEMP% 文件日志同源可对照。
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerWelcomeFailCode() i.r0' ?c
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR) (fail $0)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Ready", p 1)'
    ShowWindow $HWNDPARENT 5
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFocusPage(p $UnWelcomeOverlay) ?c'
    nsDialogs::Show
FunctionEnd

Function un.UnWelcomeLeave
    ; 用户在首页做出的数据保留选择,供 un.CleanData 读取;静默卸载保持既有清理行为。
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerUninstallKeepData(p $UnWelcomeOverlay) i.r0 ?c'
    StrCpy $UnKeepData $0
    ; 进入 INSTFILES:原生覆盖层由 un.UnProgressShow 接管,卸载段在 worker 执行。
FunctionEnd

Function un.UnProgressShow
    ; 卸载段运行在 NSIS 的工作线程:窗口创建/销毁/子类化绑定属主线程,这里只
    ; 发出切换信号;欢迎覆盖层的定时器在 UI 线程销毁自己并显示预备好的品牌
    ; 进度覆盖层,句柄经 FrondovaInstaller.ProgressWindow 属性回传(见 DLL)。
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.UnProgressGo", p 1)'
FunctionEnd

Function un.UnFinishCreate
    ; Same rule as the welcome page: the page needs its own dialog to stay up.
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}
    ; Acknowledge the progress overlay's transition delivery (same rule as the
    ; installer's InstallerFinish): the click that reached this page runs this
    ; create synchronously, and the marker stops further delivery.
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.FinishStarted", p 1)'
    ; 进度覆盖层由欢迎页定时器在 UI 线程创建,句柄经属性回传(工作线程无法跨线程
    ; 建窗);此处定已就绪。
    System::Call 'user32::GetPropW(p $HWNDPARENT, w "FrondovaInstaller.ProgressWindow") p.r0'
    StrCpy $UnProgressWindow $0
    ; Bounded closing animation; a missing overlay must not end the flow silently.
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFinishProgress(p $UnProgressWindow) i.r0 ?c'
    System::Call 'user32::DestroyWindow(p $UnProgressWindow)'
    StrCpy $1 0
    ${If} $InstallerTheme == "dark"
        StrCpy $1 1
    ${EndIf}
    ; 完成页明示数据保留结果:首页勾选的实际状态写进完成文案,勾选未命中时
    ; 「已保留」立即对用户可见,不再与预期静默背离(0.1.20 实装反馈)。
    ${If} $UnKeepData == 1
        StrCpy $0 "$(INSTALLER_UN_DONE) $(INSTALLER_UN_KEEP_NOTE)"
    ${Else}
        StrCpy $0 "$(INSTALLER_UN_DONE) $(INSTALLER_UN_DELETED_NOTE)"
    ${EndIf}
    ; 卸载器完成页没有启动勾选(安装器独有),空串即不绘制该行。
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerShowFinish(p $HWNDPARENT, i $1, i $InstallerDpi, i $InstallerControlHover, i $InstallerControlPressed, w "$0", w "$(INSTALLER_FINISH)", w "") p.s' ?c
    Pop $UnWelcomeOverlay
    ${If} $UnWelcomeOverlay == 0
        ; 完成页覆盖层创建失败同样 fail-loud:内层页已被钉死隐藏,静默继续
        ; 只会留给用户一个空白窗口。此处卸载本体已完成,退出码仅表达 UI 故障。
        System::Call '$PLUGINSDIR\window-frame.dll::InstallerWelcomeFailCode() i.r0' ?c
        MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR) (fail $0)"
        SetErrorLevel 2
        Quit
    ${EndIf}
    System::Call 'user32::SetPropW(p $HWNDPARENT, w "FrondovaInstaller.Ready", p 1)'
    ShowWindow $HWNDPARENT 5
    System::Call '$PLUGINSDIR\window-frame.dll::InstallerFocusPage(p $UnWelcomeOverlay) ?c'
    nsDialogs::Show
FunctionEnd

Function un.UnFinishLeave
    ; electron-builder always appends MUI_UNPAGE_FINISH after this page. The
    ; branded page already is the completion screen, so the uninstaller ends
    ; here instead of showing a second, unbranded finish page.
    Quit
FunctionEnd

!endif
