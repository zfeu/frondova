; Product-owned data and updater downloads leave with the application only when the user clears the default "keep app data" choice; an externally configured DSH_HOME is never touched.
!include FileFunc.nsh
Var UnTarget
Var UnHome
; 1 = 用户在卸载首页保留了应用数据(默认),0 = 明确要求删除。
Var UnKeepData
; 上游 0.3 的 directory-installer 注入片段引用此变量（directory-only 卸载路径）；
; 产品自绘卸载器不使用 directory-only 模式，恒为 0，注入的跳转分支不生效。
Var UnDirectoryOnly

; The helper refuses unsafe roots, the installation and the engine home, and never descends into reparse points;
; a locked file leaves residue and never fails the uninstall. customCheckAppRunning extracts window-frame.dll first.
Function un.RemoveData
  System::Call '$PLUGINSDIR\window-frame.dll::UninstallRemoveData(w "$UnTarget", w "$INSTDIR", w "$UnHome") ?c'
FunctionEnd

Function un.CleanData
  ${If} ${isUpdated}
    Return
  ${EndIf}
  ; electron-builder 不清理注册的 URL 协议；卸载后必须删除，否则留下指向已删安装目录的死协议。
  DeleteRegKey HKCU "Software\Classes\frondova"
  ; 首页的「保留我的应用数据」默认勾选;静默卸载不经过首页,$UnKeepData 保持 0。
  ${If} $UnKeepData == 1
    Return
  ${EndIf}
  ; The installer runs an older uninstaller with /KEEP_APP_DATA when replacing it from another directory.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/KEEP_APP_DATA" $R1
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ; Only a DSH_HOME published as a Windows environment variable is visible here.
  ReadEnvStr $UnHome DSH_HOME
  ClearErrors
  StrCpy $UnTarget "$APPDATA\${PRODUCT_FILENAME}"
  Call un.RemoveData
  !ifdef APP_PACKAGE_NAME
    ; Legacy retirement target: the packaged manifest carries productName since 0.1.22, so current
    ; builds derive Electron user data from it and never create this package-derived location; the
    ; target exists for user data left by pre-0.1.22 builds.
    StrCpy $UnTarget "$APPDATA\${APP_PACKAGE_NAME}"
    Call un.RemoveData
    System::Call '$PLUGINSDIR\window-frame.dll::UninstallRemoveEmptyParents(w "$UnTarget", w "$APPDATA") ?c'
  !endif
  StrCpy $UnTarget "$LOCALAPPDATA\${DSH_UPDATER_CACHE_NAME}"
  Call un.RemoveData
  ; Builds before the updater cache moved to the product name (0.1.18 and older)
  ; left their cache under the package-derived name; retire it on the same terms.
  StrCpy $UnTarget "$LOCALAPPDATA\@deepseek-aidsh-desktop-updater"
  Call un.RemoveData
  ; Dev builds before the 0.1.14 brand layer carried the unscoped package name and
  ; derived both user data and the updater cache from it; retire those flat legacy
  ; locations on the same terms so no build lineage leaves residue behind.
  StrCpy $UnTarget "$APPDATA\dsh-desktop"
  Call un.RemoveData
  StrCpy $UnTarget "$LOCALAPPDATA\dsh-desktop-updater"
  Call un.RemoveData
FunctionEnd
