@echo off
rem Starts the agent (restarting it if it ever exits), waits for the kiosk page, then opens it
rem full screen. Close the kiosk browser with Alt+F4; the agent keeps running in its window.
setlocal
cd /d "%~dp0..\.."
if not exist logs mkdir logs

start "Greenhill Laser agent" /min cmd /c "%~dp0run-agent.bat"

powershell -NoProfile -Command ^
  "for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:8765/api/state | Out-Null; exit 0 } catch { Start-Sleep 1 } }; exit 1"
if errorlevel 1 (
  echo The agent did not start. See logs\agent.log in %CD%
  pause
  exit /b 1
)

rem Kiosk mode can be blocked by school browser policy; the page also works in a normal window (F11).
start "" msedge --kiosk http://127.0.0.1:8765/ --edge-kiosk-type=fullscreen --no-first-run
