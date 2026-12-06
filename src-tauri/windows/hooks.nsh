; Hook dell'installer NSIS di Tauri.
; Riga di comando: la cartella di installazione entra nel PATH dell'utente, così «hexagon» funziona
; da cmd e PowerShell (nelle finestre aperte dopo l'installazione); la disinstallazione la toglie.
; Il valore si modifica con PowerShell: nessun limite di lunghezza delle stringhe NSIS e le voci
; con %VARIABILI% restano come sono. La stessa riga si prova in scripts/test-cli.mjs.

!macro HEXAGON_PATH ACTION
  System::Call 'Kernel32::SetEnvironmentVariable(t "HEXAGON_DIR", t "$INSTDIR")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "HEXAGON_PATH_ACTION", t "${ACTION}")i'
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$key = if ($$env:HEXAGON_PATH_KEY) { $$env:HEXAGON_PATH_KEY } else { 'Environment' }; $$d = $$env:HEXAGON_DIR.TrimEnd('\'); $$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($$key); $$has = $$k.GetValueNames() -contains 'Path'; $$p = if ($$has) { [string]$$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }; $$kind = if ($$has) { $$k.GetValueKind('Path') } else { 'ExpandString' }; $$parts = @($$p -split ';' | Where-Object { $$_ -and $$_.TrimEnd('\') -ne $$d }); if ($$env:HEXAGON_PATH_ACTION -eq 'add') { $$parts += $$d }; $$new = $$parts -join ';'; if ($$new -ne $$p) { if ($$new) { $$k.SetValue('Path', $$new, $$kind) } else { $$k.DeleteValue('Path', $$false) } }"`
  Pop $0
  ; WM_SETTINGCHANGE a tutte le finestre: Esplora risorse e i nuovi terminali leggono il PATH aggiornato.
  SendMessage 0xFFFF 0x1A 0 "STR:Environment" /TIMEOUT=5000
!macroend

; Fino alla 0.3.6 hexagon.exe era l'app; ora è la riga di comando e l'app è hexagon-gui.exe.
Var HexagonMigrate

!macro HEXAGON_RETARGET LNK
  ${If} ${FileExists} "${LNK}"
    !insertmacro IsShortcutTarget "${LNK}" "$INSTDIR\hexagon.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro SetShortcutTarget "${LNK}" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $HexagonMigrate 0
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $0 == "hexagon.exe"
    StrCpy $HexagonMigrate 1
    ; Il vecchio Hexagon si chiude da solo dopo aver avviato l'aggiornamento: si aspetta che finisca
    ; (al massimo 15 s), altrimenti il file non si potrebbe sovrascrivere.
    System::Call 'Kernel32::SetEnvironmentVariable(t "HEXAGON_DIR", t "$INSTDIR")i'
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$p = Join-Path $$env:HEXAGON_DIR 'hexagon.exe'; $$old = { Get-Process hexagon -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq $$p } }; $$end = (Get-Date).AddSeconds(15); while ((& $$old) -and (Get-Date) -lt $$end) { Start-Sleep -Milliseconds 200 }; & $$old | Stop-Process -Force -ErrorAction SilentlyContinue"`
    Pop $0
    ; Altrimenti l'installer cancellerebbe il "vecchio eseguibile principale", cioè la nuova riga di comando.
    WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro HEXAGON_PATH "add"
  ${If} $HexagonMigrate = 1
    ; Collegamenti e icone fissate sulla barra puntavano a hexagon.exe: ora aprono l'app.
    !insertmacro HEXAGON_RETARGET "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    !insertmacro HEXAGON_RETARGET "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    !insertmacro HEXAGON_RETARGET "$DESKTOP\${PRODUCTNAME}.lnk"
    FindFirst $R5 $R6 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk"
    ${DoWhile} $R6 != ""
      !insertmacro HEXAGON_RETARGET "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\$R6"
      FindNext $R5 $R6
    ${Loop}
    FindClose $R5
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Durante un aggiornamento la cartella resta: il PATH non si tocca.
  ${If} $UpdateMode <> 1
    !insertmacro HEXAGON_PATH "remove"
  ${EndIf}
!macroend
