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
Var OldCpu
Var ShortcutSlot
Var ShortcutPath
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

!macro CpuFiles operation
  !insertmacro ${operation} "cpu\llama-server.exe"
  !insertmacro ${operation} "llama-LICENSE.txt"
  !insertmacro ${operation} "llama-NOTICES.txt"
!macroend

; An older install has no claim on these names. Never follow a junction or
; symlink to check, replace or remove a managed CPU file.
!macro CheckCpuTarget relative kind
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${relative}") i.r0 ?e'
  Pop $1
  ${If} $0 = -1
    ${If} $1 != 2
    ${AndIf} $1 != 3
      !insertmacro StopSetup 15 "Gauge could not check the CPU runtime folder. No files were changed."
    ${EndIf}
  ${Else}
    IntOp $0 $0 & 0x410 ; FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY
    ${If} $OldCpu != "1"
    ${OrIf} $0 != ${kind}
      !insertmacro StopSetup 15 "Gauge cannot safely replace the existing CPU runtime folder or notice. No files were changed."
    ${EndIf}
  ${EndIf}
!macroend

!macro CheckCpuFile filename
  !insertmacro CheckCpuTarget "${filename}" 0
!macroend

!macro CheckCpuPaths
  !insertmacro CheckCpuTarget "cpu" 16
  !insertmacro CpuFiles CheckCpuFile
!macroend

!macro ReadRecord
  ReadINIStr $0 "$INSTDIR\${RECORD}" "Gauge" "id"
  ReadINIStr $1 "$INSTDIR\${RECORD}" "Gauge" "scope"
  ReadINIStr $OldVersion "$INSTDIR\${RECORD}" "Gauge" "version"
  ReadINIStr $OldCli "$INSTDIR\${RECORD}" "Gauge" "cli"
  ReadINIStr $OldLoader "$INSTDIR\${RECORD}" "Gauge" "loader"
  ReadINIStr $OldCpu "$INSTDIR\${RECORD}" "Gauge" "cpu"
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
  ${If} $OldCpu == "1"
    !insertmacro CheckCpuPaths
    !insertmacro CpuFiles CheckFree
  ${EndIf}
!macroend

; Only a bounded number goes in the record. Never take a deletion path from it.
!macro ShortcutName slot
  ${If} ${slot} == "1"
    StrCpy $ShortcutPath "$SMPROGRAMS\Gauge.lnk"
  ${Else}
    StrCpy $ShortcutPath "$SMPROGRAMS\Gauge (${slot}).lnk"
  ${EndIf}
!macroend

; Read the saved target, without asking the shell to locate or run anything.
; The same check protects upgrades and uninstall, including a replaced link.
!macro FindShortcut prefix
Function ${prefix}FindShortcut
  StrCpy $ShortcutSlot ""
  ${If} $Scope != "user"
    Return
  ${EndIf}
  ClearErrors
  ReadINIStr $5 "$INSTDIR\${RECORD}" "Gauge" "shortcut"
  ${If} ${Errors}
    ; The 0.2.0 preview and its pre-CPU predecessors made only Gauge.lnk.
    ; A later record missing its slot cannot claim an unrelated shortcut.
    ${If} $OldVersion != "0.2.0"
    ${AndIf} $OldCpu != ""
      Return
    ${EndIf}
    StrCpy $5 "1"
  ${EndIf}
  IntOp $0 $5 + 0
  ${If} $0 != $5
  ${OrIf} $0 < 1
  ${OrIf} $0 > 99
    Return
  ${EndIf}
  StrCpy $5 $0
  !insertmacro ShortcutName "$5"
  System::Call 'kernel32::GetFileAttributesW(w "$ShortcutPath") i.r0'
  IntOp $0 $0 & 0x410 ; also rejects INVALID_FILE_ATTRIBUTES
  ${If} $0 != 0
    Return
  ${EndIf}

  System::Call 'ole32::CoInitialize(p 0) i.r0'
  ${If} $0 != 0
  ${AndIf} $0 != 1
    Return
  ${EndIf}
  ; CLSID_ShellLink, IID_IShellLinkW, then query for IPersistFile.
  System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r1) i.r0'
  ${If} $0 == 0
    System::Call '$1->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r2) i.r0'
    ${If} $0 == 0
      System::Call '$2->5(w "$ShortcutPath", i 0) i.r0' ; IPersistFile::Load, read only
      ${If} $0 == 0
        System::Call '$1->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 4) i.r0' ; GetPath, SLGP_RAWPATH
        ${If} $0 == 0
        ${AndIf} $3 == "$INSTDIR\${DESKTOP}"
          System::Call '$1->10(w .r4, i ${NSIS_MAX_STRLEN}) i.r0' ; GetArguments
          ${If} $0 == 0
          ${AndIf} $4 == ""
            StrCpy $ShortcutSlot $5
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call '$2->2()'
    ${EndIf}
    System::Call '$1->2()'
  ${EndIf}
  System::Call 'ole32::CoUninitialize()'
