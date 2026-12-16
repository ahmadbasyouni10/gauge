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
Var Registration
Var RegisteredVersion
Var PreviousRegistration
Var RegisteredSlot
Var PreviousSlot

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

; Hold the same lock while the user is reading the confirmation page.
Function un.onInit
  !insertmacro SetupContext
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

!macro CpuFiles operation
  !insertmacro ${operation} "cpu\llama-server.exe"
  !insertmacro ${operation} "llama-LICENSE.txt"
  !insertmacro ${operation} "llama-NOTICES.txt"
!macroend

; Use the same list for lock checks, backup and restore. Optional files
; belong to the previous install only if its record says so.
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

; Allow a missing path. Never follow a junction or symlink or claim an
; occupied name that the previous install did not own.
!macro CheckTarget path kind owned
  System::Call 'kernel32::GetFileAttributesW(w "${path}") i.r0 ?e'
  Pop $1
  ${If} $0 = -1
    ${If} $1 != 2
    ${AndIf} $1 != 3
      !insertmacro StopSetup 15 "Gauge could not check ${path}. No files were changed."
    ${EndIf}
  ${Else}
    IntOp $0 $0 & 0x410 ; FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY
    ${If} ${owned} != "1"
    ${OrIf} $0 != ${kind}
      !insertmacro StopSetup 15 "Gauge cannot use ${path}. Keep it safe and check who owns it before retrying."
    ${EndIf}
  ${EndIf}
!macroend

!macro CheckFree filename
  !insertmacro CheckTarget "$INSTDIR\${filename}" 0 1
  ${If} $0 != -1
    ; Request write and rename/delete access with OPEN_EXISTING. This never
    ; creates, truncates or writes a file, even if it moved during the check.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${filename}", i 0x40010000, i 7, p 0, i 3, i 0x00200000, p 0) p.r0'
    ${If} $0 = -1
      !insertmacro StopSetup 14 "Close Gauge and any program using ${filename}, then retry. Check file permissions if it remains locked."
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
!macroend

!macro CheckNewCpuFile filename
  !insertmacro CheckTarget "$INSTDIR\${filename}" 0 $OldCpu
!macroend

!macro ReadRecord
  !insertmacro CheckTarget "$INSTDIR\${RECORD}" 0 1
  ReadINIStr $0 "$INSTDIR\${RECORD}" "Gauge" "id"
  ReadINIStr $1 "$INSTDIR\${RECORD}" "Gauge" "scope"
  ReadINIStr $OldVersion "$INSTDIR\${RECORD}" "Gauge" "version"
  ReadINIStr $OldCli "$INSTDIR\${RECORD}" "Gauge" "cli"
  ReadINIStr $OldLoader "$INSTDIR\${RECORD}" "Gauge" "loader"
  ReadINIStr $OldCpu "$INSTDIR\${RECORD}" "Gauge" "cpu"
  ${If} $0 != "${ID}"
  ${OrIf} $1 != $Scope
  ${OrIf} $OldVersion == ""
    ; An exclusive lock can prevent reading the record at all.
    !insertmacro CheckFree "${RECORD}"
    !insertmacro StopSetup 15 "The install record does not match this copy of Gauge. No files were changed."
  ${EndIf}
  ${If} $OldCpu == "1"
    !insertmacro CheckTarget "$INSTDIR\cpu" 16 $OldCpu
  ${EndIf}
  !insertmacro ExistingFiles CheckFree
!macroend

!macro CheckInterrupted status
  System::Call 'kernel32::GetFileAttributesW(w "${BACKUP_DIR}") i.r0'
  System::Call 'kernel32::GetFileAttributesW(w "${STAGING_DIR}") i.r1'
  ${If} $0 != -1
  ${OrIf} $1 != -1
    !insertmacro StopSetup 17 "${status} Close Gauge. In File Explorer, open %LOCALAPPDATA%\Programs and rename the whole Gauge folder to an unused backup name. Keep that backup and run the same or a newer installer."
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
  ${If} $OldVersion == ""
    ; Recovery after the user preserved the whole installation elsewhere.
    ; Check only the single slot in the verified Installed apps entry.
    StrCpy $5 $RegisteredSlot
  ${Else}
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
  ; A sharing violation is not evidence that a link was retargeted. Never
  ; silently orphan a locked link during an update or removal.
  System::Call 'kernel32::CreateFileW(w "$ShortcutPath", i 0x80000000, i 7, p 0, i 3, i 0x00200000, p 0) p.r0 ?e'
  Pop $1
  ${If} $0 = -1
    ${If} $1 = 2
    ${OrIf} $1 = 3
      Return
    ${EndIf}
    !insertmacro StopSetup 14 "Windows could not read the Gauge shortcut. Close any program using it and retry."
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'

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

