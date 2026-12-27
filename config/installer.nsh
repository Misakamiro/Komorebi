!macro customInit
  nsExec::ExecToLog 'taskkill /F /IM KomorebiService.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM ffmpeg.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM ncmdump.exe /T'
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
  nsExec::ExecToLog 'taskkill /F /IM KomorebiService.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM ffmpeg.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM ncmdump.exe /T'
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