FunctionEnd
!macroend
!insertmacro FindShortcut ""
!insertmacro FindShortcut "un."

Function RegisterShortcut
  ClearErrors
  ${If} $ShortcutSlot != ""
    ; Keep the existing link in place, including custom icon and hotkey.
    WriteINIStr "$INSTDIR\${RECORD}" "Gauge" "shortcut" "$ShortcutSlot"
    Return
  ${EndIf}
  InitPluginsDir
  IfErrors failedLink
  CreateShortcut "$PLUGINSDIR\Gauge.lnk" "$INSTDIR\${DESKTOP}"
  IfErrors failedLink
  StrCpy $ShortcutSlot 1
  ${DoWhile} $ShortcutSlot <= 99
    !insertmacro ShortcutName "$ShortcutSlot"
    System::Call 'kernel32::GetFileAttributesW(w "$ShortcutPath") i.r0'
    ${If} $0 = -1
      ; Keep the non-overwriting copy last so rollback never deletes a link.
      WriteINIStr "$INSTDIR\${RECORD}" "Gauge" "shortcut" "$ShortcutSlot"
      IfErrors failedLink
      System::Call 'kernel32::CopyFileW(w "$PLUGINSDIR\Gauge.lnk", w "$ShortcutPath", i 1) i.r0 ?e'
      Pop $1
      ${If} $0 != 0
        Return
      ${EndIf}
      ${If} $1 != 80
      ${AndIf} $1 != 183
        Goto failedLink
      ${EndIf}
    ${EndIf}
    IntOp $ShortcutSlot $ShortcutSlot + 1
  ${Loop}
failedLink:
  SetErrors
FunctionEnd

Function CheckFolder
  StrCpy $OldVersion ""
  StrCpy $OldCli "0"
  StrCpy $OldLoader "0"
  StrCpy $OldCpu "0"
  StrCpy $ShortcutSlot ""
  ${If} ${FileExists} "$INSTDIR\${RECORD}"
    !insertmacro ReadRecord
    ${VersionCompare} "$OldVersion" "${VERSION}" $0
    ${If} $0 = 1
      !insertmacro StopSetup 16 "A newer version of Gauge is already installed."
    ${EndIf}
    Call FindShortcut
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
!ifdef CPU_SHA256
  ${If} $OldCpu != "1"
    !insertmacro CheckCpuPaths
  ${EndIf}
  FindFirst $0 $1 "$INSTDIR\cpu\*"
  ${DoWhile} $1 != ""
    ${If} $1 != "."
    ${AndIf} $1 != ".."
    ${AndIf} $1 != "llama-server.exe"
      FindClose $0
      !insertmacro StopSetup 15 "The CPU runtime folder contains other files. Move them to a safe place before updating Gauge."
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
!endif
  ${If} ${FileExists} "${BACKUP_DIR}\*"
  ${OrIf} ${FileExists} "${STAGING_DIR}\*"
    !insertmacro StopSetup 17 "A previous install was interrupted. Keep the previous files and check the install folder before retrying."
  ${EndIf}
  ClearErrors
FunctionEnd

; The previous record controls backup and restore. Only files in the new
; package may be activated or removed if activation fails.
!macro ExistingFiles action
  !insertmacro ${action} "${DESKTOP}"
  !insertmacro ${action} "Uninstall.exe"
  !insertmacro ${action} "${RECORD}"
  ${If} $OldCli == "1"
    !insertmacro ${action} "gauge.exe"
  ${EndIf}
  ${If} $OldLoader == "1"
    !insertmacro ${action} "WebView2Loader.dll"
  ${EndIf}
  ${If} $OldCpu == "1"
    !insertmacro CpuFiles ${action}
  ${EndIf}
