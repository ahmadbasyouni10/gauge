Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /FINAL lzma
CRCCheck force
Name "Gauge"
OutFile "Gauge-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Gauge"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Gauge"
VIAddVersionKey "FileDescription" "Gauge installer"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Gauge contributors"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "x64.nsh"

!define ID "com.gauge.local"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define WEBVIEW "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define RECORD "gauge-install.ini"
!define DESKTOP "gauge-desktop.exe"
!define BACKUP_DIR "$INSTDIR\.gauge-previous"
!define STAGING_DIR "$INSTDIR\.gauge-next"
!ifdef HAS_ICON
  !define MUI_ICON "icon.ico"
  !define MUI_UNICON "icon.ico"
!endif
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${DESKTOP}"
!define MUI_FINISHPAGE_RUN_TEXT "Open Gauge"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Scope
Var OldVersion
Var OldCli
Var OldLoader
Var Problem

!macro StopSetup code reason
  MessageBox MB_ICONSTOP|MB_OK "${reason}" /SD IDOK
  SetErrorLevel ${code}
  Abort
!macroend

!macro SetupContext
  SetShellVarContext current
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\${ID}.installer") p.r0 ?e'
  Pop $1
  ${If} $0 = 0
  ${OrIf} $1 = 183
    !insertmacro StopSetup 10 "Another Gauge installer is running. Wait for it to finish."
  ${EndIf}
!macroend

Function .onInit
  !insertmacro SetupContext
  ${IfNot} ${IsNativeAMD64}
    !insertmacro StopSetup 11 "This build needs 64-bit Windows on an Intel or AMD processor."
  ${EndIf}
  StrCpy $Scope "user"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/ISOLATED" $1
  ${IfNot} ${Errors}
    StrCpy $Scope "isolated"
    ${IfNot} ${Silent}
    ${OrIf} $INSTDIR == "$LOCALAPPDATA\Programs\Gauge"
      !insertmacro StopSetup 12 "Isolated installs need /S and a separate /D= destination."
    ${EndIf}
  ${ElseIf} $INSTDIR != "$LOCALAPPDATA\Programs\Gauge"
    !insertmacro StopSetup 12 "Only isolated tests can change the install folder."
  ${EndIf}
FunctionEnd

; WebView2 registers under the 32-bit machine key or the current user's key.
Function DetectWebView
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
  ${EndIf}
  SetRegView 64
  ${If} $0 == "0.0.0.0"
    StrCpy $0 ""
  ${EndIf}
  ClearErrors
FunctionEnd

Function CheckWebView
  Call DetectWebView
  ${If} $0 != ""
    Return
  ${EndIf}
!ifdef HAS_RUNTIME
  ${If} $Scope == "user"
    UserInfo::GetAccountType
    Pop $0
    ${If} $0 == "Admin"
      !insertmacro StopSetup 13 "Run setup as a standard user to install WebView2 for your account."
    ${EndIf}
    DetailPrint "Installing Microsoft Edge WebView2 for this account"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    SetCompress off
    File "MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
    SetCompress auto
    ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstallerX64.exe" /silent /install' $1
    Call DetectWebView
    ${If} $0 != ""
      Return
    ${EndIf}
    !insertmacro StopSetup 13 "Microsoft WebView2 could not be installed. Check available disk space and your device policy, then retry."
  ${EndIf}
!endif
  !insertmacro StopSetup 13 "Microsoft WebView2 is missing. Use the full offline installer for Gauge."
FunctionEnd

!macro CheckFree filename
  ${If} ${FileExists} "$INSTDIR\${filename}"
    ClearErrors
    FileOpen $0 "$INSTDIR\${filename}" a
    ${If} ${Errors}
      !insertmacro StopSetup 14 "Close Gauge and its CLI, then try again. An installed file is in use or cannot be changed."
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

!macro ReadRecord
  ReadINIStr $0 "$INSTDIR\${RECORD}" "Gauge" "id"
  ReadINIStr $1 "$INSTDIR\${RECORD}" "Gauge" "scope"
  ReadINIStr $OldVersion "$INSTDIR\${RECORD}" "Gauge" "version"
  ReadINIStr $OldCli "$INSTDIR\${RECORD}" "Gauge" "cli"
  ReadINIStr $OldLoader "$INSTDIR\${RECORD}" "Gauge" "loader"
  ${If} $0 != "${ID}"
  ${OrIf} $1 != $Scope
  ${OrIf} $OldVersion == ""
    !insertmacro StopSetup 15 "The install record does not match this copy of Gauge. No files were changed."
  ${EndIf}
  !insertmacro CheckFree "${DESKTOP}"
  ${If} $OldCli == "1"
    !insertmacro CheckFree "gauge.exe"
  ${EndIf}
  ${If} $OldLoader == "1"
    !insertmacro CheckFree "WebView2Loader.dll"
  ${EndIf}
!macroend

Function CheckFolder
  StrCpy $OldVersion ""
  StrCpy $OldCli "0"
  StrCpy $OldLoader "0"
  ${If} ${FileExists} "$INSTDIR\${RECORD}"
    !insertmacro ReadRecord
    ${VersionCompare} "$OldVersion" "${VERSION}" $0
    ${If} $0 = 1
      !insertmacro StopSetup 16 "A newer version of Gauge is already installed."
    ${EndIf}
  ${Else}
    FindFirst $0 $1 "$INSTDIR\*"
    ${DoWhile} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
        FindClose $0
        !insertmacro StopSetup 15 "The install folder contains other files. Keep them safe and use an empty folder for Gauge."
      ${EndIf}
      FindNext $0 $1
    ${Loop}
    FindClose $0
  ${EndIf}
  ${If} ${FileExists} "${BACKUP_DIR}\*"
  ${OrIf} ${FileExists} "${STAGING_DIR}\*"
    !insertmacro StopSetup 17 "A previous install was interrupted. Keep the previous files and check the install folder before retrying."
  ${EndIf}
  ClearErrors
