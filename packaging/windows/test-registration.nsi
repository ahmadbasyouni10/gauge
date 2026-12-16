; Disposable Windows runner only. Same writes as setup, no commit.
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Gauge registration check"
OutFile "test-registration.exe"
InstallDir "$TEMP\Gauge check"
!include "LogicLib.nsh"
!define ARP "Software\Gauge-Registration-Test-${PROBE}"
!define DESKTOP "gauge-desktop.exe"
!define VERSION "0.0.1"
!include "registration.nsh"
Section
  Call PrepareRegistration
  IfErrors failed
  ; Terminate with the transaction still open, as in an interrupted setup.
  SetErrorLevel 93
  Quit
failed:
  SetErrorLevel 1
SectionEnd
