@echo off
rem One-time setup of the Greenhill Laser agent on the laser PC. Safe to run again (e.g. after
rem copying in a newer version): it reinstalls dependencies and refreshes the shortcuts.
setlocal
cd /d "%~dp0..\.."
echo Installing the Greenhill Laser agent in %CD%
echo.

rem PCs that ran the old Python 2.7 app often have PYTHONPATH/PYTHONHOME pointing into
rem C:\Python27, which breaks Python 3's pip ("No module named pip._internal"). Ignore them here.
if defined PYTHONPATH echo Note: ignoring PYTHONPATH=%PYTHONPATH% ^(left over from Python 2.7^)
if defined PYTHONHOME echo Note: ignoring PYTHONHOME=%PYTHONHOME% ^(left over from Python 2.7^)
set PYTHONPATH=
set PYTHONHOME=
set PYTHONNOUSERSITE=1

where py >nul 2>nul
if errorlevel 1 (
  echo Python 3 was not found. Install Python 3.12 or newer from https://www.python.org/downloads/
  echo and keep "py launcher" ticked. Python 2.7 for the old app can stay installed.
  pause
  exit /b 1
)
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)"
if errorlevel 1 (
  echo Python 3.12 or newer is needed. Found:
  py -3 --version
  pause
  exit /b 1
)

echo Using:
py -3 -c "import sys; print(' ', sys.version.split()[0], sys.executable)"

rem Run as administrator, the install is for every account on the PC (students sign in with
rem their own, non-admin accounts); otherwise only for this one.
net session >nul 2>nul
if errorlevel 1 (set "ALLUSERS=") else (set "ALLUSERS=1")

rem Python's default "Install Now" puts it in this account's AppData, where other accounts
rem can't run it: the agent then silently fails to start for them.
py -3 -c "import os, sys; n = os.path.normcase; sys.exit(1 if n(sys.base_prefix).startswith(n(os.path.dirname(os.environ['PUBLIC']))) else 0)"
if errorlevel 1 if defined ALLUSERS (
  echo.
  echo WARNING: Python is installed only for this account:
  py -3 -c "import sys; print(' ', sys.base_prefix)"
  echo Other accounts ^(students^) won't be able to start the laser. Run the Python installer
  echo again, choose "Customize installation" and tick "Install Python for all users", then
  echo run this again.
  echo.
  pause
)

rem The .venv points at the Python that made it: rebuild it if that's no longer the one py -3
rem finds (e.g. Python was reinstalled for all users).
if exist .venv (
  py -3 -c "import sys, pathlib; cfg = dict(l.split(' = ', 1) for l in pathlib.Path('.venv/pyvenv.cfg').read_text().splitlines() if ' = ' in l); sys.exit(0 if pathlib.Path(cfg.get('home', '')).resolve() == pathlib.Path(sys.executable).parent.resolve() else 1)" 2>nul
  if errorlevel 1 (
    echo The existing .venv was made with a different Python; rebuilding it...
    rmdir /s /q .venv
  )
)

rem A failed earlier attempt can leave a .venv without a working pip: start it over.
if exist .venv (
  .venv\Scripts\python -m pip --version >nul 2>nul
  if errorlevel 1 (
    echo The existing .venv is broken ^(no working pip^); rebuilding it...
    rmdir /s /q .venv
  )
)
if not exist .venv (
  py -3 -m venv .venv || goto :failed
)
.venv\Scripts\python -m pip --version >nul 2>nul || .venv\Scripts\python -m ensurepip --upgrade || goto :failed
.venv\Scripts\python -m pip install --upgrade pip || goto :failed
.venv\Scripts\python -m pip install -e . || goto :failed

if not exist profile.local.json (
  copy profile.local.example.json profile.local.json >nul
  echo Created profile.local.json from the example: fill in the serial port and web queue login.
)

rem Folders the agent and the kiosk's Edge profile write to, whichever account is signed in.
if not exist logs mkdir logs
if not exist kiosk-browser mkdir kiosk-browser
if defined ALLUSERS (
  rem *S-1-5-32-545 is the local Users group, whatever the Windows language
  icacls logs /grant *S-1-5-32-545:^(OI^)^(CI^)M /T /Q >nul || goto :failed
  icacls kiosk-browser /grant *S-1-5-32-545:^(OI^)^(CI^)M /T /Q >nul || goto :failed
)

rem Shortcuts: Desktop (manual start) and Startup folder (starts at login); as administrator
rem the shared ones, so every account gets them (and this account's own copies go).
set "TARGET=%CD%\scripts\windows\start-laser.bat"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = New-Object -ComObject WScript.Shell; $mine = @('Desktop', 'Startup');" ^
  "$dirs = if ($env:ALLUSERS) { @('CommonDesktopDirectory', 'CommonStartup') } else { $mine };" ^
  "foreach ($d in $dirs) {" ^
  "  $l = $s.CreateShortcut((Join-Path ([Environment]::GetFolderPath($d)) 'Greenhill Laser.lnk'));" ^
  "  $l.TargetPath = $env:TARGET; $l.WorkingDirectory = (Split-Path $env:TARGET); $l.WindowStyle = 7; $l.Save() }" ^
  "if ($env:ALLUSERS) { foreach ($d in $mine) { Remove-Item -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath($d)) 'Greenhill Laser.lnk') } }" || goto :failed

echo.
echo Checking the install...
.venv\Scripts\python -m greenhill_agent list-ports
echo.
if defined ALLUSERS (
  echo Done. "Greenhill Laser" is on every account's Desktop and starts automatically at login.
) else (
  echo Done. "Greenhill Laser" is on the Desktop and will start automatically at login.
  echo This was only for this account. For student accounts, right-click install.bat and
  echo choose "Run as administrator".
)
pause
exit /b 0

:failed
echo.
echo Setup failed - see the messages above.
pause
exit /b 1