!macroend

!macro IncomingFiles action
!ifdef CPU_SHA256
  !insertmacro CpuFiles ${action}
!endif
!ifdef HAS_CLI
  !insertmacro ${action} "gauge.exe"
!endif
!ifdef HAS_LOADER
  !insertmacro ${action} "WebView2Loader.dll"
!endif
  !insertmacro ${action} "${DESKTOP}"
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
  ClearErrors
  Rename "${STAGING_DIR}\${filename}" "$INSTDIR\${filename}"
  IfErrors rollback
!macroend

!macro Undo filename
  ${IfNot} ${FileExists} "${STAGING_DIR}\${filename}"
    Delete "$INSTDIR\${filename}"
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

!macro RemoveInstalled filename
  Delete "$INSTDIR\${filename}"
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
!ifdef CPU_SHA256
  File "llama-LICENSE.txt"
  File "llama-NOTICES.txt"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "cpu" "1"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "cpu_sha256" "${CPU_SHA256}"
  IfErrors failed
  SetOutPath "${STAGING_DIR}\cpu"
  IfErrors failed
  File "llama-server.exe"
!else
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "cpu" "0"
!endif
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "id" "${ID}"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "scope" "$Scope"
  WriteINIStr "${STAGING_DIR}\${RECORD}" "Gauge" "version" "${VERSION}"
  WriteUninstaller "${STAGING_DIR}\Uninstall.exe"
  SetOutPath "$INSTDIR"
  IfErrors failed
  CreateDirectory "${BACKUP_DIR}"
  IfErrors failed

  ${If} $OldCpu == "1"
    CreateDirectory "${BACKUP_DIR}\cpu"
    IfErrors restore
  ${EndIf}
  !insertmacro ExistingFiles Backup
!ifdef CPU_SHA256
  CreateDirectory "$INSTDIR\cpu"
  IfErrors restore
!endif
  !insertmacro IncomingFiles Activate
  ${If} $Scope == "user"
    ClearErrors
    !insertmacro Register "${VERSION}"
    IfErrors registrationFailed
    Call RegisterShortcut
    IfErrors registrationFailed
  ${EndIf}
  !insertmacro ExistingFiles ClearBackup
  ${If} $OldCpu == "1"
    RMDir "${BACKUP_DIR}\cpu"
!ifndef CPU_SHA256
    RMDir "$INSTDIR\cpu"
!endif
  ${EndIf}
!ifdef CPU_SHA256
  RMDir "${STAGING_DIR}\cpu"
!endif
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
  !insertmacro IncomingFiles Undo
!ifdef CPU_SHA256
  ${If} $OldCpu != "1"
    RMDir "$INSTDIR\cpu"
  ${EndIf}
!endif
restore:
  !insertmacro ExistingFiles Restore
  RMDir "${BACKUP_DIR}\cpu"
  RMDir "${BACKUP_DIR}"
failed:
  SetOutPath "$INSTDIR"
  !insertmacro IncomingFiles ClearStaging
!ifdef CPU_SHA256
  RMDir "${STAGING_DIR}\cpu"
!endif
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
  Call un.FindShortcut
  ClearErrors
  Delete "$INSTDIR\${DESKTOP}"
  ${If} $OldCli == "1"
    Delete "$INSTDIR\gauge.exe"
  ${EndIf}
  ${If} $OldLoader == "1"
    Delete "$INSTDIR\WebView2Loader.dll"
  ${EndIf}
  ${If} $OldCpu == "1"
    !insertmacro CpuFiles RemoveInstalled
  ${EndIf}
  ${If} ${Errors}
    !insertmacro StopSetup 18 "Some files are still in use. Close Gauge and its CLI, then retry."
  ${EndIf}
  ${If} $OldCpu == "1"
    RMDir "$INSTDIR\cpu" ; Only when empty. User files stay in place.
  ${EndIf}
  ${If} $Scope == "user"
    ${If} $ShortcutSlot != ""
      Delete "$ShortcutPath"
    ${EndIf}
    DeleteRegKey HKCU "${ARP}"
  ${EndIf}
  Delete "$INSTDIR\${RECORD}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  SetErrorLevel 0
SectionEnd