; Keep the bounded slot with the registration too. A recovery backup moves
; the install record, but the Start menu entry stays in its original place.
!macro RecordShortcut
  WriteINIStr "$INSTDIR\${RECORD}" "Gauge" "shortcut" "$ShortcutSlot"
  IfErrors failedLink
  ${If} $PreviousSlot != $ShortcutSlot
    WriteRegDWORD HKCU "${ARP}" "GaugeShortcutSlot" $ShortcutSlot
    IfErrors failedLink
  ${EndIf}
!macroend

Function RegisterShortcut
  ClearErrors
  ${If} $ShortcutSlot != ""
    ; Keep the existing link in place, including custom icon and hotkey.
    !insertmacro RecordShortcut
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
      !insertmacro RecordShortcut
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
  !insertmacro CheckTarget "$INSTDIR" 16 1
  ${If} ${FileExists} "$INSTDIR\${RECORD}"
    !insertmacro ReadRecord
    ${VersionCompare} "$OldVersion" "${VERSION}" $0
    ${If} $0 = 1
      !insertmacro StopSetup 16 "A newer version of Gauge is already installed."
    ${EndIf}
  ${EndIf}
  ; A first install or an interrupted backup can leave no root record.
  !insertmacro CheckInterrupted "An earlier Gauge setup stopped partway through."
  ${If} $OldVersion == ""
    FindFirst $0 $1 "$INSTDIR\*"
    ${DoWhile} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
        FindClose $0
        !insertmacro StopSetup 15 "The Gauge folder in %LOCALAPPDATA%\Programs contains other files. Keep them safe. If this is your folder, rename it before running setup again."
      ${EndIf}
      FindNext $0 $1
    ${Loop}
    FindClose $0
  ${Else}
    Call FindShortcut
  ${EndIf}
!ifdef HAS_CLI
  ${If} $OldCli != "1"
    !insertmacro CheckTarget "$INSTDIR\gauge.exe" 0 $OldCli
  ${EndIf}
!endif
!ifdef HAS_LOADER
  ${If} $OldLoader != "1"
    !insertmacro CheckTarget "$INSTDIR\WebView2Loader.dll" 0 $OldLoader
  ${EndIf}
!endif
!ifdef CPU_SHA256
  ${If} $OldCpu != "1"
    !insertmacro CheckTarget "$INSTDIR\cpu" 16 $OldCpu
    !insertmacro CpuFiles CheckNewCpuFile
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
  ClearErrors
FunctionEnd

; Only files in the new package may be activated or undone.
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

