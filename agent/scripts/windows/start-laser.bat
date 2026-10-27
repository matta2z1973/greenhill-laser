@echo off
rem Opens the laser screen (kiosk) full screen, starting the agent first unless it is already
rem running. The kiosk gets its own Edge profile (kiosk-browser\) so it is a separate Edge
rem from anyone's normal windows: the kiosk's Close button ends only this one. Keyboard
rem fallback: Alt+F4. Closing the screen never stops the agent or a cut.
setlocal
cd /d "%~dp0..\.."
if not exist logs mkdir logs

rem Agent already serving (the screen was closed and is being reopened)? Just open the screen.
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:8765/api/state | Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 goto open

start "Greenhill Laser agent" /min cmd /c "%~dp0run-agent.bat"

powershell -NoProfile -Command ^
  "for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:8765/api/state | Out-Null; exit 0 } catch { Start-Sleep 1 } }; exit 1"
rem The shortcut runs this window minimized, so say it in a message box nobody can miss.
if errorlevel 1 (
  echo The agent did not start. See logs\agent.log in %CD%
  powershell -NoProfile -Command ^
    "Add-Type -AssemblyName PresentationFramework;" ^
    "$tail = try { (Get-Content -Tail 8 -ErrorAction Stop logs\agent.log) -join [char]10 } catch { '(no log: this account may not be able to write ' + (Resolve-Path .) + '\logs)' };" ^
    "[System.Windows.MessageBox]::Show('The laser agent did not start.' + [char]10 + [char]10 + $tail + [char]10 + [char]10 + 'Full log: ' + (Resolve-Path .) + '\logs\agent.log', 'Greenhill Laser', 'OK', 'Error') | Out-Null"
  exit /b 1
)

:open
rem Kiosk mode can be blocked by school browser policy; the page also works in a normal window (F11).
start "" msedge --user-data-dir="%CD%\kiosk-browser" --kiosk http://127.0.0.1:8765/ --edge-kiosk-type=fullscreen --no-first-run
