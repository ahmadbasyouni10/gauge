; Only first installation needs several registry writes. Keep them private
; until the caller commits $R0. Closing the last handle rolls them all back.
!macro EntryText name value
  StrCpy $2 '${value}'
  StrLen $3 $2
  IntOp $3 $3 + 1
  IntOp $3 $3 * 2 ; Unicode bytes, including the terminator.
  System::Call 'advapi32::RegSetValueExW(p R1, w "${name}", i 0, i 1, w r2, i r3) i.r0'
  IntCmp $0 0 +1 failed failed
!macroend

Function PrepareRegistration
  System::Call 'KtmW32::CreateTransaction(p 0, p 0, i 0, i 0, i 0, i 0, p 0) p.R0'
  ${If} $R0 = -1
    SetErrors
    Return
  ${EndIf}
  ; KEY_SET_VALUE | KEY_WOW64_64KEY. Reject an entry created since preflight.
  System::Call 'advapi32::RegCreateKeyTransactedW(p 0x80000001, w "${ARP}", i 0, p 0, i 0, i 0x102, p 0, *p .R1, *i .r1, p R0, p 0) i.r0'
  ${If} $0 != 0
    Goto aborted
  ${EndIf}
  ${If} $1 != 1 ; REG_CREATED_NEW_KEY
    Goto failed
  ${EndIf}
  !insertmacro EntryText "DisplayName" "Gauge"
  !insertmacro EntryText "DisplayVersion" "${VERSION}"
  !insertmacro EntryText "DisplayIcon" "$INSTDIR\${DESKTOP}"
  !insertmacro EntryText "InstallLocation" "$INSTDIR"
  !insertmacro EntryText "UninstallString" '"$INSTDIR\Uninstall.exe"'
  !insertmacro EntryText "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  System::Call 'advapi32::RegSetValueExW(p R1, w "NoModify", i 0, i 4, *i 1, i 4) i.r0'
  IntCmp $0 0 +1 failed failed
  System::Call 'advapi32::RegSetValueExW(p R1, w "NoRepair", i 0, i 4, *i 1, i 4) i.r0'
  IntCmp $0 0 +1 failed failed
  System::Call 'advapi32::RegCloseKey(p R1)'
  ClearErrors
  Return
failed:
  System::Call 'advapi32::RegCloseKey(p R1)'
aborted:
  System::Call 'kernel32::CloseHandle(p R0)'
  SetErrors
FunctionEnd