; Missing and unreadable keys are different. Check the 64-bit HKCU key
; itself, including empty keys, before trusting any of its values.
!macro InspectRegistration prefix
Function ${prefix}InspectRegistration
  StrCpy $Registration "foreign"
  StrCpy $RegisteredVersion ""
  StrCpy $RegisteredSlot ""
  ; HKEY_CURRENT_USER, KEY_QUERY_VALUE | KEY_WOW64_64KEY
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x101, *p .r1) i.r0'
  ${If} $0 = 2
    StrCpy $Registration "missing"
    Return
  ${ElseIf} $0 != 0
    Return
  ${EndIf}
  ; Older releases have eight values. A ninth must be the bounded slot.
  System::Call 'advapi32::RegQueryInfoKeyW(p r1, p 0, p 0, p 0, *i .r2, p 0, p 0, *i .r3, p 0, p 0, p 0, p 0) i.r0'
  System::Call 'advapi32::RegCloseKey(p r1)'
  ${If} $0 != 0
  ${OrIf} $2 != 0
  ${OrIf} $3 < 8
  ${OrIf} $3 > 9
    Return
  ${EndIf}
  ClearErrors
  ${If} $3 = 9
    ReadRegDWORD $RegisteredSlot HKCU "${ARP}" "GaugeShortcutSlot"
    ${If} ${Errors}
    ${OrIf} $RegisteredSlot < 1
    ${OrIf} $RegisteredSlot > 99
      Return
    ${EndIf}
  ${EndIf}
  ReadRegStr $0 HKCU "${ARP}" "DisplayName"
  ReadRegStr $1 HKCU "${ARP}" "DisplayIcon"
  ReadRegStr $2 HKCU "${ARP}" "InstallLocation"
  ReadRegStr $3 HKCU "${ARP}" "UninstallString"
  ReadRegStr $4 HKCU "${ARP}" "QuietUninstallString"
  ReadRegDWORD $5 HKCU "${ARP}" "NoModify"
  ReadRegDWORD $6 HKCU "${ARP}" "NoRepair"
  ReadRegStr $RegisteredVersion HKCU "${ARP}" "DisplayVersion"
  ${If} ${Errors}
  ${OrIf} $0 != "Gauge"
  ${OrIf} $1 != "$INSTDIR\${DESKTOP}"
  ${OrIf} $2 != "$INSTDIR"
  ${OrIf} $3 != '"$INSTDIR\Uninstall.exe"'
  ${OrIf} $4 S!= '"$INSTDIR\Uninstall.exe" /S'
  ${OrIf} $5 != 1
  ${OrIf} $6 != 1
  ${OrIf} $RegisteredVersion == ""
    Return
  ${EndIf}
  StrCpy $Registration "owned"
FunctionEnd
!macroend
!insertmacro InspectRegistration ""
!insertmacro InspectRegistration "un."

!include "registration.nsh"

; RegDeleteKeyEx never recurses. Remove one inspected key in a single call.
!macro Unregister
  System::Call 'advapi32::RegDeleteKeyExW(p 0x80000001, w "${ARP}", i 0x100, i 0) i.r0'
!macroend

Section "Gauge"
  Call CheckFolder
  ${If} $Scope == "user"
    Call InspectRegistration
    ${If} $Registration == "owned"
    ${AndIf} $OldVersion != ""
    ${AndIf} $RegisteredVersion != $OldVersion
      StrCpy $Registration "foreign"
    ${EndIf}
    ${If} $Registration == "foreign"
      !insertmacro StopSetup 15 "The Gauge entry in Windows Installed apps does not match this copy. Check which app it belongs to before retrying. No files were changed."
    ${EndIf}
    ${If} $Registration == "owned"
    ${AndIf} $OldVersion == ""
      ; A previous interrupted folder may now be in the user's backup.
      ${VersionCompare} "$RegisteredVersion" "${VERSION}" $0
      ${If} $0 = 1
        !insertmacro StopSetup 16 "Windows lists a newer version of Gauge. Use that version or a newer installer."
      ${EndIf}
      Call FindShortcut
    ${EndIf}
    StrCpy $PreviousRegistration $RegisteredVersion
    StrCpy $PreviousSlot $RegisteredSlot
  ${EndIf}
  Call CheckWebView
  StrCpy $Problem "Gauge could not be installed. Check disk space and folder permissions, then retry."
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors unstarted
  ; Do not reuse or clean up a directory that appeared after preflight.
  System::Call 'kernel32::CreateDirectoryW(w "${STAGING_DIR}", p 0) i.r0'
  ${If} $0 = 0
    Goto unstarted
  ${EndIf}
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
  System::Call 'kernel32::CreateDirectoryW(w "${BACKUP_DIR}", p 0) i.r0'
  ${If} $0 = 0
    Goto failed
  ${EndIf}

  ${If} $OldCpu == "1"
    CreateDirectory "${BACKUP_DIR}\cpu"
    IfErrors restore
  ${EndIf}
  ${If} $OldVersion != ""
    !insertmacro ExistingFiles Backup
  ${EndIf}
!ifdef CPU_SHA256
  CreateDirectory "$INSTDIR\cpu"
  IfErrors restore
