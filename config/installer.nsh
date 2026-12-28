!macro STOP_KOMOREBI_IN_INSTDIR
  ${if} "$INSTDIR" != ""
    System::Call 'Kernel32::SetEnvironmentVariable(t "KOMOREBI_TARGET_DIR", t "$INSTDIR")'
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -Command "$$d=$$env:KOMOREBI_TARGET_DIR; if($$d){ $$p=$$d.TrimEnd([char]92)+[char]92; Get-Process -Name Komorebi,KomorebiService,ffmpeg,ncmdump -ErrorAction SilentlyContinue | Where-Object { try { $$_.Path -and $$_.Path.StartsWith($$p,[System.StringComparison]::OrdinalIgnoreCase) } catch { $$false } } | Stop-Process -Force -ErrorAction SilentlyContinue }"'
    System::Call 'Kernel32::SetEnvironmentVariable(t "KOMOREBI_TARGET_DIR", i 0)'
    Sleep 300
  ${endIf}
!macroend

!macro customCheckAppRunning
  !insertmacro STOP_KOMOREBI_IN_INSTDIR
!macroend

!macro customInstall
  ${if} ${FileExists} "$INSTDIR\Komorebi.ico"
    SetOutPath "$INSTDIR"
    ${if} "$newStartMenuLink" != ""
    ${andIf} ${FileExists} "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\Komorebi.ico" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${endIf}

    ${if} "$newDesktopLink" != ""
    ${andIfNot} ${isNoDesktopShortcut}
    ${andIf} ${FileExists} "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\Komorebi.ico" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${endIf}
  ${endIf}

  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  !insertmacro STOP_KOMOREBI_IN_INSTDIR
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