FunctionEnd

!macro KnownFiles action
  !insertmacro ${action} "${DESKTOP}"
  !insertmacro ${action} "gauge.exe"
  !insertmacro ${action} "WebView2Loader.dll"
  !insertmacro ${action} "Uninstall.exe"
  !insertmacro ${action} "${RECORD}"
!macroend

!macro Backup filename
  ${If} ${FileExists} "$INSTDIR\${filename}"
    ClearErrors
    Rename "$INSTDIR\${filename}" "${BACKUP_DIR}\${filename}"
    IfErrors restore
  ${EndIf}
!macroend

!macro Activate filename
  ${If} ${FileExists} "${STAGING_DIR}\${filename}"
    ClearErrors
    Rename "${STAGING_DIR}\${filename}" "$INSTDIR\${filename}"
    IfErrors rollback
  ${EndIf}
!macroend

!macro Undo filename
  ${IfNot} ${FileExists} "${STAGING_DIR}\${filename}"
!if "${filename}" == "gauge.exe"
  !ifdef HAS_CLI
    Delete "$INSTDIR\${filename}"
  !endif
!else if "${filename}" == "WebView2Loader.dll"
  !ifdef HAS_LOADER
    Delete "$INSTDIR\${filename}"
  !endif
!else
    Delete "$INSTDIR\${filename}"
!endif
  ${EndIf}
!macroend

!macro Restore filename
  ${If} ${FileExists} "${BACKUP_DIR}\${filename}"
    Rename "${BACKUP_DIR}\${filename}" "$INSTDIR\${filename}"
  ${EndIf}
!macroend

!macro ClearStaging filename
  Delete "${STAGING_DIR}\${filename}"
!macroend

!macro ClearBackup filename
  Delete "${BACKUP_DIR}\${filename}"
!macroend

!macro Register version
  WriteRegStr HKCU "${ARP}" "DisplayName" "Gauge"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${version}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\${DESKTOP}"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  CreateShortcut "$SMPROGRAMS\Gauge.lnk" "$INSTDIR\${DESKTOP}"
!macroend

Section "Gauge"
  Call CheckFolder
  Call CheckWebView
  StrCpy $Problem "Gauge could not be installed. Check disk space and folder permissions, then retry."
  ClearErrors
  SetOutPath "${STAGING_DIR}"
  IfErrors failed
  File "${DESKTOP}"
!ifdef HAS_CLI
  File "gauge.exe"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "cli" "1"
!else
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "cli" "0"
!endif
!ifdef HAS_LOADER
  File "WebView2Loader.dll"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "loader" "1"
!else
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "loader" "0"
!endif
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "id" "${ID}"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "scope" "$Scope"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "version" "${VERSION}"
  WriteUninstaller "${STAGING_DIR}\Uninstall.exe"
  SetOutPath "$INSTDIR"
  IfErrors failed
  CreateDirectory "${BACKUP_DIR}"
  IfErrors failed

  !insertmacro Backup "${DESKTOP}"
  !insertmacro Backup "Uninstall.exe"
  !insertmacro Backup "${RECORD}"
  ${If} $OldCli == "1"
    !insertmacro Backup "gauge.exe"
  ${EndIf}
  ${If} $OldLoader == "1"
    !insertmacro Backup "WebView2Loader.dll"
  ${EndIf}

  !insertmacro KnownFiles Activate
  ${If} $Scope == "user"
    ClearErrors
    !insertmacro Register "${VERSION}"
    IfErrors registrationFailed
  ${EndIf}
  !insertmacro KnownFiles ClearBackup
  RMDir "${BACKUP_DIR}"
  RMDir "${STAGING_DIR}"
  SetErrorLevel 0
  Goto done

registrationFailed:
  ${If} $OldVersion == ""
    DeleteRegKey HKCU "${ARP}"
  ${Else}
    !insertmacro Register "$OldVersion"
  ${EndIf}
rollback:
  !insertmacro KnownFiles Undo
restore:
  !insertmacro KnownFiles Restore
  RMDir "${BACKUP_DIR}"
failed:
  !insertmacro KnownFiles ClearStaging
  RMDir "${STAGING_DIR}"
  !insertmacro StopSetup 18 "$Problem"
done:
SectionEnd

Section "Uninstall"
  !insertmacro SetupContext
  ReadINIStr $Scope "$INSTDIR\${RECORD}" "Gauge" "scope"
  ${If} $Scope != "isolated"
    StrCpy $Scope "user"
    ${If} $INSTDIR != "$LOCALAPPDATA\Programs\Gauge"
      !insertmacro StopSetup 15 "The Gauge install folder has changed. No files were removed."
    ${EndIf}
  ${EndIf}
  !insertmacro ReadRecord
  ClearErrors
  Delete "$INSTDIR\${DESKTOP}"
  ${If} $OldCli == "1"
    Delete "$INSTDIR\gauge.exe"
  ${EndIf}
  ${If} $OldLoader == "1"
    Delete "$INSTDIR\WebView2Loader.dll"
  ${EndIf}
  ${If} ${Errors}
    !insertmacro StopSetup 18 "Some files are still in use. Close Gauge and its CLI, then retry."
  ${EndIf}
  ${If} $Scope == "user"
    Delete "$SMPROGRAMS\Gauge.lnk"
    DeleteRegKey HKCU "${ARP}"
  ${EndIf}
  Delete "$INSTDIR\${RECORD}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  SetErrorLevel 0
SectionEnd