!endif
  !insertmacro IncomingFiles Activate
  ${If} $Scope == "user"
    ; Another program could have changed the entry while we staged files.
    Call InspectRegistration
    ${If} $Registration == "foreign"
    ${OrIf} $RegisteredVersion != $PreviousRegistration
    ${OrIf} $RegisteredSlot != $PreviousSlot
      StrCpy $Problem "The Windows uninstall entry changed during setup. Check the entry in Installed apps before retrying."
      Goto rollback
    ${EndIf}
    ClearErrors
    ${If} $Registration == "missing"
      Call PrepareRegistration
      IfErrors rollback
      System::Call 'KtmW32::CommitTransaction(p R0) i.r0'
      System::Call 'kernel32::CloseHandle(p R0)'
      ${If} $0 == 0
        Goto rollback
      ${EndIf}
    ${Else}
      WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
      IfErrors rollback
    ${EndIf}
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
  ; The new installation is committed. An unexpected file or an open
  ; handle can still prevent cleanup and block a later update.
  !insertmacro CheckInterrupted "Gauge was installed, but setup could not clear its temporary folders."
  SetErrorLevel 0
  Goto done

registrationFailed:
  Call InspectRegistration
  ${If} $Registration == "owned"
  ${AndIf} $RegisteredVersion == "${VERSION}"
    ${If} $PreviousRegistration == ""
      !insertmacro Unregister
    ${Else}
      WriteRegStr HKCU "${ARP}" "DisplayVersion" "$PreviousRegistration"
      ${If} $PreviousSlot != $RegisteredSlot
        ${If} $PreviousSlot == ""
          DeleteRegValue HKCU "${ARP}" "GaugeShortcutSlot"
        ${Else}
          WriteRegDWORD HKCU "${ARP}" "GaugeShortcutSlot" $PreviousSlot
        ${EndIf}
      ${EndIf}
    ${EndIf}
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
unstarted:
  !insertmacro StopSetup 18 "$Problem"
done:
SectionEnd

Section "Uninstall"
  !insertmacro CheckTarget "$INSTDIR" 16 1
  StrCpy $Scope "isolated"
  ${If} $INSTDIR == "$LOCALAPPDATA\Programs\Gauge"
    StrCpy $Scope "user"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\${RECORD}"
    !insertmacro ReadRecord
  ${EndIf}
  !insertmacro CheckInterrupted "An earlier Gauge setup stopped partway through."
  ${If} $OldVersion == ""
    !insertmacro StopSetup 15 "The Gauge install record is missing. No files were removed."
  ${EndIf}
  ${If} $OldVersion != "${VERSION}"
    !insertmacro StopSetup 16 "This uninstaller is from a different version. Remove the current copy of Gauge from Installed apps."
  ${EndIf}
  Call un.FindShortcut
  ${If} $ShortcutSlot != ""
    System::Call 'kernel32::GetFileAttributesW(w "$ShortcutPath") i.r0'
    IntOp $0 $0 & 0x411 ; reparse point, directory or read-only file
    ${If} $0 != 0
      !insertmacro StopSetup 14 "Windows could not remove the Gauge shortcut. Check its permissions and retry."
    ${EndIf}
    System::Call 'kernel32::CreateFileW(w "$ShortcutPath", i 0x10000, i 7, p 0, i 3, i 0x00200000, p 0) p.r0'
    ${If} $0 = -1
      !insertmacro StopSetup 14 "The Gauge shortcut is in use. Close the program using it and retry."
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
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
      ClearErrors
      Delete "$ShortcutPath"
      ${If} ${Errors}
        !insertmacro StopSetup 18 "Windows could not remove the Gauge shortcut. Close programs using it and retry the uninstall."
      ${EndIf}
    ${EndIf}
    Call un.InspectRegistration
    ${If} $Registration == "owned"
    ${AndIf} $RegisteredVersion == $OldVersion
      !insertmacro Unregister
      ${If} $0 != 0
        !insertmacro StopSetup 18 "Windows could not remove the Installed apps entry. Retry the uninstall from this account."
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\${RECORD}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  SetErrorLevel 0
SectionEnd
